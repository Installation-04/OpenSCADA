import type {
  Driver,
  DriverContext,
  DriverDiagnostics,
  ItemRef,
  ItemResult,
  ItemUpdate,
  Quality,
  SubQuality,
  SubscribeOptions,
  Subscription,
  TagValue,
  WriteResult,
} from '@openscada/plugin-api';
import { COMMAND_TYPE, defaultCommand, parseAddress } from './address.js';
import { commandElement, type MonitoredObject } from './apdu.js';
import { Iec104Client } from './client.js';

export interface Iec104Options {
  host: string;
  port?: number;
  /** Common addresses (stations) of the outstation to interrogate. Default `[1]`; the first is the default of an item. */
  commonAddresses?: number[];
  originator?: number;
  t0Ms?: number;
  t1Ms?: number;
  t2Ms?: number;
  t3Ms?: number;
  k?: number;
  w?: number;
  /** Send a station interrogation on connect (default true). */
  interrogation?: boolean;
  /** Repeat the interrogation every n seconds; 0 = only on connect. */
  interrogationPeriodS?: number;
  interrogationTimeoutMs?: number;
  commandTimeoutMs?: number;
  /** Use select-before-operate for commands. */
  selectBeforeOperate?: boolean;
  /** How to read CP56Time2a time tags: `utc` (default) or the server's `local` time. */
  timeTags?: 'utc' | 'local';
}

interface Point {
  value: number;
  kind: MonitoredObject['kind'];
  quality: MonitoredObject['quality'];
  timestamp?: number;
}

interface Subscriber {
  /** `ca:ioa` → items of the subscriber on that object */
  items: Map<string, ItemRef[]>;
  callback: (updates: ItemUpdate[]) => void;
  onError?: (e: Error) => void;
}

const bad = (address: string, sub: SubQuality): ItemResult => ({
  address,
  value: null,
  quality: 'bad',
  subQuality: sub,
});

/** Converts a point to the result for a tag of `type`. */
export function convert(address: string, p: Point, type: ItemRef['type']): ItemResult {
  let quality: Quality = 'good';
  let sub: SubQuality | undefined;
  const q = p.quality;
  if (q.invalid) [quality, sub] = ['bad', 'sensor_fail'];
  else if (q.notTopical) [quality, sub] = ['stale', 'stale'];
  else if (q.overflow) [quality, sub] = ['uncertain', 'out_of_range'];
  else if (q.substituted || q.blocked) [quality, sub] = ['uncertain', 'unknown'];

  let value: TagValue = p.value;
  if (p.kind === 'double' && (p.value === 0 || p.value === 3)) {
    // indeterminate or faulty double point: neither on nor off
    if (quality === 'good') [quality, sub] = ['uncertain', 'unknown'];
    value = type === 'bool' ? null : p.value;
  } else if (type === 'bool') {
    value = p.kind === 'double' ? p.value === 2 : p.value !== 0;
  } else if (type === 'string') {
    return bad(address, 'config_error');
  }
  const out: ItemResult = { address, value, quality };
  if (sub) out.subQuality = sub;
  if (p.timestamp !== undefined) out.timestamp = p.timestamp;
  return out;
}

export class Iec104Driver implements Driver {
  readonly info: { id: string; protocol: string };
  private client: Iec104Client | undefined;
  private points = new Map<string, Point>();
  private subscribers = new Set<Subscriber>();
  private timer: NodeJS.Timeout | undefined;
  private interrogations = 0;
  private commands = 0;
  private lastError: string | undefined;
  private lastInterrogation: number | undefined;

  constructor(
    ctx: DriverContext,
    private readonly o: Iec104Options,
  ) {
    this.info = { id: ctx.connectionName, protocol: 'iec104' };
  }

  private get cas(): number[] {
    return this.o.commonAddresses?.length ? this.o.commonAddresses : [1];
  }

  async connect(): Promise<void> {
    const o = this.o;
    const client = new Iec104Client({
      host: o.host,
      port: o.port ?? 2404,
      originator: o.originator ?? 0,
      t0Ms: o.t0Ms ?? 30000,
      t1Ms: o.t1Ms ?? 15000,
      t2Ms: o.t2Ms ?? 10000,
      t3Ms: o.t3Ms ?? 20000,
      k: o.k ?? 12,
      w: o.w ?? 8,
      localTime: o.timeTags === 'local',
    });
    client.onAsdu = (a) => this.onAsdu(a.header.ca, a.header.test, a.objects);
    client.onClose = (e) => {
      this.lastError = e?.message;
      this.stopTimer();
      for (const s of this.subscribers) s.onError?.(e ?? new Error('connection closed'));
    };
    this.points.clear();
    await client.connect();
    this.client = client;
    try {
      if (o.interrogation !== false) await this.interrogate();
    } catch (e) {
      client.close();
      this.client = undefined;
      throw e;
    }
    const period = o.interrogationPeriodS ?? 600;
    if (o.interrogation !== false && period > 0) {
      this.timer = setInterval(() => {
        this.interrogate().catch((e: Error) => {
          this.lastError = `interrogation: ${e.message}`;
        });
      }, period * 1000);
      this.timer.unref();
    }
  }

