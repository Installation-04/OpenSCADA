/**
 * IEC 60870-5-104 framing (APCI) and the application data units (ASDU) the driver understands.
 * Sizes: cause of transmission 2 bytes, common address 2 bytes, information object address 3 bytes
 * (the only combination IEC 104 allows).
 */

export const START_BYTE = 0x68;
export const MAX_APDU_LENGTH = 253;
export const SEQ_MODULO = 32768;

export type UFunction =
  'STARTDT_ACT' | 'STARTDT_CON' | 'STOPDT_ACT' | 'STOPDT_CON' | 'TESTFR_ACT' | 'TESTFR_CON';

const U_CODES: Record<UFunction, number> = {
  STARTDT_ACT: 0x07,
  STARTDT_CON: 0x0b,
  STOPDT_ACT: 0x13,
  STOPDT_CON: 0x23,
  TESTFR_ACT: 0x43,
  TESTFR_CON: 0x83,
};

export type Apdu =
  | { kind: 'I'; ns: number; nr: number; asdu: Uint8Array }
  | { kind: 'S'; nr: number }
  | { kind: 'U'; fn: UFunction };

export function encodeU(fn: UFunction): Uint8Array {
  return Uint8Array.of(START_BYTE, 4, U_CODES[fn], 0, 0, 0);
}

export function encodeS(nr: number): Uint8Array {
  return Uint8Array.of(START_BYTE, 4, 0x01, 0, (nr << 1) & 0xff, (nr >> 7) & 0xff);
}

export function encodeI(ns: number, nr: number, asdu: Uint8Array): Uint8Array {
  if (asdu.length > MAX_APDU_LENGTH - 4) throw new Error('ASDU too long');
  const out = new Uint8Array(6 + asdu.length);
  out.set([START_BYTE, 4 + asdu.length, (ns << 1) & 0xff, (ns >> 7) & 0xff]);
  out.set([(nr << 1) & 0xff, (nr >> 7) & 0xff], 4);
  out.set(asdu, 6);
  return out;
}

/** Splits a TCP byte stream into APDUs. Throws on anything that is not valid framing. */
export class ApduParser {
  private buf = new Uint8Array(0);

  push(chunk: Uint8Array): Apdu[] {
    const joined = new Uint8Array(this.buf.length + chunk.length);
    joined.set(this.buf);
    joined.set(chunk, this.buf.length);
    this.buf = joined;
    const out: Apdu[] = [];
    for (;;) {
      if (this.buf.length < 2) break;
      if (this.buf[0] !== START_BYTE) throw new Error('invalid start byte in APDU');
      const len = this.buf[1] as number;
      if (len < 4 || len > MAX_APDU_LENGTH) throw new Error(`invalid APDU length ${len}`);
      if (this.buf.length < 2 + len) break;
      const f = this.buf.subarray(2, 2 + len);
      this.buf = this.buf.subarray(2 + len);
      out.push(decodeControl(f));
    }
    return out;
  }
}

function decodeControl(f: Uint8Array): Apdu {
  const c1 = f[0] as number;
  const c2 = f[1] as number;
  const c3 = f[2] as number;
  const c4 = f[3] as number;
  if ((c1 & 1) === 0) {
    return {
      kind: 'I',
      ns: (c1 >> 1) | (c2 << 7),
      nr: (c3 >> 1) | (c4 << 7),
      asdu: new Uint8Array(f.subarray(4)),
    };
  }
  if ((c1 & 3) === 1) {
    if (f.length !== 4) throw new Error('S-frame with data');
    return { kind: 'S', nr: (c3 >> 1) | (c4 << 7) };
  }
  if (f.length !== 4) throw new Error('U-frame with data');
  for (const [fn, code] of Object.entries(U_CODES)) {
    if (code === c1) return { kind: 'U', fn: fn as UFunction };
  }
  throw new Error(`unknown U-frame 0x${c1.toString(16)}`);
}

// ---------------------------------------------------------------------------------------------
// ASDU

export const COT = {
  periodic: 1,
  background: 2,
  spontaneous: 3,
  initialized: 4,
  request: 5,
  activation: 6,
  activationCon: 7,
  deactivation: 8,
  deactivationCon: 9,
  activationTerm: 10,
  interrogated: 20,
  unknownType: 44,
  unknownCause: 45,
  unknownCa: 46,
  unknownIoa: 47,
} as const;

export const TYPE = {
  C_SC_NA_1: 45,
  C_DC_NA_1: 46,
  C_SE_NA_1: 48,
  C_SE_NB_1: 49,
  C_SE_NC_1: 50,
  C_IC_NA_1: 100,
  C_CI_NA_1: 101,
} as const;

