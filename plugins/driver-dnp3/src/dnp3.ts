/**
 * DNP3 (IEEE 1815) master side: link layer framing with CRCs, transport segments, application
 * fragments and the objects of the usual read / event / command workflow.
 */

// ---------------------------------------------------------------- CRC-16/DNP

const TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xa6bc : c >>> 1;
    t[i] = c;
  }
  return t;
})();

export function crc16(data: Uint8Array): number {
  let c = 0;
  for (const b of data) c = (c >>> 8) ^ (TABLE[(c ^ b) & 0xff] as number);
  return ~c & 0xffff;
}

// ---------------------------------------------------------------- link layer

export const LINK_MASTER_UNCONFIRMED = 0xc4;
const MAX_LINK_DATA = 250; // transport header + 249 bytes of application data

/** Wraps one transport segment (header + data, at most 250 bytes) into a link frame with CRCs. */
export function linkFrame(control: number, dest: number, src: number, userData: Buffer): Buffer {
  if (userData.length > MAX_LINK_DATA) throw new Error('link data too long');
  const head = Buffer.alloc(8);
  head[0] = 0x05;
  head[1] = 0x64;
  head[2] = 5 + userData.length;
  head[3] = control;
  head.writeUInt16LE(dest, 4);
  head.writeUInt16LE(src, 6);
  const parts: Buffer[] = [head, crcBuf(head)];
  for (let i = 0; i < userData.length; i += 16) {
    const block = userData.subarray(i, i + 16);
    parts.push(block, crcBuf(block));
  }
  return Buffer.concat(parts);
}

function crcBuf(b: Uint8Array): Buffer {
  const c = Buffer.alloc(2);
  c.writeUInt16LE(crc16(b));
  return c;
}

export interface LinkFrame {
  control: number;
  dest: number;
  src: number;
  data: Buffer;
}

/** Length in bytes of the link frame starting at the head of `buf`, or undefined when more is needed. */
export function linkFrameLength(buf: Buffer): number | undefined {
  if (buf.length < 3) return undefined;
  const dataLen = Math.max(0, (buf[2] as number) - 5);
  return 10 + dataLen + Math.ceil(dataLen / 16) * 2;
}

export class LinkError extends Error {}

/** Parses one complete frame, checking start bytes and every CRC. */
export function parseLinkFrame(f: Buffer): LinkFrame {
  if (f[0] !== 0x05 || f[1] !== 0x64) throw new LinkError('bad DNP3 start bytes');
  if (f.length < 10) throw new LinkError('short DNP3 frame');
  if (crc16(f.subarray(0, 8)) !== f.readUInt16LE(8)) throw new LinkError('DNP3 header CRC error');
  const len = (f[2] as number) - 5;
  if (len < 0) throw new LinkError('bad DNP3 length');
  const out: Buffer[] = [];
  let p = 10;
  for (let left = len; left > 0;) {
    const n = Math.min(16, left);
    const block = f.subarray(p, p + n);
    if (block.length !== n || crc16(block) !== f.readUInt16LE(p + n))
      throw new LinkError('DNP3 data CRC error');
    out.push(block);
    p += n + 2;
    left -= n;
  }
  return {
    control: f[3] as number,
    dest: f.readUInt16LE(4),
    src: f.readUInt16LE(6),
    data: Buffer.concat(out),
  };
}

// ---------------------------------------------------------------- transport layer

/** Splits an application fragment into transport segments (FIR/FIN + 6-bit sequence). */
export function segments(fragment: Buffer, firstSeq: number): Buffer[] {
  const out: Buffer[] = [];
  const size = MAX_LINK_DATA - 1;
  for (let i = 0, n = 0; i < fragment.length || n === 0; i += size, n++) {
    const last = i + size >= fragment.length;
    const hdr = ((n === 0 ? 0x40 : 0) | (last ? 0x80 : 0) | ((firstSeq + n) & 0x3f)) & 0xff;
    out.push(Buffer.concat([Buffer.from([hdr]), fragment.subarray(i, i + size)]));
    if (last) break;
  }
  return out;
}

/** Reassembles transport segments; returns the fragment when the last one arrives. */
export class Reassembler {
  private parts: Buffer[] = [];
  private seq = -1;

