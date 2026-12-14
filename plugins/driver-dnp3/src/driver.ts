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
import { Dnp3Client, type Response } from './client.js';
import {
  CLASS,
  CLEAR_RESTART,
  FC,
  analogOutput,
  commandStatusText,
  crob,
  type AnalogVariation,
  type Kind,
  type Point,
} from './dnp3.js';

export interface Dnp3Options {
  host: string;
  port?: number;
  masterAddress?: number;
  outstationAddress?: number;
  timeoutMs?: number;
  /** Class 0 (static) + event poll period, seconds; 0 = only at connect. */
  integrityPeriodS?: number;
  /** Event poll (classes 1-3) period, milliseconds; 0 = off. */
  eventPollMs?: number;
  /** Ask the outstation to stop unsolicited reports at connect (they would need confirms). Default true. */
  disableUnsolicited?: boolean;
  /** Select, then operate, instead of direct operate. */
  selectBeforeOperate?: boolean;
}

export interface Address {
  kind: Kind;
  index: number;
}

const KINDS: Record<string, Kind> = {
  BI: 'bi',
  DBI: 'dbi',
  BO: 'bo',
  AI: 'ai',
  CT: 'ct',
  FCT: 'fct',
  AO: 'ao',
};

/** `AI5`, `BI3`, `DBI2`, `BO4` (binary output status), `AO1` (analog output status), `CT0`, `FCT0`. */
export function parseAddress(address: string): Address {
  const m = /^(BI|DBI|BO|AI|CT|FCT|AO)(\d{1,5})$/i.exec(address.trim());
  if (!m) throw new Error(`invalid DNP3 address "${address}" (examples: AI5, BI3, BO4, AO1, CT0)`);
  const index = Number(m[2]);
  if (index > 65535) throw new Error(`index out of range in "${address}"`);
  return { kind: KINDS[(m[1] as string).toUpperCase()] as Kind, index };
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
  const f = p.flags;
  if (f & 0x04) [quality, sub] = ['bad', 'comm_failure'];
  else if (!(f & 0x01)) [quality, sub] = ['bad', 'sensor_fail'];
  else if (f & 0x02) [quality, sub] = ['stale', 'stale'];
  else if (f & 0x18) [quality, sub] = ['uncertain', 'unknown'];
  else if ((p.kind === 'ai' || p.kind === 'ao') && f & 0x20)
    [quality, sub] = ['uncertain', 'out_of_range'];
  else if ((p.kind === 'ai' || p.kind === 'ao') && f & 0x40)
    [quality, sub] = ['uncertain', 'sensor_fail'];
  else if ((p.kind === 'ct' || p.kind === 'fct') && f & 0x40)
    [quality, sub] = ['uncertain', 'unknown'];

  let value: TagValue = p.value;
  if (p.kind === 'dbi') {
    if (p.value === 0 || p.value === 3) {
      if (quality === 'good') [quality, sub] = ['uncertain', 'unknown'];
      value = type === 'bool' ? null : p.value;
    } else if (type === 'bool') value = p.value === 2;
  } else if (type === 'bool') value = p.value !== 0;
  else if (type === 'string') return bad(address, 'config_error');
  const out: ItemResult = { address, value, quality };
  if (sub) out.subQuality = sub;
  if (p.time !== undefined) out.timestamp = p.time;
  return out;
}

interface Subscriber {
  items: Map<string, ItemRef[]>;
  callback: (updates: ItemUpdate[]) => void;
  onError?: (e: Error) => void;
}

const key = (kind: Kind, index: number) => `${kind}:${index}`;

function analogVariation(type: ItemRef['type']): AnalogVariation {
  switch (type) {
    case 'int16':
    case 'uint16':
      return 2;
    case 'float32':
      return 3;
    case 'float64':
      return 4;
    default:
      return 1;
  }
}

export class Dnp3Driver implements Driver {
  readonly info: { id: string; protocol: string };
  private client: Dnp3Client | undefined;
  private readonly points = new Map<string, Point>();
  private readonly subscribers = new Set<Subscriber>();
  private timers: NodeJS.Timeout[] = [];
  private polling = false;
  private polls = 0;
  private events = 0;
  private commands = 0;
  private lastError: string | undefined;
  private lastIntegrity: number | undefined;

  constructor(
    ctx: DriverContext,
    private readonly o: Dnp3Options,
  ) {
    this.info = { id: ctx.connectionName, protocol: 'dnp3' };
  }

  async connect(): Promise<void> {
    const o = this.o;
    const c = new Dnp3Client({
      host: o.host,
      port: o.port ?? 20000,
      masterAddress: o.masterAddress ?? 1,
      outstationAddress: o.outstationAddress ?? 10,
      timeoutMs: o.timeoutMs ?? 5000,
      connectTimeoutMs: o.timeoutMs ?? 5000,
    });
    c.onUnsolicited = (r) => this.apply(r.points);
    c.onClose = (e) => {
      this.lastError = e?.message;
      this.stopTimers();
      for (const s of this.subscribers) s.onError?.(e ?? new Error('connection closed'));
    };
    this.points.clear();
    await c.connect();
    this.client = c;
    try {
      if (o.disableUnsolicited !== false) {
        try {
          await c.request(FC.DISABLE_UNSOLICITED, Buffer.concat([CLASS.c1, CLASS.c2, CLASS.c3]));
        } catch (e) {
          // an outstation without unsolicited support may answer with an error IIN; a dead link throws below
          if (!c.connected) throw e;
        }
      }
      await this.poll(true);
    } catch (e) {
      c.close();
      this.client = undefined;
      throw e;
    }
    const events = o.eventPollMs ?? 1000;
    if (events > 0) this.timers.push(this.every(events, () => this.poll(false)));
    const integrity = (o.integrityPeriodS ?? 60) * 1000;
    if (integrity > 0) this.timers.push(this.every(integrity, () => this.poll(true)));
  }

