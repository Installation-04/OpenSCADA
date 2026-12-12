import type {
  Driver,
  DriverContext,
  DriverDiagnostics,
  ItemRef,
  ItemResult,
  SubQuality,
  TagValue,
  WriteResult,
} from '@openscada/plugin-api';
import { McClient } from './client.js';
import {
  DEFAULT_ROUTE,
  MAX_BITS,
  MAX_WORDS,
  McError,
  isAddressError,
  parseAddress,
  readRequest,
  unpackBits,
  writeRequest,
  type McAddress,
  type Route,
  type Series,
} from './mc.js';

export interface McOptions {
  host: string;
  port?: number;
  series?: Series;
  networkNo?: number;
  pcNo?: number;
  moduleIo?: number;
  moduleStation?: number;
  /** Monitoring timer in units of 250 ms. */
  monitoringTimer?: number;
  timeoutMs?: number;
  /** Words between two items that may still be read in one request. */
  maxGap?: number;
}

type Kind = 'bool' | 'i16' | 'u16' | 'i32' | 'u32' | 'f32' | 'f64' | 'i64' | 'str';

const WORDS: Record<Kind, number> = {
  bool: 1,
  i16: 1,
  u16: 1,
  i32: 2,
  u32: 2,
  f32: 2,
  f64: 4,
  i64: 4,
  str: 0,
};

const kindOf = (t: ItemRef['type'] | undefined): Kind => {
  switch (t) {
    case 'bool':
      return 'bool';
    case 'int16':
      return 'i16';
    case 'uint16':
    case undefined:
      return 'u16';
    case 'int32':
      return 'i32';
    case 'uint32':
      return 'u32';
    case 'float32':
      return 'f32';
    case 'float64':
      return 'f64';
    case 'int64':
      return 'i64';
    case 'string':
      return 'str';
    default:
      return 'i16';
  }
};

interface Target {
  item: ItemRef;
  addr: McAddress;
  kind: Kind;
  /** Number of device points (bits for bit devices, words otherwise). */
  points: number;
}

const bad = (item: ItemRef, sub: SubQuality): ItemResult => ({
  address: item.address,
  value: null,
  quality: 'bad',
  subQuality: sub,
});

function plan(item: ItemRef): Target {
  const addr = parseAddress(item.address);
  let kind = kindOf(item.type);
  if (addr.strLen !== undefined) kind = 'str';
  if (addr.bit !== undefined) kind = 'bool';
  if (addr.info.bit) {
    if (kind !== 'bool' && kind !== 'u16' && kind !== 'i16')
      throw new Error(`bit device ${addr.device} holds booleans, not ${item.type}`);
    return { item, addr, kind: 'bool', points: 1 };
  }
  if (kind === 'str') {
    if (addr.strLen === undefined)
      throw new Error(`strings need a length: ${addr.device}${addr.number}:s20`);
    return { item, addr, kind, points: Math.ceil(addr.strLen / 2) };
  }
  return { item, addr, kind, points: WORDS[kind] };
}

function decode(t: Target, words: Buffer, bit: number | undefined): TagValue {
  switch (t.kind) {
    case 'bool':
      return bit !== undefined
        ? (words.readUInt16LE(0) >> bit) & 1
          ? true
          : false
        : words[0] === 1;
    case 'i16':
      return words.readInt16LE(0);
    case 'u16':
      return words.readUInt16LE(0);
    case 'i32':
      return words.readInt32LE(0);
    case 'u32':
      return words.readUInt32LE(0);
    case 'f32':
      return words.readFloatLE(0);
    case 'f64':
      return words.readDoubleLE(0);
    case 'i64':
      return Number(words.readBigInt64LE(0));
    case 'str': {
      const s = words.subarray(0, t.addr.strLen).toString('latin1');
      const z = s.indexOf('\0');
      return z >= 0 ? s.slice(0, z) : s;
    }
  }
}

