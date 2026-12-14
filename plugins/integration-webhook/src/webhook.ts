import { createHmac } from 'node:crypto';
import type {
  Integration,
  IntegrationAlarmEvent,
  IntegrationContext,
  IntegrationFactory,
  IntegrationTag,
  IntegrationTagState,
} from '@openscada/plugin-api';

export interface WebhookOptions {
  url: string;
  /** Send tag changes (default true). */
  tags?: boolean;
  /** Send alarm events (default false). */
  alarms?: boolean;
  include?: string[];
  exclude?: string[];
  /** Header carrying a secret read from `tokenEnv` (default `Authorization`, sent as `Bearer <token>`). */
  tokenEnv?: string;
  tokenHeader?: string;
  /** Name of the environment variable holding an HMAC-SHA256 key; adds `X-OpenSCADA-Signature: sha256=<hex>`. */
  hmacEnv?: string;
  flushIntervalMs?: number;
  batchSize?: number;
  maxQueue?: number;
  timeoutMs?: number;
  retryMs?: number;
}

export type Item =
  | {
      type: 'tag';
      name: string;
      value: IntegrationTagState['value'];
      quality: string;
      timestamp: number;
      unit?: string;
    }
  | ({ type: 'alarm' } & IntegrationAlarmEvent);

const glob = (p: string) =>
  new RegExp(
    `^${p
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')}$`,
  );

function selector(include: string[] = [], exclude: string[] = []) {
  const compile = (l: string[]) =>
    l.map((p) => (p.startsWith('group:') ? { group: p.slice(6) } : { re: glob(p) }));
  const inc = compile(include);
  const exc = compile(exclude);
  const hit = (l: ReturnType<typeof compile>, t: IntegrationTag) =>
    l.some((m) =>
      'group' in m ? t.groups.includes(m.group as string) : (m.re as RegExp).test(t.name),
    );
  return (t: IntegrationTag) => (inc.length === 0 || hit(inc, t)) && !hit(exc, t);
}

/** Body sent for a batch: `{ source, sent, items: [...] }`. */
export function body(source: string, items: Item[], now: number): string {
  return JSON.stringify({ source, sent: now, items });
}

export class WebhookExporter implements Integration {
  private queue: Item[] = [];
  private tags = new Map<string, IntegrationTag>();
  private unsub: Array<() => void> = [];
  private timer: NodeJS.Timeout | undefined;
  private flushing: Promise<void> | undefined;
  private token: string | undefined;
  private hmacKey: string | undefined;
  private sent = 0;
  private dropped = 0;
  private failures = 0;
  private lastError: string | undefined;
  private lastOk = false;
  private nextTry = 0;
  private stopped = true;