  push(segment: Buffer): Buffer | undefined {
    const h = segment[0] as number;
    const fir = (h & 0x40) !== 0;
    const fin = (h & 0x80) !== 0;
    const seq = h & 0x3f;
    if (fir) {
      this.parts = [];
      this.seq = seq;
    } else {
      if (this.seq < 0 || seq !== ((this.seq + 1) & 0x3f)) {
        this.seq = -1;
        this.parts = [];
        return undefined;
      }
      this.seq = seq;
    }
    this.parts.push(segment.subarray(1));
    if (!fin) return undefined;
    const all = Buffer.concat(this.parts);
    this.parts = [];
    this.seq = -1;
    return all;
  }
}

// ---------------------------------------------------------------- application layer

export const FC = {
  CONFIRM: 0x00,
  READ: 0x01,
  WRITE: 0x02,
  SELECT: 0x03,
  OPERATE: 0x04,
  DIRECT_OPERATE: 0x05,
  ENABLE_UNSOLICITED: 0x14,
  DISABLE_UNSOLICITED: 0x15,
  RESPONSE: 0x81,
  UNSOLICITED: 0x82,
} as const;

/** Request fragment: FIR+FIN, sequence, function, objects. */
export function request(seq: number, fn: number, objects: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0xc0 | (seq & 0x0f), fn]), objects]);
}

export const confirm = (seq: number, unsolicited = false): Buffer =>
  Buffer.from([0xc0 | (unsolicited ? 0x10 : 0) | (seq & 0x0f), FC.CONFIRM]);

/** Class 0 / 1 / 2 / 3 data object headers (group 60, qualifier 0x06 = all objects). */
export const CLASS = {
  c0: Buffer.from([60, 1, 0x06]),
  c1: Buffer.from([60, 2, 0x06]),
  c2: Buffer.from([60, 3, 0x06]),
  c3: Buffer.from([60, 4, 0x06]),
};

/** Write IIN bit 7 (DEVICE_RESTART) = 0: group 80 variation 1, index 7, one bit. */
export const CLEAR_RESTART = Buffer.from([80, 1, 0x00, 7, 7, 0x00]);

export interface Iin {
  raw: number;
  deviceRestart: boolean;
  needTime: boolean;
  class1: boolean;
  class2: boolean;
  class3: boolean;
  noFuncSupport: boolean;
  objectUnknown: boolean;
  parameterError: boolean;
  eventOverflow: boolean;
  alreadyExecuting: boolean;
  configCorrupt: boolean;
}

export function parseIin(b0: number, b1: number): Iin {
  return {
    raw: (b0 << 8) | b1,
    class1: !!(b0 & 0x02),
    class2: !!(b0 & 0x04),
    class3: !!(b0 & 0x08),
    needTime: !!(b0 & 0x10),
    deviceRestart: !!(b0 & 0x80),
    noFuncSupport: !!(b1 & 0x01),
    objectUnknown: !!(b1 & 0x02),
    parameterError: !!(b1 & 0x04),
    eventOverflow: !!(b1 & 0x08),
    alreadyExecuting: !!(b1 & 0x10),
    configCorrupt: !!(b1 & 0x20),
  };
}

export type Kind = 'bi' | 'dbi' | 'bo' | 'ai' | 'ct' | 'fct' | 'ao';

export interface Point {
  kind: Kind;
  index: number;
  /** Binary: 0/1; double-bit: 0..3; numbers as is. */
  value: number;
  flags: number;
  /** Absolute time of an event, ms since epoch. */
  time?: number;
}

export interface CommandEcho {
  index: number;
  status: number;
}

export interface ParsedResponse {
  iin: Iin;
  points: Point[];
  commands: CommandEcho[];
}

class Cursor {
  pos = 0;
  constructor(readonly b: Buffer) {}
  get left(): number {
    return this.b.length - this.pos;
  }
  need(n: number): void {
    if (this.left < n) throw new Error('truncated DNP3 object data');
  }
  u8(): number {
    this.need(1);
    return this.b[this.pos++] as number;
  }
  take(n: number): Buffer {
    this.need(n);
    const r = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return r;
  }
}

const time48 = (b: Buffer): number => b.readUIntLE(0, 6);

interface Layout {
  kind: Kind;
  /** Number of bytes per object. */
  size: number;
  /** Decodes one object from its bytes. */
  decode(b: Buffer): { value: number; flags: number; time?: number };
}

