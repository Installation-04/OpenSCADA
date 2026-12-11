/**
 * Minimal Sparkplug B (protobuf) codec: the `Payload` and `Metric` messages of
 * `sparkplug_b.proto` (Eclipse Tahu). Fields we do not use are skipped when decoding.
 * Verified against protobufjs and the official .proto in the tests.
 */

export const DataType = {
  Unknown: 0,
  Int8: 1,
  Int16: 2,
  Int32: 3,
  Int64: 4,
  UInt8: 5,
  UInt16: 6,
  UInt32: 7,
  UInt64: 8,
  Float: 9,
  Double: 10,
  Boolean: 11,
  String: 12,
  DateTime: 13,
  Text: 14,
  UUID: 15,
  DataSet: 16,
  Bytes: 17,
  File: 18,
  Template: 19,
} as const;

export type MetricValue = number | bigint | boolean | string | Uint8Array | null;

export interface Metric {
  name?: string;
  alias?: bigint;
  /** ms since epoch */
  timestamp?: bigint;
  datatype?: number;
  isHistorical?: boolean;
  isTransient?: boolean;
  isNull?: boolean;
  /** Which `value` member was present: only the scalar kinds are decoded. */
  value?: MetricValue;
  /** True when the value is a kind this codec does not decode (DataSet, Template, extension). */
  unsupportedValue?: boolean;
}

export interface Payload {
  timestamp?: bigint;
  metrics: Metric[];
  seq?: bigint;
  uuid?: string;
}

const MAX_U64 = (1n << 64n) - 1n;

class Reader {
  pos = 0;
  constructor(readonly buf: Uint8Array) {}
  get done(): boolean {
    return this.pos >= this.buf.length;
  }
  varint(): bigint {
    let r = 0n;
    let shift = 0n;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.buf.length) throw new Error('truncated varint');
      const b = this.buf[this.pos++] as number;
      r |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return r & MAX_U64;
      shift += 7n;
    }
    throw new Error('varint too long');
  }
  bytes(): Uint8Array {
    const n = Number(this.varint());
    if (n < 0 || this.pos + n > this.buf.length) throw new Error('truncated field');
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  fixed32(): DataView {
    if (this.pos + 4 > this.buf.length) throw new Error('truncated fixed32');
    const v = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 4);
    this.pos += 4;
    return v;
  }
  fixed64(): DataView {
    if (this.pos + 8 > this.buf.length) throw new Error('truncated fixed64');
    const v = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 8);
    this.pos += 8;
    return v;
  }
  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 1) this.fixed64();
    else if (wire === 2) this.bytes();
    else if (wire === 5) this.fixed32();
    else throw new Error(`unsupported wire type ${wire}`);
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

function decodeMetric(buf: Uint8Array): Metric {
  const r = new Reader(buf);
  const m: Metric = {};
  while (!r.done) {
    const tag = Number(r.varint());
    const field = tag >>> 3;
    const wire = tag & 7;
    switch (field) {
      case 1:
        m.name = utf8.decode(r.bytes());
        break;
      case 2:
        m.alias = r.varint();
        break;
      case 3:
        m.timestamp = r.varint();
        break;
      case 4:
        m.datatype = Number(r.varint());
        break;
      case 5:
        m.isHistorical = r.varint() !== 0n;
        break;
      case 6:
        m.isTransient = r.varint() !== 0n;
        break;
      case 7:
        m.isNull = r.varint() !== 0n;
        break;
      case 10: // int_value (uint32): sign depends on the datatype, resolved by the caller
        m.value = Number(r.varint() & 0xffffffffn);
        break;
      case 11: // long_value (uint64)
        m.value = r.varint();
        break;
      case 12:
        m.value = r.fixed32().getFloat32(0, true);
        break;
      case 13:
        m.value = r.fixed64().getFloat64(0, true);
        break;
      case 14:
        m.value = r.varint() !== 0n;
        break;
      case 15:
        m.value = utf8.decode(r.bytes());
        break;
      case 16:
        m.value = r.bytes().slice();
        break;
      case 17:
      case 18:
      case 19:
        r.skip(wire);
        m.unsupportedValue = true;
        break;
      default:
        r.skip(wire);
    }
  }
  return m;
}

export function decodePayload(buf: Uint8Array): Payload {
  const r = new Reader(buf);
  const p: Payload = { metrics: [] };
  while (!r.done) {
    const tag = Number(r.varint());
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 0) p.timestamp = r.varint();
    else if (field === 2 && wire === 2) p.metrics.push(decodeMetric(r.bytes()));
    else if (field === 3 && wire === 0) p.seq = r.varint();
    else if (field === 4 && wire === 2) p.uuid = utf8.decode(r.bytes());
    else r.skip(wire);
  }
  return p;
}