  constructor(
    private readonly ctx: IntegrationContext,
    private readonly o: WebhookOptions,
    private readonly env: Record<string, string | undefined> = process.env,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async start(): Promise<void> {
    if (this.o.tokenEnv) {
      this.token = this.env[this.o.tokenEnv];
      if (!this.token)
        throw new Error(`environment variable ${this.o.tokenEnv} (tokenEnv) is not set`);
    }
    if (this.o.hmacEnv) {
      this.hmacKey = this.env[this.o.hmacEnv];
      if (!this.hmacKey)
        throw new Error(`environment variable ${this.o.hmacEnv} (hmacEnv) is not set`);
    }
    const select = selector(this.o.include, this.o.exclude);
    this.tags = new Map(
      this.ctx.tags
        .list()
        .filter(select)
        .map((t) => [t.name, t]),
    );
    this.stopped = false;
    if (this.o.tags !== false) this.unsub.push(this.ctx.tags.onChange((s) => this.onTag(s)));
    if (this.o.alarms)
      this.unsub.push(this.ctx.alarms.onEvent((e) => this.push({ type: 'alarm', ...e })));
    this.timer = setInterval(() => void this.flush(), this.o.flushIntervalMs ?? 1000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    for (const u of this.unsub) u();
    this.unsub = [];
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.stopped = true;
    this.nextTry = 0;
    await this.flush(true).catch(() => undefined);
  }

  diagnostics() {
    return {
      state: this.stopped
        ? ('connecting' as const)
        : this.lastError && !this.lastOk
          ? ('error' as const)
          : ('connected' as const),
      details: {
        queued: this.queue.length,
        sent: this.sent,
        dropped: this.dropped,
        failures: this.failures,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }

  private onTag(s: IntegrationTagState): void {
    const tag = this.tags.get(s.name);
    if (!tag) return;
    this.push({
      type: 'tag',
      name: s.name,
      value: s.value,
      quality: s.quality,
      timestamp: s.timestamp,
      ...(tag.unit ? { unit: tag.unit } : {}),
    });
  }

  private push(item: Item): void {
    this.queue.push(item);
    const max = this.o.maxQueue ?? 100_000;
    if (this.queue.length > max) {
      const over = this.queue.length - max;
      this.queue.splice(0, over);
      this.dropped += over;
    }
    if (this.queue.length >= (this.o.batchSize ?? 500)) void this.flush();
  }

  private flush(force = false): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.queue.length === 0) return Promise.resolve();
    if (!force && Date.now() < this.nextTry) return Promise.resolve();
    this.flushing = this.send().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  private async send(): Promise<void> {
    const size = this.o.batchSize ?? 500;
    while (this.queue.length > 0) {
      const batch = this.queue.slice(0, size);
      const payload = body(this.ctx.name, batch, Date.now());
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.token) {
        const h = this.o.tokenHeader ?? 'Authorization';
        headers[h] = h.toLowerCase() === 'authorization' ? `Bearer ${this.token}` : this.token;
      }
      if (this.hmacKey)
        headers['X-OpenSCADA-Signature'] =
          'sha256=' + createHmac('sha256', this.hmacKey).update(payload).digest('hex');
      try {
        const res = await this.fetchFn(this.o.url, {
          method: 'POST',
          headers,
          body: payload,
          signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000),
        });
        if (res.ok) {
          this.queue.splice(0, batch.length);
          this.sent += batch.length;
          this.lastOk = true;
          this.lastError = undefined;
          continue;
        }
        const detail = (await res.text().catch(() => '')).slice(0, 200);
        this.lastError = `HTTP ${res.status}${detail ? `: ${detail}` : ''}`;
        const permanent = res.status >= 400 && res.status < 500 && ![408, 429].includes(res.status);
        this.failures++;
        this.lastOk = false;
        if (permanent) {
          this.queue.splice(0, batch.length);
          this.dropped += batch.length;
          this.ctx.logger.warn('webhook refused a batch', { error: this.lastError });
          continue;
        }
      } catch (e) {
        this.failures++;
        this.lastOk = false;
        this.lastError = (e as Error).message;
      }
      this.nextTry = Date.now() + (this.o.retryMs ?? 5000);
      return;
    }
  }
}

export const webhookOptionsSchema = {
  type: 'object',
  required: ['url'],
  additionalProperties: false,
  properties: {
    url: { description: 'Endpoint that receives the POST.', type: 'string', pattern: '^https?://' },
    tags: { type: 'boolean', default: true },
    alarms: { type: 'boolean', default: false },
    include: { type: 'array', items: { type: 'string' } },
    exclude: { type: 'array', items: { type: 'string' } },
    tokenEnv: {
      description: 'Environment variable holding a token sent in `tokenHeader`.',
      type: 'string',
      pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
    },
    tokenHeader: { type: 'string', pattern: '^[A-Za-z0-9-]+$', default: 'Authorization' },
    hmacEnv: {
      description: 'Environment variable holding an HMAC-SHA256 key for X-OpenSCADA-Signature.',
      type: 'string',
      pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
    },
    flushIntervalMs: { type: 'integer', minimum: 50, default: 1000 },
    batchSize: { type: 'integer', minimum: 1, maximum: 10000, default: 500 },
    maxQueue: { type: 'integer', minimum: 100, default: 100000 },
    timeoutMs: { type: 'integer', minimum: 100, default: 10000 },
    retryMs: { type: 'integer', minimum: 100, default: 5000 },
  },
} as const;

export const webhookFactory: IntegrationFactory = {
  type: 'webhook',
  optionsSchema: webhookOptionsSchema,
  create: (ctx, o) => new WebhookExporter(ctx, o as unknown as WebhookOptions),
};
