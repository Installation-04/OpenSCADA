import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Kafka, logLevel, type Producer, type SASLOptions } from 'kafkajs';
import type {
  Integration,
  IntegrationContext,
  IntegrationFactory,
  IntegrationTag,
} from '@openscada/plugin-api';

export interface KafkaOptions {
  brokers: string[];
  clientId?: string;
  /** Topic of tag changes (default `openscada.tags`); the message key is the tag name. */
  topic?: string;
  /** Topic of alarm events; alarms are only sent when it is set. */
  alarmTopic?: string;
  /** Send tag changes (default true). */
  tags?: boolean;
  include?: string[];
  exclude?: string[];
  ssl?: boolean;
  caFile?: string;
  rejectUnauthorized?: boolean;
  sasl?: {
    mechanism: 'plain' | 'scram-sha-256' | 'scram-sha-512';
    username: string;
    /** Environment variable holding the password. */
    passwordEnv: string;
  };
  /** -1 = all in-sync replicas (default), 1 = leader only, 0 = no wait. */
  acks?: -1 | 0 | 1;
  flushIntervalMs?: number;
  batchSize?: number;
  maxQueue?: number;
  timeoutMs?: number;
  retryMs?: number;
}

interface Message {
  topic: string;
  key: string;
  value: string;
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

export class KafkaExporter implements Integration {
  private queue: Message[] = [];
  private tags = new Map<string, IntegrationTag>();
  private unsub: Array<() => void> = [];
  private timer: NodeJS.Timeout | undefined;
  private flushing: Promise<void> | undefined;
  private producer: Producer | undefined;
  private connected = false;
  private sent = 0;
  private dropped = 0;
  private failures = 0;
  private lastError: string | undefined;
  private nextTry = 0;
  private stopped = true;

