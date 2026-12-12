import { readFileSync } from 'node:fs';
import mqtt, { type IClientOptions, type MqttClient } from 'mqtt';
import type { Logger } from '@openscada/plugin-api';

/** Connection options shared by the MQTT integrations. */
export interface LinkOptions {
  url: string;
  clientId?: string;
  username?: string;
  /** Name of an environment variable holding the password (never put the password in a file). */
  passwordEnv?: string;
  keepaliveS?: number;
  reconnectPeriodMs?: number;
  rejectUnauthorized?: boolean;
  caFile?: string;
  certFile?: string;
  keyFile?: string;
}

export const linkProperties = {
  url: {
    description: 'Broker URL: mqtt://host:1883, mqtts://host:8883, ws:// or wss://.',
    type: 'string',
    pattern: '^(mqtt|mqtts|ws|wss)://',
  },
  clientId: { type: 'string', minLength: 1, maxLength: 128 },
  username: { type: 'string' },
  passwordEnv: {
    description: 'Name of the environment variable that holds the password.',
    type: 'string',
    pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
  },
  keepaliveS: { type: 'integer', minimum: 1, maximum: 3600, default: 30 },
  reconnectPeriodMs: { type: 'integer', minimum: 100, default: 5000 },
  rejectUnauthorized: { type: 'boolean', default: true },
  caFile: { type: 'string' },
  certFile: { type: 'string' },
  keyFile: { type: 'string' },
} as const;

export interface Will {
  topic: string;
  payload: string;
}

export interface LinkHandlers {
  /** Called on every (re)connection: republish state, resubscribe is done by the client. */
  onConnect(): void;
  onMessage(topic: string, payload: Buffer): void;
}

/** One MQTT client that reconnects by itself and never throws for an unreachable broker. */
export class MqttLink {
  private client: MqttClient | undefined;
  private lastError: string | undefined;
  private connectedOnce = false;
  private closing = false;
  published = 0;
  received = 0;

  constructor(
    private readonly o: LinkOptions,
    private readonly will: Will | undefined,
    private readonly handlers: LinkHandlers,
    private readonly logger: Logger,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  private clientOptions(): IClientOptions {
    const o = this.o;
    let password: string | undefined;
    if (o.passwordEnv) {
      password = this.env[o.passwordEnv];
      if (password === undefined)
        throw new Error(`environment variable ${o.passwordEnv} (passwordEnv) is not set`);
    }
    return {
      keepalive: o.keepaliveS ?? 30,
      reconnectPeriod: o.reconnectPeriodMs ?? 5000,
      connectTimeout: 5000,
      clean: true,
      rejectUnauthorized: o.rejectUnauthorized ?? true,
      ...(o.clientId ? { clientId: o.clientId } : {}),
      ...(o.username ? { username: o.username } : {}),
      ...(password !== undefined ? { password } : {}),
      ...(o.caFile ? { ca: readFileSync(o.caFile) } : {}),
      ...(o.certFile ? { cert: readFileSync(o.certFile) } : {}),
      ...(o.keyFile ? { key: readFileSync(o.keyFile) } : {}),
      ...(this.will
        ? {
            will: {
              topic: this.will.topic,
              payload: Buffer.from(this.will.payload),
              qos: 1 as const,
              retain: true,
            },
          }
        : {}),
    };
  }

  /** Creates the client; connection happens in the background. Throws only on bad configuration. */
  start(): void {
    this.closing = false;
    const client = mqtt.connect(this.o.url, this.clientOptions());
    this.client = client;
    client.on('connect', () => {
      this.connectedOnce = true;
      this.lastError = undefined;
      this.handlers.onConnect();
    });
    client.on('message', (topic, payload) => {
      this.received++;
      this.handlers.onMessage(topic, payload);
    });
    client.on('error', (e) => {
      this.lastError = e.message;
      this.logger.warn('mqtt integration error', { error: e.message });
    });
  }

  get connected(): boolean {
    return !!this.client?.connected;
  }

  get state(): 'connected' | 'connecting' | 'error' {
    if (this.connected) return 'connected';
    return this.lastError && !this.connectedOnce ? 'error' : 'connecting';
  }

  get error(): string | undefined {
    return this.lastError;
  }

  publish(topic: string, payload: string, retain: boolean, qos: 0 | 1 | 2 = 1): void {
    const c = this.client;
    if (!c?.connected) return;
    this.published++;
    c.publish(topic, payload, { qos, retain }, (err) => {
      if (err) this.lastError = err.message;
    });
  }

  subscribe(topics: string[], qos: 0 | 1 | 2 = 1): void {
    if (topics.length === 0) return;
    this.client?.subscribe(topics, { qos }, (err) => {
      if (err) this.logger.warn('mqtt subscribe failed', { error: err.message });
    });
  }

  /** Publishes the goodbye messages (clean disconnect does not send the will), then closes. */
  async stop(goodbye: Array<{ topic: string; payload: string }> = []): Promise<void> {
    this.closing = true;
    const c = this.client;
    this.client = undefined;
    if (!c) return;
    if (c.connected) {
      await Promise.all(
        goodbye.map(
          (m) =>
            new Promise<void>((r) =>
              c.publish(m.topic, m.payload, { qos: 1, retain: true }, () => r()),
            ),
        ),
      );
    }
    await c.endAsync(true).catch(() => undefined);
  }

  get isClosing(): boolean {
    return this.closing;
  }
}