const flagged = (
  kind: Kind,
  valueBytes: number,
  read: (b: Buffer, o: number) => number,
  timed = false,
): Layout => ({
  kind,
  size: 1 + valueBytes + (timed ? 6 : 0),
  decode: (b) => ({
    flags: b[0] as number,
    value: read(b, 1),
    ...(timed ? { time: time48(b.subarray(1 + valueBytes)) } : {}),
  }),
});
const noFlag = (
  kind: Kind,
  valueBytes: number,
  read: (b: Buffer, o: number) => number,
): Layout => ({
  kind,
  size: valueBytes,
  decode: (b) => ({ flags: 0x01, value: read(b, 0) }),
});
const bit = (kind: Kind, timed: boolean): Layout => ({
  kind,
  size: 1 + (timed ? 6 : 0),
  decode: (b) => ({
    flags: (b[0] as number) & 0x7f,
    value: (b[0] as number) & 0x80 ? 1 : 0,
    ...(timed ? { time: time48(b.subarray(1)) } : {}),
  }),
});
const dbit = (timed: boolean): Layout => ({
  kind: 'dbi',
  size: 1 + (timed ? 6 : 0),
  decode: (b) => ({
    flags: (b[0] as number) & 0x3f,
    value: (b[0] as number) >> 6,
    ...(timed ? { time: time48(b.subarray(1)) } : {}),
  }),
});

const i32 = (b: Buffer, o: number) => b.readInt32LE(o);
const i16 = (b: Buffer, o: number) => b.readInt16LE(o);
const u32 = (b: Buffer, o: number) => b.readUInt32LE(o);
const u16 = (b: Buffer, o: number) => b.readUInt16LE(o);
const f32 = (b: Buffer, o: number) => b.readFloatLE(o);
const f64 = (b: Buffer, o: number) => b.readDoubleLE(o);

/** Object layouts by group and variation (static data and events share their point kind). */
const LAYOUTS: Record<string, Layout> = {
  '1:2': bit('bi', false),
  '2:1': bit('bi', false),
  '2:2': bit('bi', true),
  '2:3': {
    kind: 'bi',
    size: 3,
    decode: (b) => ({ flags: (b[0] as number) & 0x7f, value: (b[0] as number) & 0x80 ? 1 : 0 }),
  },
  '3:2': dbit(false),
  '4:1': dbit(false),
  '4:2': dbit(true),
  '4:3': {
    kind: 'dbi',
    size: 3,
    decode: (b) => ({ flags: (b[0] as number) & 0x3f, value: (b[0] as number) >> 6 }),
  },
  '10:2': bit('bo', false),
  '11:1': bit('bo', false),
  '11:2': bit('bo', true),
  '20:1': flagged('ct', 4, u32),
  '20:2': flagged('ct', 2, u16),
  '20:5': noFlag('ct', 4, u32),
  '20:6': noFlag('ct', 2, u16),
  '21:1': flagged('fct', 4, u32),
  '21:2': flagged('fct', 2, u16),
  '21:5': flagged('fct', 4, u32, true),
  '21:6': flagged('fct', 2, u16, true),
  '21:9': noFlag('fct', 4, u32),
  '21:10': noFlag('fct', 2, u16),
  '22:1': flagged('ct', 4, u32),
  '22:2': flagged('ct', 2, u16),
  '22:5': flagged('ct', 4, u32, true),
  '22:6': flagged('ct', 2, u16, true),
  '23:1': flagged('fct', 4, u32),
  '23:2': flagged('fct', 2, u16),
  '23:5': flagged('fct', 4, u32, true),
  '23:6': flagged('fct', 2, u16, true),
  '30:1': flagged('ai', 4, i32),
  '30:2': flagged('ai', 2, i16),
  '30:3': noFlag('ai', 4, i32),
  '30:4': noFlag('ai', 2, i16),
  '30:5': flagged('ai', 4, f32),
  '30:6': flagged('ai', 8, f64),
  '32:1': flagged('ai', 4, i32),
  '32:2': flagged('ai', 2, i16),
  '32:3': flagged('ai', 4, i32, true),
  '32:4': flagged('ai', 2, i16, true),
  '32:5': flagged('ai', 4, f32),
  '32:6': flagged('ai', 8, f64),
  '32:7': flagged('ai', 4, f32, true),
  '32:8': flagged('ai', 8, f64, true),
  '40:1': flagged('ao', 4, i32),
  '40:2': flagged('ao', 2, i16),
  '40:3': flagged('ao', 4, f32),
  '40:4': flagged('ao', 8, f64),
  '42:1': flagged('ao', 4, i32),
  '42:2': flagged('ao', 2, i16),
  '42:3': flagged('ao', 4, i32, true),
  '42:4': flagged('ao', 2, i16, true),
  '42:5': flagged('ao', 4, f32),
  '42:6': flagged('ao', 8, f64),
  '42:7': flagged('ao', 4, f32, true),
  '42:8': flagged('ao', 8, f64, true),
};

