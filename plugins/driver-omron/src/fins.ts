/** Omron FINS: memory area read/write (0101 / 0102) over FINS/UDP and FINS/TCP. */

export interface AreaInfo {
  /** Word-access area code. */
  word: number;
  /** Bit-access area code (same area). */
  bit: number;
  /** Offset added to the word number (counters in the timer/counter area). */
  offset?: number;
  /** Largest word number + 1 allowed by the syntax. */
  max: number;
}

/** Area codes of the CS/CJ/CP series (FINS Commands Reference Manual, memory area designation). */
export const AREAS: Record<string, AreaInfo> = {
  CIO: { word: 0xb0, bit: 0x30, max: 6144 },
  W: { word: 0xb1, bit: 0x31, max: 512 },
  H: { word: 0xb2, bit: 0x32, max: 1536 },
  A: { word: 0xb3, bit: 0x33, max: 960 },
  D: { word: 0x82, bit: 0x02, max: 32768 },
  T: { word: 0x89, bit: 0x09, max: 4096 },
  C: { word: 0x89, bit: 0x09, offset: 0x8000, max: 4096 },
};

export interface FinsAddress {
  area: string;
  info: AreaInfo;
  /** Area code for word access (EM banks: 0xA0 + bank). */
  wordCode: number;
  bitCode: number;
  word: number;
  /** Bit 0..15 for `CIO10.05`, `D100.3`. */
  bit?: number;
  strLen?: number;
}

/**
 * `D100`, `CIO10`, `W5`, `H1`, `A100`, `T3`, `C3`, `E0_100` (extended memory bank 0..F hex),
 * bit of a word `CIO10.05`, `D100.3`, string `D200:s20`.
 */
export function parseAddress(address: string): FinsAddress {
  const m = /^(CIO|[WHADTC]|E[0-9A-F])_?(\d{1,5})(?:\.(\d{1,2}))?(?::s(\d{1,3}))?$/i.exec(
    address.trim(),
  );
  if (!m)
    throw new Error(
      `invalid FINS address "${address}" (examples: D100, CIO10.05, W5, E0_100, D200:s20)`,
    );
  const area = (m[1] as string).toUpperCase();
  let info: AreaInfo;
  let wordCode: number;
  let bitCode: number;
  if (/^E[0-9A-F]$/.test(area)) {
    const bank = parseInt(area.slice(1), 16);
    info = { word: 0xa0 + bank, bit: 0x20 + bank, max: 32768 };
    wordCode = info.word;
    bitCode = info.bit;
  } else {
    info = AREAS[area] as AreaInfo;
    wordCode = info.word;
    bitCode = info.bit;
  }
  const word = Number(m[2]);
  if (word >= info.max) throw new Error(`word number out of range in "${address}"`);
  const bit = m[3] !== undefined ? Number(m[3]) : undefined;
  if (bit !== undefined && bit > 15) throw new Error(`bit number 0..15 expected in "${address}"`);
  const strLen = m[4] !== undefined ? Number(m[4]) : undefined;
  if (strLen !== undefined && (strLen < 1 || bit !== undefined))
    throw new Error(`"${address}": invalid string length`);
  return {
    area,
    info,
    wordCode,
    bitCode,
    word: word + (info.offset ?? 0),
    ...(bit !== undefined ? { bit } : {}),
    ...(strLen !== undefined ? { strLen } : {}),
  };
}

export interface FinsRoute {
  /** Destination network / node / unit and source network / node / unit. */
  dna: number;
  da1: number;
  da2: number;
  sna: number;
  sa1: number;
  sa2: number;
}

export const MAX_WORDS = 960;

/** 10-byte FINS header of a command frame (ICF 0x80: command, response required). */
export function header(r: FinsRoute, sid: number): Buffer {
  return Buffer.from([0x80, 0x00, 0x02, r.dna, r.da1, r.da2, r.sna, r.sa1, r.sa2, sid]);
}

