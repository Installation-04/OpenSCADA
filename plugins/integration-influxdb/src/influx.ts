import type {
  Integration,
  IntegrationContext,
  IntegrationFactory,
  IntegrationTag,
  IntegrationTagState,
} from '@openscada/plugin-api';
import { toLine } from './line.js';

export interface InfluxOptions {
  url: string;
  org: string;
  bucket: string;
  /** Name of the environment variable that holds the API token. */
  tokenEnv: string;
  measurement?: string;
  include?: string[];
  exclude?: string[];
  flushIntervalMs?: number;
  batchSize?: number;
  /** Lines kept while InfluxDB is unreachable; the oldest are dropped beyond this. */
  maxQueue?: number;
  timeoutMs?: number;
  retryMs?: number;
}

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

export class InfluxExporter implements Integration {
  private queue: string[] = [];
  private tags = new Map<string, IntegrationTag>();
  private unsubscribe: (() => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  private flushing: Promise<void> | undefined;
  private token = '';
  private written = 0;
  private dropped = 0;
  private failures = 0;
  private lastError: string | undefined;
  private lastOk = false;
  private nextTry = 0;
  private stopped = true;

  constructor(
    private readonly ctx: IntegrationContext,
    private readonly o: InfluxOptions,
    private readonly env: Record<string, string | undefined> = process.env,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async start(): Promise<void> {
    const token = this.env[this.o.tokenEnv];
    if (!token) throw new Error(`environment variable ${this.o.tokenEnv} (tokenEnv) is not set`);
    this.token = token;
    const select = selector(this.o.include, this.o.exclude);
    this.tags = new Map(
      this.ctx.tags
        .list()
        .filter(select)
        .map((t) => [t.name, t]),
    );
    this.stopped = false;
    this.unsubscribe = this.ctx.tags.onChange((s) => this.onChange(s));
    this.timer = setInterval(() => void this.flush(), this.o.flushIntervalMs ?? 1000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.stopped = true;
    this.nextTry = 0;
    await this.flush(true).catch(() => undefined); // last chance to deliver what is queued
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
        written: this.written,
        dropped: this.dropped,
        failures: this.failures,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }

  private onChange(s: IntegrationTagState): void {
    const tag = this.tags.get(s.name);
    if (!tag) return;
    this.queue.push(toLine(this.o.measurement ?? 'openscada', s, tag));
    const max = this.o.maxQueue ?? 100_000;
    if (this.queue.length > max) {
      const over = this.queue.length - max;
      this.queue.splice(0, over);
      this.dropped += over;
    }
    if (this.queue.length >= (this.o.batchSize ?? 5000)) void this.flush();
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
    const size = this.o.batchSize ?? 5000;
    while (this.queue.length > 0) {
      const batch = this.queue.slice(0, size);
      const url = new URL('/api/v2/write', this.o.url);
      url.searchParams.set('org', this.o.org);
      url.searchParams.set('bucket', this.o.bucket);
      url.searchParams.set('precision', 'ms');
      try {
        const res = await this.fetchFn(url, {
          method: 'POST',
          headers: {
            Authorization: `Token ${this.token}`,
            'Content-Type': 'text/plain; charset=utf-8',
          },
          body: batch.join('\n'),
          signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000),
        });
        if (res.ok) {
          this.queue.splice(0, batch.length);
          this.written += batch.length;
          this.lastOk = true;
          this.lastError = undefined;
          continue;
        }
        const detail = (await res.text().catch(() => '')).slice(0, 200);
        this.lastError = `HTTP ${res.status}${detail ? `: ${detail}` : ''}`;
        // 4xx other than 429/408: retrying the same data cannot help (bad token, bucket, data)
        const permanent = res.status >= 400 && res.status < 500 && ![408, 429].includes(res.status);
        this.failures++;
        this.lastOk = false;
        if (permanent) {
          this.queue.splice(0, batch.length);
          this.dropped += batch.length;
          this.ctx.logger.warn('influxdb refused a batch', { error: this.lastError });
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

export const influxOptionsSchema = {
  type: 'object',
  required: ['url', 'org', 'bucket', 'tokenEnv'],
  additionalProperties: false,
  properties: {
    url: { description: 'InfluxDB 2 base URL.', type: 'string', pattern: '^https?://' },
    org: { type: 'string', minLength: 1 },
    bucket: { type: 'string', minLength: 1 },
    tokenEnv: {
      description:
        'Name of the environment variable that holds the API token (write access to the bucket).',
      type: 'string',
      pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
    },
    measurement: { type: 'string', minLength: 1, default: 'openscada' },
    include: { type: 'array', items: { type: 'string' } },
    exclude: { type: 'array', items: { type: 'string' } },
    flushIntervalMs: { type: 'integer', minimum: 50, default: 1000 },
    batchSize: { type: 'integer', minimum: 1, maximum: 50000, default: 5000 },
    maxQueue: { type: 'integer', minimum: 100, default: 100000 },
    timeoutMs: { type: 'integer', minimum: 100, default: 10000 },
    retryMs: { type: 'integer', minimum: 100, default: 5000 },
  },
} as const;

export const influxFactory: IntegrationFactory = {
  type: 'influxdb',
  optionsSchema: influxOptionsSchema,
  create: (ctx, o) => new InfluxExporter(ctx, o as unknown as InfluxOptions),
};
