/**
 * Mitsubishi MC protocol / SLMP, 3E binary frame, batch read/write commands (0401 / 1401).
 * Works with MELSEC Q/L (series `q`) and iQ-R/iQ-F-style 4-byte addressing (series `iqr`).
 */

export type Series = 'q' | 'iqr';

export interface DeviceInfo {
  code: number;
  /** Bit device (X, M…) → true; word device (D, W…) → false. */
  bit: boolean;
  /** Device numbers are written in hexadecimal. */
  hex: boolean;
}

/** Binary device codes (MELSEC Communication Protocol reference manual). */
export const DEVICES: Record<string, DeviceInfo> = {
  SM: { code: 0x91, bit: true, hex: false },
  SD: { code: 0xa9, bit: false, hex: false },
  X: { code: 0x9c, bit: true, hex: true },
  Y: { code: 0x9d, bit: true, hex: true },
  M: { code: 0x90, bit: true, hex: false },
  L: { code: 0x92, bit: true, hex: false },
  F: { code: 0x93, bit: true, hex: false },
  V: { code: 0x94, bit: true, hex: false },
  B: { code: 0xa0, bit: true, hex: true },
  D: { code: 0xa8, bit: false, hex: false },
  W: { code: 0xb4, bit: false, hex: true },
  TS: { code: 0xc1, bit: true, hex: false },
  TC: { code: 0xc0, bit: true, hex: false },
  TN: { code: 0xc2, bit: false, hex: false },
  SS: { code: 0xc7, bit: true, hex: false },
  SC: { code: 0xc6, bit: true, hex: false },
  SN: { code: 0xc8, bit: false, hex: false },
  CS: { code: 0xc4, bit: true, hex: false },
  CC: { code: 0xc3, bit: true, hex: false },
  CN: { code: 0xc5, bit: false, hex: false },
  SB: { code: 0xa1, bit: true, hex: true },
  SW: { code: 0xb5, bit: false, hex: true },
  DX: { code: 0xa2, bit: true, hex: true },
  DY: { code: 0xa3, bit: true, hex: true },
  R: { code: 0xaf, bit: false, hex: false },
  ZR: { code: 0xb0, bit: false, hex: true },
};

export interface McAddress {
  device: string;
  info: DeviceInfo;
  /** Device number. */
  number: number;
  /** Bit of a word device (0..15), for `D100.3`. */
  bit?: number;
  /** String length in characters for `D200:s20`. */
  strLen?: number;
}

/**
 * `D100`, `M10`, `X1F` (hex devices X Y B W SB SW DX DY ZR), `D100.3` (bit 0..F of a word, read-only),
 * `D200:s20` (20-character string in 10 words).
 */
export function parseAddress(address: string): McAddress {
  const m = /^([A-Za-z]{1,2})([0-9A-Fa-f]+)(?:\.([0-9A-Fa-f]))?(?::s(\d{1,3}))?$/.exec(
    address.trim(),
  );
  if (!m)
    throw new Error(`invalid MC address "${address}" (examples: D100, M10, X1F, D100.3, D200:s20)`);
  const device = (m[1] as string).toUpperCase();
  const info = DEVICES[device];
  if (!info) throw new Error(`unknown device "${device}" in "${address}"`);
  const digits = m[2] as string;
  if (!info.hex && !/^\d+$/.test(digits))
    throw new Error(`device ${device} uses decimal numbers: "${address}"`);
  const number = parseInt(digits, info.hex ? 16 : 10);
  if (!Number.isSafeInteger(number) || number > 0xffffff)
    throw new Error(`device number out of range in "${address}"`);
  if (m[3] !== undefined && info.bit)
    throw new Error(`"${address}": a bit device has no bit index`);
  const bit = m[3] !== undefined ? parseInt(m[3], 16) : undefined;
  const strLen = m[4] !== undefined ? Number(m[4]) : undefined;
  if (strLen !== undefined && (info.bit || strLen < 1))
    throw new Error(`"${address}": strings need a word device`);
  return {
    device,
    info,
    number,
    ...(bit !== undefined ? { bit } : {}),
    ...(strLen !== undefined ? { strLen } : {}),
  };
}

export interface Route {
  network: number;
  pc: number;
  moduleIo: number;
  moduleStation: number;
  /** Monitoring timer in units of 250 ms (0 = wait forever). */
  timer: number;
}

export const DEFAULT_ROUTE: Route = {
  network: 0,
  pc: 0xff,
  moduleIo: 0x03ff,
  moduleStation: 0,
  timer: 4,
};

export const CMD_READ = 0x0401;
export const CMD_WRITE = 0x1401;

/** Biggest sizes per request (Q/L manual): 960 words or 7168 bits for reads; writes the same here. */
export const MAX_WORDS = 960;
export const MAX_BITS = 3584;