export function readRequest(
  r: FinsRoute,
  sid: number,
  code: number,
  word: number,
  bit: number,
  count: number,
): Buffer {
  const b = Buffer.alloc(12 + 6);
  header(r, sid).copy(b, 0);
  b.writeUInt16BE(0x0101, 10);
  b[12] = code;
  b.writeUInt16BE(word, 13);
  b[15] = bit;
  b.writeUInt16BE(count, 16);
  return b;
}

/** `data` is the raw wire data: big-endian words, or one byte (0/1) per bit for bit-area writes. */
export function writeRequest(
  r: FinsRoute,
  sid: number,
  code: number,
  word: number,
  bit: number,
  count: number,
  data: Buffer,
): Buffer {
  const head = readRequest(r, sid, code, word, bit, count);
  head.writeUInt16BE(0x0102, 10);
  return Buffer.concat([head, data]);
}

export interface FinsReply {
  sid: number;
  command: number;
  /** Main (high byte) and sub (low byte) response code; 0 = normal. */
  endCode: number;
  data: Buffer;
}

/** Parses a response frame (ICF bit 6 set). */
export function parseReply(f: Buffer): FinsReply {
  if (f.length < 14 || ((f[0] as number) & 0x40) === 0) throw new Error('not a FINS response');
  return {
    sid: f[9] as number,
    command: f.readUInt16BE(10),
    endCode: f.readUInt16BE(12),
    data: f.subarray(14),
  };
}

const MAIN: Record<number, string> = {
  0x01: 'local node error',
  0x02: 'destination node error',
  0x03: 'communications controller error',
  0x04: 'not executable',
  0x05: 'routing error',
  0x10: 'command format error',
  0x11: 'parameter error (area or address)',
  0x20: 'read not possible',
  0x21: 'write not possible (PLC in RUN, or protected area)',
  0x22: 'not executable in the current mode',
  0x23: 'no such unit',
  0x24: 'start/stop not possible',
  0x25: 'unit error',
  0x26: 'command error',
  0x30: 'access right error',
  0x40: 'abort',
};

export class FinsError extends Error {
  constructor(readonly endCode: number) {
    const main = (endCode >> 8) & 0x7f;
    super(
      `FINS end code 0x${endCode.toString(16).padStart(4, '0').toUpperCase()}: ${MAIN[main] ?? 'device error'}`,
    );
  }
}

/** Wrong area/address (the tag is at fault, not the link). */
export function isAddressError(endCode: number): boolean {
  return ((endCode >> 8) & 0x7f) === 0x11;
}

/** FINS/TCP envelope: "FINS", length, command, error code, data. */
export function tcpFrame(command: number, data: Buffer): Buffer {
  const b = Buffer.alloc(16 + data.length);
  b.write('FINS', 0, 'latin1');
  b.writeUInt32BE(8 + data.length, 4);
  b.writeUInt32BE(command, 8);
  b.writeUInt32BE(0, 12);
  data.copy(b, 16);
  return b;
}

export const TCP_NODE_REQUEST = 0;
export const TCP_NODE_REPLY = 1;
export const TCP_FRAME = 2;
export const TCP_ERROR = 3;

export function tcpFrameLength(buf: Buffer): number | undefined {
  if (buf.length < 8) return undefined;
  if (buf.toString('latin1', 0, 4) !== 'FINS') throw new Error('not a FINS/TCP stream');
  return 8 + buf.readUInt32BE(4);
}

/** Wire <-> value helpers: FINS words are big-endian; a 32/64-bit value has its low word first by default. */
export type WordOrder = 'low-first' | 'high-first';

export function toWire(valueLE: Buffer, order: WordOrder): Buffer {
  const words = valueLE.length / 2;
  const out = Buffer.alloc(valueLE.length);
  for (let i = 0; i < words; i++) {
    const src = order === 'low-first' ? i : words - 1 - i;
    out.writeUInt16BE(valueLE.readUInt16LE(src * 2), i * 2);
  }
  return out;
}

export function fromWire(wire: Buffer, order: WordOrder): Buffer {
  const words = wire.length / 2;
  const out = Buffer.alloc(wire.length);
  for (let i = 0; i < words; i++) {
    const dst = order === 'low-first' ? i : words - 1 - i;
    out.writeUInt16LE(wire.readUInt16BE(i * 2), dst * 2);
  }
  return out;
}