  constructor(
    private readonly ctx: IntegrationContext,
    private readonly o: KafkaOptions,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  async start(): Promise<void> {
    let sasl: SASLOptions | undefined;
    if (this.o.sasl) {
      const password = this.env[this.o.sasl.passwordEnv];
      if (!password)
        throw new Error(
          `environment variable ${this.o.sasl.passwordEnv} (sasl.passwordEnv) is not set`,
        );
      sasl = {
        mechanism: this.o.sasl.mechanism,
        username: this.o.sasl.username,
        password,
      } as SASLOptions;
    }
    const kafka = new Kafka({
      clientId: this.o.clientId ?? 'openscada',
      brokers: this.o.brokers,
      logLevel: logLevel.NOTHING,
      connectionTimeout: this.o.timeoutMs ?? 10_000,
      requestTimeout: this.o.timeoutMs ?? 10_000,
      retry: { retries: 0 }, // our own queue retries
      ...(this.o.ssl
        ? {
            ssl: {
              rejectUnauthorized: this.o.rejectUnauthorized ?? true,
              ...(this.o.caFile
                ? { ca: [readFileSync(path.resolve(this.ctx.projectDir, this.o.caFile))] }
                : {}),
            },
          }
        : {}),
      ...(sasl ? { sasl } : {}),
    });
    this.producer = kafka.producer({ allowAutoTopicCreation: true });
    const select = selector(this.o.include, this.o.exclude);
    this.tags = new Map(
      this.ctx.tags
        .list()
        .filter(select)
        .map((t) => [t.name, t]),
    );
    this.stopped = false;
    const topic = this.o.topic ?? 'openscada.tags';
    if (this.o.tags !== false)
      this.unsub.push(
        this.ctx.tags.onChange((s) => {
          const tag = this.tags.get(s.name);
          if (!tag) return;
          this.push({
            topic,
            key: s.name,
            value: JSON.stringify({
              name: s.name,
              value: s.value,
              quality: s.quality,
              timestamp: s.timestamp,
              ...(tag.unit ? { unit: tag.unit } : {}),
            }),
          });
        }),
      );
    if (this.o.alarmTopic) {
      const at = this.o.alarmTopic;
      this.unsub.push(
        this.ctx.alarms.onEvent((e) =>
          this.push({ topic: at, key: e.alarm, value: JSON.stringify(e) }),
        ),
      );
    }
    this.timer = setInterval(() => void this.flush(), this.o.flushIntervalMs ?? 500);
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
    await this.producer?.disconnect().catch(() => undefined);
    this.connected = false;
  }

  diagnostics() {
    return {
      state: this.stopped
        ? ('connecting' as const)
        : this.connected
          ? ('connected' as const)
          : this.lastError
            ? ('error' as const)
            : ('connecting' as const),
      details: {
        queued: this.queue.length,
        sent: this.sent,
        dropped: this.dropped,
        failures: this.failures,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }

  private push(m: Message): void {
    this.queue.push(m);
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
    const producer = this.producer;
    if (!producer) return;
    try {
      if (!this.connected) {
        await producer.connect();
        this.connected = true;
      }
      while (this.queue.length > 0) {
        const batch = this.queue.slice(0, size);
        const byTopic = new Map<string, Array<{ key: string; value: string }>>();
        for (const m of batch) {
          const l = byTopic.get(m.topic) ?? [];
          l.push({ key: m.key, value: m.value });
          byTopic.set(m.topic, l);
        }
        await producer.sendBatch({
          acks: this.o.acks ?? -1,
          timeout: this.o.timeoutMs ?? 10_000,
          topicMessages: [...byTopic].map(([topic, messages]) => ({ topic, messages })),
        });
        this.queue.splice(0, batch.length);
        this.sent += batch.length;
        this.lastError = undefined;
      }
    } catch (e) {
      this.failures++;
      this.lastError = (e as Error).message;
      if (this.connected) {
        // a broken connection is rebuilt on the next attempt
        this.connected = false;
        await producer.disconnect().catch(() => undefined);
      }
      this.nextTry = Date.now() + (this.o.retryMs ?? 5000);
    }
  }
}

export const kafkaOptionsSchema = {
  type: 'object',
  required: ['brokers'],
  additionalProperties: false,
  properties: {
    brokers: {
      type: 'array',
      minItems: 1,
      items: { type: 'string', pattern: '^[^:\\s]+:\\d+$' },
      description: 'host:port of one or more brokers',
    },
    clientId: { type: 'string', minLength: 1, default: 'openscada' },
    topic: {
      type: 'string',
      minLength: 1,
      pattern: '^[A-Za-z0-9._-]+$',
      default: 'openscada.tags',
    },
    alarmTopic: { type: 'string', minLength: 1, pattern: '^[A-Za-z0-9._-]+$' },
    tags: { type: 'boolean', default: true },
    include: { type: 'array', items: { type: 'string' } },
    exclude: { type: 'array', items: { type: 'string' } },
    ssl: { type: 'boolean', default: false },
    caFile: { type: 'string', minLength: 1 },
    rejectUnauthorized: { type: 'boolean', default: true },
    sasl: {
      type: 'object',
      required: ['mechanism', 'username', 'passwordEnv'],
      additionalProperties: false,
      properties: {
        mechanism: { enum: ['plain', 'scram-sha-256', 'scram-sha-512'] },
        username: { type: 'string', minLength: 1 },
        passwordEnv: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]*$' },
      },
    },
    acks: { enum: [-1, 0, 1], default: -1 },
    flushIntervalMs: { type: 'integer', minimum: 50, default: 500 },
    batchSize: { type: 'integer', minimum: 1, maximum: 10000, default: 500 },
    maxQueue: { type: 'integer', minimum: 100, default: 100000 },
    timeoutMs: { type: 'integer', minimum: 100, default: 10000 },
    retryMs: { type: 'integer', minimum: 100, default: 5000 },
  },
} as const;

export const kafkaFactory: IntegrationFactory = {
  type: 'kafka',
  optionsSchema: kafkaOptionsSchema,
  create: (ctx, o) => new KafkaExporter(ctx, o as unknown as KafkaOptions),
};