/** Parses the objects of a response or unsolicited response fragment (after the 2-byte IIN). */
export function parseObjects(body: Buffer): { points: Point[]; commands: CommandEcho[] } {
  const c = new Cursor(body);
  const points: Point[] = [];
  const commands: CommandEcho[] = [];
  while (c.left > 0) {
    const group = c.u8();
    const variation = c.u8();
    const qual = c.u8();
    const prefix = qual >> 4;
    const range = qual & 0x0f;
    let start = 0;
    let count: number;
    switch (range) {
      case 0x00: {
        start = c.u8();
        count = c.u8() - start + 1;
        break;
      }
      case 0x01: {
        const s = c.take(4);
        start = s.readUInt16LE(0);
        count = s.readUInt16LE(2) - start + 1;
        break;
      }
      case 0x06:
        count = -1;
        break;
      case 0x07:
        count = c.u8();
        break;
      case 0x08:
        count = c.take(2).readUInt16LE(0);
        break;
      default:
        throw new Error(`unsupported DNP3 qualifier 0x${qual.toString(16)}`);
    }
    if (count < 0) throw new Error('"all objects" qualifier in a response');
    if (prefix > 2) throw new Error(`unsupported DNP3 prefix code ${prefix}`);
    const key = `${group}:${variation}`;

    // packed bits (static binary, double-bit, binary output status)
    if (group === 1 && variation === 1) {
      const bytes = c.take(Math.ceil(count / 8));
      for (let i = 0; i < count; i++)
        points.push({
          kind: 'bi',
          index: start + i,
          value: ((bytes[i >> 3] as number) >> (i & 7)) & 1,
          flags: 0x01,
        });
      continue;
    }
    if (group === 10 && variation === 1) {
      const bytes = c.take(Math.ceil(count / 8));
      for (let i = 0; i < count; i++)
        points.push({
          kind: 'bo',
          index: start + i,
          value: ((bytes[i >> 3] as number) >> (i & 7)) & 1,
          flags: 0x01,
        });
      continue;
    }
    if (group === 3 && variation === 1) {
      const bytes = c.take(Math.ceil((count * 2) / 8));
      for (let i = 0; i < count; i++)
        points.push({
          kind: 'dbi',
          index: start + i,
          value: ((bytes[(i * 2) >> 3] as number) >> ((i * 2) & 7)) & 3,
          flags: 0x01,
        });
      continue;
    }
    // internal indications (g80), time (g50/51/52): nothing for us
    if (group === 80 || group === 50 || group === 51 || group === 52) {
      const size = group === 80 ? Math.ceil(count / 8) : group === 52 ? 2 * count : 6 * count;
      c.take(size);
      continue;
    }
    // command echoes: CROB and analog output blocks
    if (group === 12 && variation === 1) {
      for (let i = 0; i < count; i++) {
        const index = prefix === 1 ? c.u8() : prefix === 2 ? c.take(2).readUInt16LE(0) : start + i;
        const b = c.take(11);
        commands.push({ index, status: (b[10] as number) & 0x7f });
      }
      continue;
    }
    if (group === 41) {
      const sizes: Record<number, number> = { 1: 4, 2: 2, 3: 4, 4: 8 };
      const n = sizes[variation];
      if (n === undefined) throw new Error(`unsupported g41v${variation}`);
      for (let i = 0; i < count; i++) {
        const index = prefix === 1 ? c.u8() : prefix === 2 ? c.take(2).readUInt16LE(0) : start + i;
        const b = c.take(n + 1);
        commands.push({ index, status: (b[n] as number) & 0x7f });
      }
      continue;
    }
    // octet strings: skip
    if (group === 110 || group === 111) {
      for (let i = 0; i < count; i++) {
        if (prefix === 1) c.u8();
        else if (prefix === 2) c.take(2);
        c.take(variation);
      }
      continue;
    }
    const layout = LAYOUTS[key];
    if (!layout) throw new Error(`unsupported DNP3 object g${group}v${variation}`);
    for (let i = 0; i < count; i++) {
      const index = prefix === 1 ? c.u8() : prefix === 2 ? c.take(2).readUInt16LE(0) : start + i;
      const d = layout.decode(c.take(layout.size));
      points.push({
        kind: layout.kind,
        index,
        value: d.value,
        flags: d.flags,
        ...(d.time !== undefined ? { time: d.time } : {}),
      });
    }
  }
  return { points, commands };
}