export interface AsduHeader {
  type: number;
  sequence: boolean;
  count: number;
  cause: number;
  negative: boolean;
  test: boolean;
  originator: number;
  ca: number;
}

export type ValueKind =
  'single' | 'double' | 'step' | 'bits' | 'normalized' | 'scaled' | 'float' | 'counter';

/** Quality flags of a received value (SIQ/DIQ/QDS/BCR). */
export interface QualityFlags {
  invalid: boolean;
  notTopical: boolean;
  substituted: boolean;
  blocked: boolean;
  overflow: boolean;
}

export interface MonitoredObject {
  ioa: number;
  kind: ValueKind;
  value: number;
  quality: QualityFlags;
  /** Source time in ms since epoch when the object carries a valid CP56Time2a. */
  timestamp?: number;
}

export interface ParsedAsdu {
  header: AsduHeader;
  /** Monitoring objects (empty for control and system information). */
  objects: MonitoredObject[];
  /** First information object address of any ASDU (used to match command responses). */
  firstIoa: number;
}

interface TypeDef {
  kind: ValueKind;
  /** Bytes of the information element, without time tag. */
  size: number;
  /** 0 none, 3 CP24Time2a, 7 CP56Time2a. */
  time: 0 | 3 | 7;
  decode(b: Uint8Array, o: number): { value: number; q: number };
}

const noQ = 0;
const i16 = (b: Uint8Array, o: number) =>
  (((b[o] as number) | ((b[o + 1] as number) << 8)) << 16) >> 16;
const i32 = (b: Uint8Array, o: number) =>
  (b[o] as number) |
  ((b[o + 1] as number) << 8) |
  ((b[o + 2] as number) << 16) |
  ((b[o + 3] as number) << 24) |
  0;

const base: Record<number, Omit<TypeDef, 'time'>> = {
  1: {
    kind: 'single',
    size: 1,
    // SIQ: bit 0 is the value, bits 4-7 are quality flags
    decode: (b, o) => ({ value: (b[o] as number) & 1, q: (b[o] as number) & 0xf0 }),
  },
  3: {
    kind: 'double',
    size: 1,
    // DIQ: bits 0-1 are the value, bits 4-7 are quality flags
    decode: (b, o) => ({ value: (b[o] as number) & 3, q: (b[o] as number) & 0xf0 }),
  },
  5: {
    kind: 'step',
    size: 2,
    decode: (b, o) => {
      const v = (b[o] as number) & 0x7f;
      return { value: v > 63 ? v - 128 : v, q: b[o + 1] as number };
    },
  },
  7: {
    kind: 'bits',
    size: 5,
    decode: (b, o) => ({ value: i32(b, o) >>> 0, q: b[o + 4] as number }),
  },
  9: {
    kind: 'normalized',
    size: 3,
    decode: (b, o) => ({ value: i16(b, o) / 32768, q: b[o + 2] as number }),
  },
  11: { kind: 'scaled', size: 3, decode: (b, o) => ({ value: i16(b, o), q: b[o + 2] as number }) },
  13: {
    kind: 'float',
    size: 5,
    decode: (b, o) => ({
      value: new DataView(b.buffer, b.byteOffset + o, 4).getFloat32(0, true),
      q: b[o + 4] as number,
    }),
  },
  15: {
    kind: 'counter',
    size: 5,
    decode: (b, o) => {
      const f = b[o + 4] as number;
      // BCR flags: bit 7 invalid, bit 6 counter adjusted (treated as substituted)
      return { value: i32(b, o), q: (f & 0x80) | (f & 0x40 ? 0x20 : 0) };
    },
  },
};

/** type id → definition. Plain types have no time tag, the `_TA` variants carry CP24Time2a, the `_TB` ones CP56Time2a. */
const TYPES = new Map<number, TypeDef>();
const CP56_TYPE: Record<number, number> = {
  1: 30,
  3: 31,
  5: 32,
  7: 33,
  9: 34,
  11: 35,
  13: 36,
  15: 37,
};
for (const [id, def] of Object.entries(base)) {
  const n = Number(id);
  TYPES.set(n, { ...def, time: 0 });
  TYPES.set(n + 1, { ...def, time: 3 }); // 2, 4, 6, 8, 10, 12, 14, 16
  TYPES.set(CP56_TYPE[n] as number, { ...def, time: 7 });
}
// M_ME_ND_1 (21): normalized value without quality
TYPES.set(21, {
  kind: 'normalized',
  size: 2,
  time: 0,
  decode: (b, o) => ({ value: i16(b, o) / 32768, q: noQ }),
});

export function isMonitoringType(type: number): boolean {
  return TYPES.has(type);
}

