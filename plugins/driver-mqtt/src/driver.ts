import { readFileSync } from 'node:fs';
import mqtt, { type MqttClient, type IClientOptions } from 'mqtt';
import type {
  Driver,
  DriverContext,
  DriverDiagnostics,
  ItemRef,
  ItemResult,
  ItemUpdate,
  Subscription,
  SubscribeOptions,
  TagValue,
  WriteResult,
} from '@openscada/plugin-api';
import { decodePayload, encodePayload, parseAddress, type MqttAddress } from './payload.js';

export interface MqttOptions {
  url: string;
  clientId?: string;
  username?: string;
  /** Name of an environment variable holding the password (never put the password in a file). */
  passwordEnv?: string;
  protocolVersion?: 4 | 5;
  keepaliveS?: number;
  qos?: 0 | 1 | 2;
  connectTimeoutMs?: number;
  rejectUnauthorized?: boolean;
  caFile?: string;
  certFile?: string;
  keyFile?: string;
  writeRetain?: boolean;
  writeFormat?: 'raw' | 'json';
}

interface Cached {
  value: TagValue;
  quality: ItemResult['quality'];
  subQuality?: ItemResult['subQuality'];
  timestamp: number;
}

export class MqttDriver implements Driver {
  readonly info: { id: string; protocol: string };
  private client: MqttClient | undefined;
  private readonly cache = new Map<string, Cached>(); // key: ItemRef.address
  private watches = new Map<string, Array<{ addr: MqttAddress; item: ItemRef }>>(); // by topic
  private onUpdate: ((u: ItemUpdate[]) => void) | undefined;
  private onError: ((e: Error) => void) | undefined;
  private received = 0;
  private published = 0;
  private decodeErrors = 0;
  private lastError: string | undefined;
  private closing = false;

  constructor(
    private readonly ctx: DriverContext,
    private readonly o: MqttOptions,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {
    this.info = { id: ctx.connectionName, protocol: 'mqtt' };
  }

  private clientOptions(): IClientOptions {
    const o = this.o;
    let password: string | undefined;
    if (o.passwordEnv) {
      password = this.env[o.passwordEnv];
      if (password === undefined)
        throw new Error(`environment variable ${o.passwordEnv} (passwordEnv) is not set`);
    }
    return {
      protocolVersion: o.protocolVersion ?? 4,
      keepalive: o.keepaliveS ?? 30,
      connectTimeout: o.connectTimeoutMs ?? 5000,
      reconnectPeriod: 0, // the core reconnects the whole connection with backoff
      clean: true,
      rejectUnauthorized: o.rejectUnauthorized ?? true,
      ...(o.clientId ? { clientId: o.clientId } : {}),
      ...(o.username ? { username: o.username } : {}),
      ...(password !== undefined ? { password } : {}),
      ...(o.caFile ? { ca: readFileSync(o.caFile) } : {}),
      ...(o.certFile ? { cert: readFileSync(o.certFile) } : {}),
      ...(o.keyFile ? { key: readFileSync(o.keyFile) } : {}),
    };
  }

  async connect(): Promise<void> {
    this.closing = false;
    const client = await mqtt.connectAsync(this.o.url, this.clientOptions());
    this.client = client;
    client.on('message', (topic, payload) => this.handle(topic, payload));
    client.on('close', () => {
      if (!this.closing) this.fail(new Error('MQTT connection lost'));
    });
    client.on('error', (e) => {
      this.lastError = e.message;
      this.ctx.logger.warn('mqtt error', { connection: this.ctx.connectionName, error: e.message });
    });
  }

  async disconnect(): Promise<void> {
    this.closing = true;
    const c = this.client;
    this.client = undefined;
    this.onUpdate = undefined;
    this.onError = undefined;
    this.watches.clear();
    if (c) await c.endAsync(true).catch(() => undefined);
  }

  private fail(err: Error): void {
    this.lastError = err.message;
    const cb = this.onError;
    this.onError = undefined;
    cb?.(err);
  }

  private handle(topic: string, payload: Buffer): void {
    const list = this.watches.get(topic);
    if (!list) return;
    this.received++;
    const now = this.ctx.now();
    const updates: ItemUpdate[] = [];
    for (const { addr, item } of list) {
      let c: Cached;
      try {
        c = { value: decodePayload(payload, addr, item.type), quality: 'good', timestamp: now };
      } catch (e) {
        this.decodeErrors++;
        this.lastError = `${topic}: ${(e as Error).message}`;
        c = { value: null, quality: 'bad', subQuality: 'config_error', timestamp: now };
      }
      this.cache.set(item.address, c);
      updates.push({ address: item.address, ...c });
    }
    this.onUpdate?.(updates);
  }

  async read(items: ItemRef[]): Promise<ItemResult[]> {
    return items.map((i) => {
      const c = this.cache.get(i.address);
      return c
        ? { address: i.address, ...c }
        : {
            address: i.address,
            value: null,
            quality: 'bad' as const,
            subQuality: 'no_data' as const,
          };
    });
  }

  async subscribe(
    items: ItemRef[],
    callback: (updates: ItemUpdate[]) => void,
    options?: SubscribeOptions,
  ): Promise<Subscription> {
    const client = this.requireClient();
    this.onUpdate = callback;
    this.onError = options?.onError;
    const topics = new Set<string>();
    for (const item of items) {
      const addr = parseAddress(item.address);
      topics.add(addr.topic);
      const l = this.watches.get(addr.topic) ?? [];
      l.push({ addr, item });
      this.watches.set(addr.topic, l);
    }
    const qos = this.o.qos ?? 1;
    const granted = await client.subscribeAsync([...topics], { qos });
    const refused = granted.filter((g) => g.qos === 128);
    if (refused.length)
      throw new Error(`broker refused subscription to ${refused.map((g) => g.topic).join(', ')}`);
    return {
      unsubscribe: async () => {
        this.onUpdate = undefined;
        this.watches.clear();
        if (this.client) await this.client.unsubscribeAsync([...topics]).catch(() => undefined);
      },
    };
  }

  async write(item: ItemRef, value: TagValue): Promise<WriteResult> {
    try {
      const client = this.requireClient();
      const addr = parseAddress(item.address);
      const payload = encodePayload(value, addr, this.o.writeFormat ?? 'raw');
      await client.publishAsync(addr.topic, payload, {
        qos: this.o.qos ?? 1,
        retain: this.o.writeRetain ?? false,
      });
      this.published++;
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  private requireClient(): MqttClient {
    if (!this.client || !this.client.connected) throw new Error('MQTT client is not connected');
    return this.client;
  }

  diagnostics(): DriverDiagnostics {
    return {
      details: {
        broker: this.o.url,
        connected: !!this.client?.connected,
        topics: this.watches.size,
        received: this.received,
        published: this.published,
        decodeErrors: this.decodeErrors,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }
}