export interface Fragment {
  /** First/final fragment bits, confirm request, unsolicited, sequence. */
  fir: boolean;
  fin: boolean;
  con: boolean;
  uns: boolean;
  seq: number;
  fn: number;
  /** Responses only. */
  parsed?: ParsedResponse;
}

/** Parses a response (0x81) or unsolicited (0x82) fragment; other function codes are returned bare. */
export function parseFragment(f: Buffer): Fragment {
  if (f.length < 2) throw new Error('short DNP3 fragment');
  const ctl = f[0] as number;
  const out: Fragment = {
    fir: !!(ctl & 0x80),
    fin: !!(ctl & 0x40),
    con: !!(ctl & 0x20),
    uns: !!(ctl & 0x10),
    seq: ctl & 0x0f,
    fn: f[1] as number,
  };
  if (out.fn === FC.RESPONSE || out.fn === FC.UNSOLICITED) {
    if (f.length < 4) throw new Error('short DNP3 response');
    out.parsed = { iin: parseIin(f[2] as number, f[3] as number), ...parseObjects(f.subarray(4)) };
  }
  return out;
}

// ---------------------------------------------------------------- commands

/** CROB (g12v1) with the given control code; qualifier 0x17 (1-byte index) or 0x28 (2-byte index above 255). */
export function crob(index: number, controlCode: number, count = 1, onMs = 0, offMs = 0): Buffer {
  const wide = index > 255;
  const head = wide
    ? Buffer.from([12, 1, 0x28, 1, 0, index & 0xff, index >> 8])
    : Buffer.from([12, 1, 0x17, 1, index]);
  const body = Buffer.alloc(11);
  body[0] = controlCode;
  body[1] = count;
  body.writeUInt32LE(onMs, 2);
  body.writeUInt32LE(offMs, 6);
  return Buffer.concat([head, body]);
}

export type AnalogVariation = 1 | 2 | 3 | 4;

/** Analog output block (g41), qualifier 0x28 (2-byte count, 2-byte index). */
export function analogOutput(index: number, variation: AnalogVariation, value: number): Buffer {
  const size = { 1: 4, 2: 2, 3: 4, 4: 8 }[variation];
  const b = Buffer.alloc(3 + 2 + 2 + size + 1);
  b[0] = 41;
  b[1] = variation;
  b[2] = 0x28;
  b.writeUInt16LE(1, 3);
  b.writeUInt16LE(index, 5);
  if (variation === 1) b.writeInt32LE(value, 7);
  else if (variation === 2) b.writeInt16LE(value, 7);
  else if (variation === 3) b.writeFloatLE(value, 7);
  else b.writeDoubleLE(value, 7);
  return b;
}

const STATUS: Record<number, string> = {
  1: 'timeout',
  2: 'no select',
  3: 'format error',
  4: 'not supported',
  5: 'already active',
  6: 'hardware error',
  7: 'local mode',
  8: 'too many operations',
  9: 'not authorized',
  10: 'automation inhibit',
  11: 'processing limited',
  12: 'out of range',
  13: 'downstream local',
  14: 'already complete',
  15: 'blocked',
  16: 'cancelled',
  17: 'blocked by other master',
  18: 'downstream failure',
};

export const commandStatusText = (s: number): string => STATUS[s] ?? `status ${s}`;