function deviceField(series: Series, d: { code: number }, number: number): Buffer {
  if (series === 'iqr') {
    const b = Buffer.alloc(6);
    b.writeUInt32LE(number, 0);
    b.writeUInt16LE(d.code, 4);
    return b;
  }
  const b = Buffer.alloc(4);
  b.writeUIntLE(number, 0, 3);
  b[3] = d.code;
  return b;
}

function frame(route: Route, body: Buffer): Buffer {
  const h = Buffer.alloc(15);
  h.writeUInt16BE(0x5000, 0);
  h[2] = route.network;
  h[3] = route.pc;
  h.writeUInt16LE(route.moduleIo, 4);
  h[6] = route.moduleStation;
  h.writeUInt16LE(2 + body.length, 7); // monitoring timer + command data
  h.writeUInt16LE(route.timer, 9);
  // bytes 11..14 are command + subcommand, placed by the callers through `body`
  return Buffer.concat([h.subarray(0, 11), body]);
}

function command(cmd: number, bit: boolean, series: Series): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt16LE(cmd, 0);
  b.writeUInt16LE((series === 'iqr' ? 2 : 0) | (bit ? 1 : 0), 2);
  return b;
}

export function readRequest(
  route: Route,
  series: Series,
  device: string,
  number: number,
  points: number,
): Buffer {
  const info = DEVICES[device] as DeviceInfo;
  const n = Buffer.alloc(2);
  n.writeUInt16LE(points, 0);
  return frame(
    route,
    Buffer.concat([command(CMD_READ, info.bit, series), deviceField(series, info, number), n]),
  );
}

/** `data`: for bit devices, one byte per point (0/1); for word devices, the raw little-endian words. */
export function writeRequest(
  route: Route,
  series: Series,
  device: string,
  number: number,
  points: number,
  data: Buffer,
): Buffer {
  const info = DEVICES[device] as DeviceInfo;
  const n = Buffer.alloc(2);
  n.writeUInt16LE(points, 0);
  return frame(
    route,
    Buffer.concat([
      command(CMD_WRITE, info.bit, series),
      deviceField(series, info, number),
      n,
      info.bit ? packBits(data) : data,
    ]),
  );
}

/** Bit units: two points per byte, the first point in the high nibble. */
export function packBits(bits: Buffer): Buffer {
  const out = Buffer.alloc(Math.ceil(bits.length / 2));
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) out[i >> 1] = (out[i >> 1] as number) | (i % 2 === 0 ? 0x10 : 0x01);
  }
  return out;
}

export function unpackBits(buf: Buffer, points: number): Buffer {
  const out = Buffer.alloc(points);
  for (let i = 0; i < points; i++) {
    const v = buf[i >> 1] as number;
    out[i] = (i % 2 === 0 ? v & 0x10 : v & 0x01) ? 1 : 0;
  }
  return out;
}

export interface McReply {
  endCode: number;
  data: Buffer;
}

/** Splits a complete response frame (subheader D000). */
export function parseReply(frameBuf: Buffer): McReply {
  if (frameBuf.length < 11 || frameBuf.readUInt16BE(0) !== 0xd000)
    throw new Error('not an MC 3E binary response');
  const len = frameBuf.readUInt16LE(7);
  if (frameBuf.length !== 9 + len) throw new Error('MC response length mismatch');
  return { endCode: frameBuf.readUInt16LE(9), data: frameBuf.subarray(11) };
}

/** Number of bytes of a complete frame given its first 9 bytes, or undefined if not enough yet. */
export function frameLength(buf: Buffer): number | undefined {
  return buf.length < 9 ? undefined : 9 + buf.readUInt16LE(7);
}

const END_CODES: Record<number, string> = {
  0xc050: 'ASCII frame code not convertible',
  0xc051: 'too many points in one request',
  0xc052: 'too many points in one request',
  0xc053: 'too many points in one request',
  0xc054: 'too many points in one request',
  0xc056: 'address out of range',
  0xc058: 'request length mismatch',
  0xc059: 'command or subcommand not supported',
  0xc05b: 'the CPU cannot access this device',
  0xc05c: 'invalid request content',
  0xc05f: 'request cannot be executed on this CPU',
  0xc060: 'invalid request content (device specification)',
  0xc061: 'request data length mismatch',
  0xc06f: 'frame type not supported',
  0xc070: 'device memory extension not available',
  0xc0b5: 'data cannot be handled by the CPU',
  0xc200: 'remote password error',
  0xc201: 'port locked by the remote password',
  0xc204: 'remote password mismatch',
  0xc810: 'remote password mismatch',
  0xcf00: 'error in the local station',
  0xcf10: 'error in the local station',
  0xcf20: 'error in the local station',
};

export class McError extends Error {
  constructor(readonly endCode: number) {
    super(
      `MC end code 0x${endCode.toString(16).toUpperCase()}: ${END_CODES[endCode] ?? 'device error'}`,
    );
  }
}

/** Address-type problems (as opposed to link problems): the item is wrong, not the connection. */
export function isAddressError(endCode: number): boolean {
  return [0xc056, 0xc05b, 0xc05c, 0xc060, 0xc070].includes(endCode);
}