  private every(ms: number, fn: () => Promise<void>): NodeJS.Timeout {
    const t = setInterval(() => {
      fn().catch((e: Error) => {
        this.lastError = `poll: ${e.message}`;
      });
    }, ms);
    t.unref();
    return t;
  }

  private stopTimers() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  async disconnect(): Promise<void> {
    this.stopTimers();
    this.client?.close();
    this.client = undefined;
  }

  private need(): Dnp3Client {
    if (!this.client?.connected) throw new Error('DNP3 link is closed');
    return this.client;
  }

  /** Integrity poll (classes 1, 2, 3, 0) or event poll (classes 1, 2, 3). */
  private async poll(integrity: boolean): Promise<void> {
    if (this.polling) return;
    const c = this.need();
    this.polling = true;
    try {
      this.polls++;
      const objs = integrity
        ? Buffer.concat([CLASS.c1, CLASS.c2, CLASS.c3, CLASS.c0])
        : Buffer.concat([CLASS.c1, CLASS.c2, CLASS.c3]);
      const r: Response = await c.request(
        FC.READ,
        objs,
        (this.o.timeoutMs ?? 5000) * (integrity ? 3 : 1),
      );
      if (integrity) this.lastIntegrity = Date.now();
      else this.events += r.points.length;
      this.apply(r.points);
      if (r.iin.deviceRestart) {
        try {
          await c.request(FC.WRITE, CLEAR_RESTART);
        } catch (e) {
          if (!c.connected) throw e;
        }
      }
      if (r.iin.eventOverflow && !integrity) {
        this.polling = false;
        await this.poll(true);
      }
    } finally {
      this.polling = false;
    }
  }

  private apply(points: Point[]): void {
    const touched = new Set<string>();
    for (const p of points) {
      const k = key(p.kind, p.index);
      const old = this.points.get(k);
      this.points.set(k, p);
      if (!old || old.value !== p.value || old.flags !== p.flags || old.time !== p.time)
        touched.add(k);
    }
    if (!touched.size) return;
    for (const s of this.subscribers) {
      const updates: ItemUpdate[] = [];
      for (const k of touched) {
        const items = s.items.get(k);
        const p = this.points.get(k);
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
        const p = this.points.get(key(a.kind, a.index));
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
        const k = key(a.kind, a.index);
        sub.items.set(k, [...(sub.items.get(k) ?? []), item]);
        const p = this.points.get(k);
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
      const c = this.need();
      const a = parseAddress(item.address);
      let objects: Buffer;
      if (a.kind === 'bo') {
        if (typeof value !== 'boolean' && value !== 0 && value !== 1)
          return { ok: false, error: 'a binary output takes a boolean' };
        objects = crob(a.index, value === true || value === 1 ? 0x03 : 0x04); // latch on / latch off
      } else if (a.kind === 'ao') {
        if (typeof value !== 'number' || !Number.isFinite(value))
          return { ok: false, error: 'an analog output takes a finite number' };
        const v = analogVariation(item.type);
        if ((v === 1 || v === 2) && !Number.isInteger(value))
          return { ok: false, error: `${value} is not an integer` };
        const lim = v === 2 ? 32768 : 2147483648;
        if ((v === 1 || v === 2) && (value < -lim || value >= lim))
          return { ok: false, error: `${value} does not fit the analog output` };
        objects = analogOutput(a.index, v, value);
      } else return { ok: false, error: `${a.kind.toUpperCase()} points are read-only` };

      this.commands++;
      const check = (r: Response, step: string) => {
        const e = r.commands[0];
        if (!e) throw new Error(`${step}: no command status in the response`);
        if (e.status !== 0) throw new Error(`${step}: ${commandStatusText(e.status)}`);
      };
      await c.exclusive(async (send) => {
        if (this.o.selectBeforeOperate) {
          check(await send(FC.SELECT, objects), 'select');
          check(await send(FC.OPERATE, objects), 'operate');
        } else check(await send(FC.DIRECT_OPERATE, objects), 'direct operate');
      });
      // read back soon: the outstation reports the change through its events
      this.poll(false).catch(() => undefined);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  diagnostics(): DriverDiagnostics {
    return {
      details: {
        host: `${this.o.host}:${this.o.port ?? 20000}`,
        connected: !!this.client?.connected,
        link: `${this.o.masterAddress ?? 1} -> ${this.o.outstationAddress ?? 10}`,
        points: this.points.size,
        polls: this.polls,
        eventsReceived: this.events,
        commands: this.commands,
        framesSent: this.client?.framesSent ?? 0,
        framesReceived: this.client?.framesReceived ?? 0,
        ...(this.lastIntegrity
          ? { lastIntegrity: new Date(this.lastIntegrity).toISOString() }
          : {}),
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }
}
