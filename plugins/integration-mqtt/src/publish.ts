import type {
  Integration,
  IntegrationContext,
  IntegrationFactory,
  IntegrationTag,
  IntegrationTagState,
} from '@openscada/plugin-api';
import { linkProperties, MqttLink, type LinkOptions } from './link.js';
import { jsonState, makeSelector, parseCommand, plainValue, topicOf } from './util.js';

export interface PublishOptions extends LinkOptions {
  baseTopic?: string;
  include?: string[];
  exclude?: string[];
  format?: 'json' | 'value';
  retain?: boolean;
  qos?: 0 | 1 | 2;
  minIntervalMs?: number;
  /** Accept `<base>/<tag>/set` commands (default false: publish only). */
  commands?: boolean;
}

export class MqttPublisher implements Integration {
  private readonly link: MqttLink;
  private readonly base: string;
  private readonly select: (t: IntegrationTag) => boolean;
  private unsubscribe: (() => void) | undefined;
  private readonly lastSent = new Map<string, number>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private commandTopics = new Map<string, IntegrationTag>();
  private commandsAccepted = 0;
  private commandsRefused = 0;
  private tags = new Map<string, IntegrationTag>();

  constructor(
    private readonly ctx: IntegrationContext,
    private readonly o: PublishOptions,
    env?: Record<string, string | undefined>,
  ) {
    this.base = (o.baseTopic ?? `openscada/${ctx.name}`).replace(/\/+$/, '');
    this.select = makeSelector({ include: o.include, exclude: o.exclude });
    this.link = new MqttLink(
      o,
      { topic: `${this.base}/status`, payload: 'offline' },
      { onConnect: () => this.onConnect(), onMessage: (t, p) => this.onMessage(t, p) },
      ctx.logger,
      env,
    );
  }

  async start(): Promise<void> {
    this.refreshTags();
    this.link.start();
    this.unsubscribe = this.ctx.tags.onChange((s) => this.onChange(s));
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await this.link.stop([{ topic: `${this.base}/status`, payload: 'offline' }]);
  }

  diagnostics() {
    return {
      state: this.link.state,
      details: {
        baseTopic: this.base,
        published: this.link.published,
        commandsAccepted: this.commandsAccepted,
        commandsRefused: this.commandsRefused,
        ...(this.link.error ? { lastError: this.link.error } : {}),
      },
    };
  }

  private refreshTags(): void {
    this.tags = new Map(
      this.ctx.tags
        .list()
        .filter(this.select)
        .map((t) => [t.name, t]),
    );
    this.commandTopics = new Map();
    if (this.o.commands)
      for (const t of this.tags.values())
        if (t.access === 'readwrite')
          this.commandTopics.set(`${topicOf(this.base, t.name)}/set`, t);
  }

  private onConnect(): void {
    const qos = this.o.qos ?? 1;
    this.link.publish(`${this.base}/status`, 'online', true, qos);
    for (const t of this.tags.values()) {
      const s = this.ctx.tags.state(t.name);
      if (s) this.send(s, t);
    }
    this.link.subscribe([...this.commandTopics.keys()], qos);
  }

  private send(s: IntegrationTagState, t: IntegrationTag): void {
    this.lastSent.set(s.name, Date.now());
    const payload =
      (this.o.format ?? 'json') === 'json' ? jsonState(s, t.unit) : plainValue(s.value);
    this.link.publish(topicOf(this.base, s.name), payload, this.o.retain ?? true, this.o.qos ?? 1);
  }

  private onChange(s: IntegrationTagState): void {
    const t = this.tags.get(s.name);
    if (!t || !this.link.connected) return;
    const min = this.o.minIntervalMs ?? 0;
    const wait = min - (Date.now() - (this.lastSent.get(s.name) ?? 0));
    if (wait <= 0) {
      this.send(s, t);
      return;
    }
    if (this.timers.has(s.name)) return; // the trailing send will publish the latest state
    const timer = setTimeout(() => {
      this.timers.delete(s.name);
      const latest = this.ctx.tags.state(s.name);
      if (latest && this.link.connected) this.send(latest, t);
    }, wait);
    timer.unref();
    this.timers.set(s.name, timer);
  }

  private onMessage(topic: string, payload: Buffer): void {
    const t = this.commandTopics.get(topic);
    if (!t) return;
    void handleCommand(this.ctx, t, payload.toString('utf8'), (ok) => {
      if (ok) this.commandsAccepted++;
      else this.commandsRefused++;
    });
  }
}

/** Routes a command through the server write policy; failures are logged, never thrown. */
export async function handleCommand(
  ctx: IntegrationContext,
  tag: IntegrationTag,
  payload: string,
  done: (ok: boolean) => void,
): Promise<void> {
  try {
    const value = parseCommand(payload, tag);
    const r = await ctx.tags.write(tag.name, value);
    if (!r.ok) ctx.logger.warn('integration command refused', { tag: tag.name, error: r.error });
    done(r.ok);
  } catch (e) {
    ctx.logger.warn('integration command rejected', { tag: tag.name, error: (e as Error).message });
    done(false);
  }
}

export const publishOptionsSchema = {
  type: 'object',
  required: ['url'],
  additionalProperties: false,
  properties: {
    ...linkProperties,
    baseTopic: {
      description: 'Default: openscada/<integration name>.',
      type: 'string',
      minLength: 1,
    },
    include: {
      description: 'Tag name patterns (* and ?) or group:<name>. Empty: every tag.',
      type: 'array',
      items: { type: 'string' },
    },
    exclude: { type: 'array', items: { type: 'string' } },
    format: { enum: ['json', 'value'], default: 'json' },
    retain: { type: 'boolean', default: true },
    qos: { enum: [0, 1, 2], default: 1 },
    minIntervalMs: { type: 'integer', minimum: 0, default: 0 },
    commands: {
      description: 'Accept <baseTopic>/<tag>/set commands for writable tags (default: no).',
      type: 'boolean',
      default: false,
    },
  },
} as const;

export const publishFactory: IntegrationFactory = {
  type: 'mqtt-publish',
  optionsSchema: publishOptionsSchema,
  create: (ctx, o) => new MqttPublisher(ctx, o as unknown as PublishOptions),
};