function qualityFlags(q: number): QualityFlags {
  return {
    invalid: (q & 0x80) !== 0,
    notTopical: (q & 0x40) !== 0,
    substituted: (q & 0x20) !== 0,
    blocked: (q & 0x10) !== 0,
    overflow: (q & 0x01) !== 0,
  };
}

/** CP56Time2a → ms since epoch, or undefined when the time is flagged invalid. */
export function decodeCp56(b: Uint8Array, o: number, local = false): number | undefined {
  const ms = (b[o] as number) | ((b[o + 1] as number) << 8);
  const minByte = b[o + 2] as number;
  if (minByte & 0x80) return undefined; // IV
  const min = minByte & 0x3f;
  const hour = (b[o + 3] as number) & 0x1f;
  const day = (b[o + 4] as number) & 0x1f;
  const month = (b[o + 5] as number) & 0x0f;
  const year = 2000 + ((b[o + 6] as number) & 0x7f);
  if (ms > 59999 || min > 59 || hour > 23 || day < 1 || month < 1 || month > 12) return undefined;
  const sec = Math.floor(ms / 1000);
  return local
    ? new Date(year, month - 1, day, hour, min, sec, ms % 1000).getTime()
    : Date.UTC(year, month - 1, day, hour, min, sec, ms % 1000);
}

export function parseAsdu(a: Uint8Array, localTime = false): ParsedAsdu {
  if (a.length < 6) throw new Error('ASDU too short');
  const header: AsduHeader = {
    type: a[0] as number,
    sequence: ((a[1] as number) & 0x80) !== 0,
    count: (a[1] as number) & 0x7f,
    cause: (a[2] as number) & 0x3f,
    negative: ((a[2] as number) & 0x40) !== 0,
    test: ((a[2] as number) & 0x80) !== 0,
    originator: a[3] as number,
    ca: (a[4] as number) | ((a[5] as number) << 8),
  };
  const firstIoa =
    a.length >= 9 ? (a[6] as number) | ((a[7] as number) << 8) | ((a[8] as number) << 16) : 0;
  const def = TYPES.get(header.type);
  const objects: MonitoredObject[] = [];
  if (!def) return { header, objects, firstIoa };

  const elem = def.size + def.time;
  let o = 6;
  let ioa = 0;
  for (let i = 0; i < header.count; i++) {
    if (!header.sequence || i === 0) {
      if (o + 3 > a.length) throw new Error('truncated information object address');
      ioa = (a[o] as number) | ((a[o + 1] as number) << 8) | ((a[o + 2] as number) << 16);
      o += 3;
    } else ioa++;
    if (o + elem > a.length) throw new Error('truncated information element');
    const { value, q } = def.decode(a, o);
    const obj: MonitoredObject = { ioa, kind: def.kind, value, quality: qualityFlags(q) };
    if (def.time === 7) {
      const ts = decodeCp56(a, o + def.size, localTime);
      if (ts !== undefined) obj.timestamp = ts;
    }
    objects.push(obj);
    o += elem;
  }
  return { header, objects, firstIoa };
}

/** Builds an ASDU carrying one information object (commands, interrogation). */
export function buildAsdu(
  type: number,
  cause: number,
  originator: number,
  ca: number,
  ioa: number,
  element: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(9 + element.length);
  out.set([
    type,
    1,
    cause & 0x3f,
    originator,
    ca & 0xff,
    (ca >> 8) & 0xff,
    ioa & 0xff,
    (ioa >> 8) & 0xff,
    (ioa >> 16) & 0xff,
  ]);
  out.set(element, 9);
  return out;
}

/** Information element of a command or set-point (`select` = select, otherwise execute). */
export function commandElement(type: number, value: number | boolean, select: boolean): Uint8Array {
  const s = select ? 0x80 : 0;
  switch (type) {
    case TYPE.C_SC_NA_1:
      return Uint8Array.of((value ? 1 : 0) | s);
    case TYPE.C_DC_NA_1:
      return Uint8Array.of((value ? 2 : 1) | s);
    case TYPE.C_SE_NA_1:
    case TYPE.C_SE_NB_1: {
      const raw =
        type === TYPE.C_SE_NA_1 ? Math.round(Number(value) * 32768) : Math.round(Number(value));
      if (raw < -32768 || raw > 32767)
        throw new Error(`value ${String(value)} out of range for the set-point type`);
      return Uint8Array.of(raw & 0xff, (raw >> 8) & 0xff, s);
    }
    case TYPE.C_SE_NC_1: {
      const b = new Uint8Array(5);
      new DataView(b.buffer).setFloat32(0, Number(value), true);
      b[4] = s;
      return b;
    }
    default:
      throw new Error(`unsupported command type ${type}`);
  }
}