class Writer {
  private parts: number[] = [];
  varint(v: bigint | number): void {
    let x = typeof v === 'bigint' ? v & MAX_U64 : BigInt(v) & MAX_U64;
    while (x > 0x7fn) {
      this.parts.push(Number(x & 0x7fn) | 0x80);
      x >>= 7n;
    }
    this.parts.push(Number(x));
  }
  tag(field: number, wire: number): void {
    this.varint((field << 3) | wire);
  }
  bytes(field: number, b: Uint8Array): void {
    this.tag(field, 2);
    this.varint(b.length);
    for (const x of b) this.parts.push(x);
  }
  string(field: number, s: string): void {
    this.bytes(field, new TextEncoder().encode(s));
  }
  uint(field: number, v: bigint | number): void {
    this.tag(field, 0);
    this.varint(v);
  }
  float32(field: number, v: number): void {
    this.tag(field, 5);
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, v, true);
    this.parts.push(...b);
  }
  float64(field: number, v: number): void {
    this.tag(field, 1);
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, v, true);
    this.parts.push(...b);
  }
  finish(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

/** Value members to write, by datatype. */
function writeValue(w: Writer, datatype: number, v: MetricValue): void {
  switch (datatype) {
    case DataType.Int8:
    case DataType.Int16:
    case DataType.Int32: {
      const bits = datatype === DataType.Int8 ? 8 : datatype === DataType.Int16 ? 16 : 32;
      // Two's complement within the datatype's width, carried as uint32.
      w.uint(10, BigInt.asUintN(bits, BigInt(Math.trunc(Number(v)))));
      break;
    }
    case DataType.UInt8:
    case DataType.UInt16:
    case DataType.UInt32:
      w.uint(10, BigInt(Math.trunc(Number(v))));
      break;
    case DataType.Int64:
      w.uint(11, BigInt.asUintN(64, BigInt(typeof v === 'bigint' ? v : Math.trunc(Number(v)))));
      break;
    case DataType.UInt64:
    case DataType.DateTime:
      w.uint(11, BigInt(typeof v === 'bigint' ? v : Math.trunc(Number(v))));
      break;
    case DataType.Float:
      w.float32(12, Number(v));
      break;
    case DataType.Double:
      w.float64(13, Number(v));
      break;
    case DataType.Boolean:
      w.uint(14, v ? 1 : 0);
      break;
    case DataType.String:
    case DataType.Text:
    case DataType.UUID:
      w.string(15, String(v));
      break;
    default:
      throw new Error(`cannot encode datatype ${datatype}`);
  }
}

export function encodePayload(p: Payload): Uint8Array {
  const w = new Writer();
  if (p.timestamp !== undefined) w.uint(1, p.timestamp);
  for (const m of p.metrics) {
    const mw = new Writer();
    if (m.name !== undefined) mw.string(1, m.name);
    if (m.alias !== undefined) mw.uint(2, m.alias);
    if (m.timestamp !== undefined) mw.uint(3, m.timestamp);
    if (m.datatype !== undefined) mw.uint(4, m.datatype);
    if (m.isHistorical) mw.uint(5, 1);
    if (m.isTransient) mw.uint(6, 1);
    if (m.isNull) mw.uint(7, 1);
    if (!m.isNull && m.value !== undefined && m.value !== null && m.datatype !== undefined) {
      if (m.value instanceof Uint8Array) mw.bytes(16, m.value);
      else writeValue(mw, m.datatype, m.value);
    }
    w.bytes(2, mw.finish());
  }
  if (p.seq !== undefined) w.uint(3, p.seq);
  if (p.uuid !== undefined) w.string(4, p.uuid);
  return w.finish();
}

/** Converts a decoded metric value to a tag value (numbers only; 64-bit integers lose precision above 2^53). */
export function toTagValue(m: Metric): number | boolean | string | null {
  if (m.isNull || m.value === undefined || m.value === null) return null;
  const v = m.value;
  const dt = m.datatype ?? DataType.Unknown;
  if (v instanceof Uint8Array) return null;
  if (typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v === 'bigint') {
    if (dt === DataType.Int64) return Number(BigInt.asIntN(64, v));
    return Number(v);
  }
  if (dt === DataType.Int8) return Number(BigInt.asIntN(8, BigInt(v)));
  if (dt === DataType.Int16) return Number(BigInt.asIntN(16, BigInt(v)));
  if (dt === DataType.Int32) return Number(BigInt.asIntN(32, BigInt(v)));
  return v;
}
