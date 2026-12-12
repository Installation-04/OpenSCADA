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
import { FinsClient } from './client.js';
import {
  FinsError,
  MAX_WORDS,
  fromWire,
  isAddressError,
  parseAddress,
  readRequest,
  toWire,
  writeRequest,
  type FinsAddress,
  type WordOrder,
} from './fins.js';

export interface FinsOptions {
  host: string;
  port?: number;
  transport?: 'udp' | 'tcp';
  /** PLC node number (UDP: usually the last byte of its IP; TCP: given by the PLC when omitted). */
  destNode?: number;
  /** Our node number (UDP: the last byte of our IP unless the PLC uses auto-assignment; TCP: automatic). */
  sourceNode?: number;
  destNetwork?: number;
  destUnit?: number;
  timeoutMs?: number;
  retries?: number;
  wordOrder?: WordOrder;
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

const kindOf = (t: ItemRef['type'] | undefined): Kind =>
  t === 'bool'
    ? 'bool'
    : t === 'int16'
      ? 'i16'
      : t === 'int32'
        ? 'i32'
        : t === 'uint32'
          ? 'u32'
          : t === 'float32'
            ? 'f32'
            : t === 'float64'
              ? 'f64'
              : t === 'int64'
                ? 'i64'
                : t === 'string'
                  ? 'str'
                  : 'u16';

interface Target {
  item: ItemRef;
  addr: FinsAddress;
  kind: Kind;
  words: number;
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
  if (kind === 'str') {
    if (addr.strLen === undefined)
      throw new Error(`strings need a length: ${addr.area}${addr.word}:s20`);
    return { item, addr, kind, words: Math.ceil(addr.strLen / 2) };
  }
  return { item, addr, kind, words: addr.bit !== undefined ? 1 : WORDS[kind] };
}

function decode(t: Target, wire: Buffer, order: WordOrder): TagValue {
  if (t.kind === 'bool')
    return t.addr.bit !== undefined
      ? ((wire.readUInt16BE(0) >> t.addr.bit) & 1) === 1
      : wire.readUInt16BE(0) !== 0;
  if (t.kind === 'i16') return wire.readInt16BE(0);
  if (t.kind === 'u16') return wire.readUInt16BE(0);
  if (t.kind === 'str') {
    const s = wire.subarray(0, t.addr.strLen).toString('latin1');
    const z = s.indexOf('\0');
    return z >= 0 ? s.slice(0, z) : s;
  }
  const v = fromWire(wire, order);
  switch (t.kind) {
    case 'i32':
      return v.readInt32LE(0);
    case 'u32':
      return v.readUInt32LE(0);
    case 'f32':
      return v.readFloatLE(0);
    case 'f64':
      return v.readDoubleLE(0);
    default:
      return Number(v.readBigInt64LE(0));
  }
}

function encode(t: Target, value: TagValue, order: WordOrder): Buffer {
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
  if (t.kind === 'str') {
    const s = String(value);
    if (s.length > (t.addr.strLen as number))
      throw new Error(`string longer than ${t.addr.strLen}`);
    const b = Buffer.alloc(t.words * 2);
    b.write(s, 0, 'latin1');
    return b;
  }
  const le = Buffer.alloc(t.words * 2);
  switch (t.kind) {
    case 'bool':
      if (typeof value !== 'boolean' && value !== 0 && value !== 1)
        throw new Error('not a boolean');
      return Buffer.from([0, value === true || value === 1 ? 1 : 0]);
    case 'i16': {
      const b = Buffer.alloc(2);
      b.writeInt16BE(int(-32768, 32767));
      return b;
    }
    case 'u16': {
      const b = Buffer.alloc(2);
      b.writeUInt16BE(int(0, 65535));
      return b;
    }
    case 'i32':
      le.writeInt32LE(int(-2147483648, 2147483647));
      break;
    case 'u32':
      le.writeUInt32LE(int(0, 4294967295));
      break;
    case 'f32':
      le.writeFloatLE(num());
      break;
    case 'f64':
      le.writeDoubleLE(num());
      break;
    default:
      le.writeBigInt64LE(BigInt(int(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)));
  }
  return toWire(le, order);
}

interface Group {
  code: number;
  area: string;
  start: number;
  end: number;
  members: Target[];
}

export class FinsDriver implements Driver {
  readonly info: { id: string; protocol: string };
  private client: FinsClient | undefined;
  private readonly order: WordOrder;
  private requests = 0;
  private itemErrors = 0;
  private lastError: string | undefined;

  constructor(
    ctx: DriverContext,
    private readonly o: FinsOptions,
  ) {
    this.info = { id: ctx.connectionName, protocol: 'omron-fins' };
    this.order = o.wordOrder ?? 'low-first';
  }