function encode(t: Target, value: TagValue): Buffer {
  if (value === null) throw new Error('no value');
  const num = (): number => {
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw new Error(`not a number: ${String(value)}`);
    return value;
  };
  const int = (min: number, max: number): number => {
    const v = num();
    if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${v} does not fit ${t.kind}`);
    return v;
  };
  const b = Buffer.alloc(t.points * 2);
  switch (t.kind) {
    case 'bool':
      b[0] = value === true || value === 1 ? 1 : 0;
      if (typeof value !== 'boolean' && value !== 0 && value !== 1)
        throw new Error('not a boolean');
      return b;
    case 'i16':
      b.writeInt16LE(int(-32768, 32767));
      return b;
    case 'u16':
      b.writeUInt16LE(int(0, 65535));
      return b;
    case 'i32':
      b.writeInt32LE(int(-2147483648, 2147483647));
      return b;
    case 'u32':
      b.writeUInt32LE(int(0, 4294967295));
      return b;
    case 'f32':
      b.writeFloatLE(num());
      return b;
    case 'f64':
      b.writeDoubleLE(num());
      return b;
    case 'i64':
      b.writeBigInt64LE(BigInt(int(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)));
      return b;
    case 'str': {
      const s = String(value);
      if (s.length > (t.addr.strLen as number))
        throw new Error(`string longer than ${t.addr.strLen}`);
      b.write(s, 0, 'latin1');
      return b;
    }
  }
}

interface Group {
  device: string;
  bit: boolean;
  start: number;
  end: number; // exclusive
  members: Target[];
}

export class McDriver implements Driver {
  readonly info: { id: string; protocol: string };
  private client: McClient | undefined;
  private readonly route: Route;
  private readonly series: Series;
  private requests = 0;
  private itemErrors = 0;
  private lastError: string | undefined;

  constructor(
    ctx: DriverContext,
    private readonly o: McOptions,
  ) {
    this.info = { id: ctx.connectionName, protocol: 'mitsubishi-mc' };
    this.series = o.series ?? 'q';
    this.route = {
      network: o.networkNo ?? DEFAULT_ROUTE.network,
      pc: o.pcNo ?? DEFAULT_ROUTE.pc,
      moduleIo: o.moduleIo ?? DEFAULT_ROUTE.moduleIo,
      moduleStation: o.moduleStation ?? DEFAULT_ROUTE.moduleStation,
      timer: o.monitoringTimer ?? DEFAULT_ROUTE.timer,
    };
  }

  async connect(): Promise<void> {
    const c = new McClient({
      host: this.o.host,
      port: this.o.port ?? 5007,
      timeoutMs: this.o.timeoutMs ?? 2000,
    });
    await c.connect();
    this.client = c;
  }

  async disconnect(): Promise<void> {
    this.client?.close();
    this.client = undefined;
  }

  private need(): McClient {
    if (!this.client?.connected) throw new Error('MC connection is closed');
    return this.client;
  }

  /** Merges neighbouring items of one device into as few requests as possible. */
  private group(targets: Target[]): Group[] {
    const gap = this.o.maxGap ?? 8;
    const sorted = [...targets].sort(
      (a, b) => a.addr.device.localeCompare(b.addr.device) || a.addr.number - b.addr.number,
    );
    const groups: Group[] = [];
    for (const t of sorted) {
      const bit = t.addr.info.bit;
      const start = t.addr.number;
      const end = start + t.points;
      const max = bit ? MAX_BITS : MAX_WORDS;
      const g = groups[groups.length - 1];
      if (
        g &&
        g.device === t.addr.device &&
        start <= g.end + gap &&
        Math.max(g.end, end) - g.start <= max
      ) {
        g.end = Math.max(g.end, end);
        g.members.push(t);
      } else groups.push({ device: t.addr.device, bit, start, end, members: [t] });
    }
    return groups;
  }

  async read(items: ItemRef[]): Promise<ItemResult[]> {
    const client = this.need();
    const out = new Map<string, ItemResult>();
    const targets: Target[] = [];
    for (const item of items) {
      try {
        targets.push(plan(item));
      } catch (e) {
        this.itemErrors++;
        this.lastError = `${item.address}: ${(e as Error).message}`;
        out.set(item.address, bad(item, 'config_error'));
      }
    }
    for (const g of this.group(targets)) {
      this.requests++;
      const r = await client.request(
        readRequest(this.route, this.series, g.device, g.start, g.end - g.start),
      );
      if (r.endCode !== 0) {
        const err = new McError(r.endCode);
        this.itemErrors += g.members.length;
        this.lastError = `${g.device}${g.start}: ${err.message}`;
        // a group with one bad address fails as a whole: retry alone to isolate it
        if (g.members.length > 1 && isAddressError(r.endCode)) {
          for (const t of g.members) await this.readOne(client, t, out);
          continue;
        }
        for (const t of g.members)
          out.set(
            t.item.address,
            bad(t.item, isAddressError(r.endCode) ? 'config_error' : 'unknown'),
          );
        continue;
      }
      const raw = g.bit ? unpackBits(r.data, g.end - g.start) : r.data;
      for (const t of g.members) this.fill(t, raw, g, out);
    }
    return items.map((i) => out.get(i.address) ?? bad(i, 'unknown'));
  }

  private async readOne(client: McClient, t: Target, out: Map<string, ItemResult>): Promise<void> {
    this.requests++;
    const r = await client.request(
      readRequest(this.route, this.series, t.addr.device, t.addr.number, t.points),
    );
    if (r.endCode !== 0) {
      this.lastError = `${t.item.address}: ${new McError(r.endCode).message}`;
      out.set(t.item.address, bad(t.item, isAddressError(r.endCode) ? 'config_error' : 'unknown'));
      return;
    }
    const raw = t.addr.info.bit ? unpackBits(r.data, t.points) : r.data;
    this.fill(t, raw, { start: t.addr.number } as Group, out);
  }

  private fill(
    t: Target,
    raw: Buffer,
    g: Pick<Group, 'start'>,
    out: Map<string, ItemResult>,
  ): void {
    try {
      const off = t.addr.info.bit ? t.addr.number - g.start : (t.addr.number - g.start) * 2;
      const slice = raw.subarray(off, off + (t.addr.info.bit ? 1 : t.points * 2));
      const value = decode(t, slice, t.addr.bit);
      out.set(t.item.address, { address: t.item.address, value, quality: 'good' });
    } catch (e) {
      this.itemErrors++;
      this.lastError = `${t.item.address}: ${(e as Error).message}`;
      out.set(t.item.address, bad(t.item, 'config_error'));
    }
  }

  async write(item: ItemRef, value: TagValue): Promise<WriteResult> {
    try {
      const client = this.need();
      const t = plan(item);
      if (t.addr.bit !== undefined)
        return {
          ok: false,
          error: 'Writing one bit of a word is not supported: use a bit device (M, Y…)',
        };
      const data = encode(t, value);
      this.requests++;
      const r = await client.request(
        writeRequest(
          this.route,
          this.series,
          t.addr.device,
          t.addr.number,
          t.addr.info.bit ? 1 : t.points,
          data,
        ),
      );
      if (r.endCode !== 0) return { ok: false, error: new McError(r.endCode).message };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  diagnostics(): DriverDiagnostics {
    return {
      details: {
        host: `${this.o.host}:${this.o.port ?? 5007}`,
        connected: !!this.client?.connected,
        series: this.series,
        requests: this.requests,
        itemErrors: this.itemErrors,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }
}