  private async interrogate(): Promise<void> {
    const client = this.need();
    for (const ca of this.cas) {
      this.interrogations++;
      await client.interrogate(ca, this.o.interrogationTimeoutMs ?? 30000);
    }
    this.lastInterrogation = Date.now();
  }

  private stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async disconnect(): Promise<void> {
    this.stopTimer();
    this.client?.close();
    this.client = undefined;
  }

  private need(): Iec104Client {
    if (!this.client?.connected) throw new Error('IEC 104 link is down');
    return this.client;
  }

  private key(ca: number | undefined, ioa: number): string {
    return `${ca ?? this.cas[0]}:${ioa}`;
  }

  private onAsdu(ca: number, test: boolean, objects: MonitoredObject[]) {
    if (test || !objects.length) return;
    const touched = new Set<string>();
    for (const obj of objects) {
      const key = this.key(ca, obj.ioa);
      const p: Point = { value: obj.value, kind: obj.kind, quality: obj.quality };
      if (obj.timestamp !== undefined) p.timestamp = obj.timestamp;
      this.points.set(key, p);
      touched.add(key);
    }
    for (const s of this.subscribers) {
      const updates: ItemUpdate[] = [];
      for (const key of touched) {
        const items = s.items.get(key);
        const p = this.points.get(key);
        if (items && p) for (const it of items) updates.push(convert(it.address, p, it.type));
      }
      if (updates.length) s.callback(updates);
    }
  }

  async read(items: ItemRef[]): Promise<ItemResult[]> {
    this.need();
    return items.map((item) => {
      try {
        const a = parseAddress(item.address);
        const p = this.points.get(this.key(a.ca, a.ioa));
        return p ? convert(item.address, p, item.type) : bad(item.address, 'no_data');
      } catch (e) {
        this.lastError = (e as Error).message;
        return bad(item.address, 'config_error');
      }
    });
  }

  async subscribe(
    items: ItemRef[],
    callback: (updates: ItemUpdate[]) => void,
    options?: SubscribeOptions,
  ): Promise<Subscription> {
    this.need();
    const sub: Subscriber = { items: new Map(), callback };
    if (options?.onError) sub.onError = options.onError;
    const first: ItemUpdate[] = [];
    for (const item of items) {
      try {
        const a = parseAddress(item.address);
        const key = this.key(a.ca, a.ioa);
        sub.items.set(key, [...(sub.items.get(key) ?? []), item]);
        const p = this.points.get(key);
        first.push(p ? convert(item.address, p, item.type) : bad(item.address, 'no_data'));
      } catch (e) {
        this.lastError = (e as Error).message;
        first.push(bad(item.address, 'config_error'));
      }
    }
    this.subscribers.add(sub);
    if (first.length) queueMicrotask(() => callback(first));
    return {
      unsubscribe: async () => {
        this.subscribers.delete(sub);
      },
    };
  }

  async write(item: ItemRef, value: TagValue): Promise<WriteResult> {
    try {
      const client = this.need();
      const a = parseAddress(item.address);
      const kind = a.command ?? defaultCommand(item.type);
      const type = COMMAND_TYPE[kind];
      let v: number | boolean;
      if (kind === 'sc' || kind === 'dc') {
        if (typeof value === 'boolean') v = value;
        else if (value === 0 || value === 1) v = value === 1;
        else return { ok: false, error: 'a single or double command takes a boolean' };
      } else if (typeof value === 'number' && Number.isFinite(value)) v = value;
      else return { ok: false, error: 'a set-point takes a finite number' };
      const ca = a.ca ?? (this.cas[0] as number);
      const target = a.commandIoa ?? a.ioa;
      const timeout = this.o.commandTimeoutMs ?? 10000;
      this.commands++;
      if (this.o.selectBeforeOperate) {
        await client.request(type, ca, target, commandElement(type, v, true), 'con', timeout);
      }
      await client.request(type, ca, target, commandElement(type, v, false), 'con', timeout);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  diagnostics(): DriverDiagnostics {
    return {
      details: {
        host: `${this.o.host}:${this.o.port ?? 2404}`,
        connected: !!this.client?.connected,
        commonAddresses: this.cas.join(','),
        points: this.points.size,
        framesSent: this.client?.iSent ?? 0,
        framesReceived: this.client?.iReceived ?? 0,
        interrogations: this.interrogations,
        commands: this.commands,
        ...(this.lastInterrogation
          ? { lastInterrogation: new Date(this.lastInterrogation).toISOString() }
          : {}),
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }
}