  async connect(): Promise<void> {
    const transport = this.o.transport ?? 'udp';
    const last = Number(this.o.host.split('.')[3]);
    const c = new FinsClient({
      host: this.o.host,
      port: this.o.port ?? 9600,
      transport,
      timeoutMs: this.o.timeoutMs ?? 2000,
      retries: this.o.retries ?? 1,
      destNode:
        this.o.destNode ?? (transport === 'udp' && last > 0 && last < 255 ? last : undefined),
      sourceNode: this.o.sourceNode,
      destNetwork: this.o.destNetwork ?? 0,
      destUnit: this.o.destUnit ?? 0,
    });
    await c.connect();
    // UDP has no connection: prove that the PLC answers before reporting "connected"
    const r = await c.request((route, sid) => readRequest(route, sid, 0x82, 0, 0, 1));
    if (r.command !== 0x0101) {
      c.close();
      throw new Error('unexpected FINS reply to the first request');
    }
    this.client = c;
  }

  async disconnect(): Promise<void> {
    this.client?.close();
    this.client = undefined;
  }

  private need(): FinsClient {
    if (!this.client?.connected) throw new Error('FINS connection is closed');
    return this.client;
  }

  private group(targets: Target[]): Group[] {
    const gap = this.o.maxGap ?? 8;
    const sorted = [...targets].sort(
      (a, b) => a.addr.wordCode - b.addr.wordCode || a.addr.word - b.addr.word,
    );
    const groups: Group[] = [];
    for (const t of sorted) {
      const start = t.addr.word;
      const end = start + t.words;
      const g = groups[groups.length - 1];
      if (
        g &&
        g.code === t.addr.wordCode &&
        start <= g.end + gap &&
        Math.max(g.end, end) - g.start <= MAX_WORDS
      ) {
        g.end = Math.max(g.end, end);
        g.members.push(t);
      } else groups.push({ code: t.addr.wordCode, area: t.addr.area, start, end, members: [t] });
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
      const r = await client.request((route, sid) =>
        readRequest(route, sid, g.code, g.start, 0, g.end - g.start),
      );
      if (r.endCode !== 0) {
        this.itemErrors += g.members.length;
        this.lastError = `${g.area}${g.start}: ${new FinsError(r.endCode).message}`;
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
      for (const t of g.members) this.fill(t, r.data, g.start, out);
    }
    return items.map((i) => out.get(i.address) ?? bad(i, 'unknown'));
  }

  private async readOne(
    client: FinsClient,
    t: Target,
    out: Map<string, ItemResult>,
  ): Promise<void> {
    this.requests++;
    const r = await client.request((route, sid) =>
      readRequest(route, sid, t.addr.wordCode, t.addr.word, 0, t.words),
    );
    if (r.endCode !== 0) {
      this.lastError = `${t.item.address}: ${new FinsError(r.endCode).message}`;
      out.set(t.item.address, bad(t.item, isAddressError(r.endCode) ? 'config_error' : 'unknown'));
      return;
    }
    this.fill(t, r.data, t.addr.word, out);
  }

  private fill(t: Target, raw: Buffer, start: number, out: Map<string, ItemResult>): void {
    try {
      const off = (t.addr.word - start) * 2;
      const slice = raw.subarray(off, off + t.words * 2);
      if (slice.length < t.words * 2) throw new Error('short reply');
      out.set(t.item.address, {
        address: t.item.address,
        value: decode(t, slice, this.order),
        quality: 'good',
      });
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
      let data: Buffer;
      let code = t.addr.wordCode;
      let count = t.words;
      let bit = 0;
      if (t.addr.bit !== undefined) {
        // one bit of a word: bit-access area, one data byte
        if (typeof value !== 'boolean' && value !== 0 && value !== 1)
          throw new Error('not a boolean');
        data = Buffer.from([value === true || value === 1 ? 1 : 0]);
        code = t.addr.bitCode;
        count = 1;
        bit = t.addr.bit;
      } else data = encode(t, value, this.order);
      this.requests++;
      const r = await client.request((route, sid) =>
        writeRequest(route, sid, code, t.addr.word, bit, count, data),
      );
      if (r.endCode !== 0) return { ok: false, error: new FinsError(r.endCode).message };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  diagnostics(): DriverDiagnostics {
    return {
      details: {
        host: `${this.o.host}:${this.o.port ?? 9600}`,
        transport: this.o.transport ?? 'udp',
        connected: !!this.client?.connected,
        requests: this.requests,
        itemErrors: this.itemErrors,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }
}
