/** CIP and EtherNet/IP encapsulation: message builders and parsers (all little-endian). */

export const CMD_REGISTER_SESSION = 0x65;
export const CMD_UNREGISTER_SESSION = 0x66;
export const CMD_SEND_RR_DATA = 0x6f;

/** Elementary CIP data types used by Logix controllers. */
export const TYPES: Record<
  number,
  { name: string; size: number; signed?: boolean; float?: boolean }
> = {
  0xc1: { name: 'BOOL', size: 1 },
  0xc2: { name: 'SINT', size: 1, signed: true },
  0xc3: { name: 'INT', size: 2, signed: true },
  0xc4: { name: 'DINT', size: 4, signed: true },
  0xc5: { name: 'LINT', size: 8, signed: true },
  0xc6: { name: 'USINT', size: 1 },
  0xc7: { name: 'UINT', size: 2 },
  0xc8: { name: 'UDINT', size: 4 },
  0xc9: { name: 'ULINT', size: 8 },
  0xca: { name: 'REAL', size: 4, float: true },
  0xcb: { name: 'LREAL', size: 8, float: true },
};

/** Structure handle of the Logix STRING type (`A0 02 CE 0F`). */
export const STRING_HANDLE = 0x0fce;
export const STRUCT_TYPE = 0x02a0;
/** LEN (DINT) + DATA[82] + 2 bytes of padding. */
export const STRING_BYTES = 88;
export const STRING_MAX = 82;

export class CipError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly extended: number[] = [],
  ) {
    super(message);
    this.name = 'CipError';
  }
}

const STATUS_TEXT: Record<number, string> = {
  0x01: 'connection failure',
  0x02: 'resource unavailable',
  0x04: 'path segment error (the tag name is not valid or does not exist)',
  0x05: 'path destination unknown (the tag does not exist)',
  0x06: 'partial transfer (data does not fit one message)',
  0x08: 'service not supported',
  0x09: 'invalid attribute value',
  0x0a: 'attribute list error',
  0x0c: 'object state conflict',
  0x0e: 'attribute not settable',
  0x10: 'device state conflict (controller in a state that refuses the write)',
  0x11: 'reply data too large',
  0x13: 'not enough data',
  0x14: 'attribute not supported',
  0x15: 'too much data',
  0x1e: 'embedded service error',
  0x26: 'path size invalid',
  0xff: 'general error',
};

export function statusText(status: number, ext: number[] = []): string {
  const base = STATUS_TEXT[status] ?? `CIP status 0x${status.toString(16)}`;
  return ext.length ? `${base} (extended 0x${ext[0]?.toString(16)})` : base;
}

/** 24-byte encapsulation header + data. */
export function encapsulate(command: number, session: number, data: Buffer, context = 0): Buffer {
  const h = Buffer.alloc(24);
  h.writeUInt16LE(command, 0);
  h.writeUInt16LE(data.length, 2);
  h.writeUInt32LE(session, 4);
  h.writeUInt32LE(context, 12);
  return Buffer.concat([h, data]);
}

export function registerSessionData(): Buffer {
  const d = Buffer.alloc(4);
  d.writeUInt16LE(1, 0); // protocol version
  return d;
}

/** SendRRData payload carrying one unconnected CIP message. */
export function sendRRData(cip: Buffer): Buffer {
  const d = Buffer.alloc(16 + cip.length);
  d.writeUInt16LE(0, 4); // timeout (the CIP layer has its own)
  d.writeUInt16LE(2, 6); // item count
  d.writeUInt16LE(0x0000, 8); // null address item
  d.writeUInt16LE(0, 10);
  d.writeUInt16LE(0x00b2, 12); // unconnected data item
  d.writeUInt16LE(cip.length, 14);
  cip.copy(d, 16);
  return d;
}

/** Extracts the CIP message from a SendRRData reply payload. */
export function cipFromRRData(data: Buffer): Buffer {
  if (data.length < 16) throw new Error('short SendRRData reply');
  const items = data.readUInt16LE(6);
  let p = 8;
  for (let i = 0; i < items; i++) {
    const type = data.readUInt16LE(p);
    const len = data.readUInt16LE(p + 2);
    if (type === 0x00b2) return data.subarray(p + 4, p + 4 + len);
    p += 4 + len;
  }
  throw new Error('no data item in the SendRRData reply');
}

/**
 * ANSI extended symbol path of a tag: `Program:Main.Pump[3].Run` → symbol segments (0x91) and
 * element segments (0x28/0x29/0x2A).
 */
export function symbolPath(tag: string): Buffer {
  const parts: Buffer[] = [];
  for (const piece of tag.split('.')) {
    const m = /^([A-Za-z_][A-Za-z0-9_:]*)((?:\[\d+(?:,\d+)*\])*)$/.exec(piece);
    if (!m) throw new Error(`invalid tag name "${tag}"`);
    const name = Buffer.from(m[1] as string, 'ascii');
    if (name.length > 40) throw new Error(`tag name part too long in "${tag}"`);
    parts.push(Buffer.from([0x91, name.length]), name);
    if (name.length % 2) parts.push(Buffer.from([0]));
    for (const idx of (m[2] ?? '').matchAll(/\d+/g)) {
      const n = Number(idx[0]);
      if (n <= 0xff) parts.push(Buffer.from([0x28, n]));
      else if (n <= 0xffff) {
        const b = Buffer.from([0x29, 0, 0, 0]);
        b.writeUInt16LE(n, 2);
        parts.push(b);
      } else {
        const b = Buffer.from([0x2a, 0, 0, 0, 0, 0]);
        b.writeUInt32LE(n, 2);
        parts.push(b);
      }
    }
  }
  const path = Buffer.concat(parts);
  if (path.length > 510) throw new Error(`tag path too long: "${tag}"`);
  return path;
}

export function readTagRequest(path: Buffer, count = 1): Buffer {
  const c = Buffer.alloc(2);
  c.writeUInt16LE(count);
  return Buffer.concat([Buffer.from([0x4c, path.length / 2]), path, c]);
}

/** `type` is the 2-byte type code, or 4 bytes (`A0 02` + handle) for the STRING structure. */
export function writeTagRequest(path: Buffer, type: Buffer, data: Buffer, count = 1): Buffer {
  const c = Buffer.alloc(2);
  c.writeUInt16LE(count);
  return Buffer.concat([Buffer.from([0x4d, path.length / 2]), path, type, c, data]);
}

/** Multiple Service Packet (Message Router, class 2 instance 1). */
export function multiService(requests: Buffer[]): Buffer {
  const head = Buffer.alloc(2 + 2 * requests.length);
  head.writeUInt16LE(requests.length, 0);
  let off = head.length;
  requests.forEach((r, i) => {
    head.writeUInt16LE(off, 2 + 2 * i);
    off += r.length;
  });
  return Buffer.concat([Buffer.from([0x0a, 0x02, 0x20, 0x02, 0x24, 0x01]), head, ...requests]);
}

/** Unconnected Send through the Connection Manager, routed to `slot` on the backplane. */
export function unconnectedSend(message: Buffer, route: { port: number; slot: number }): Buffer {
  const len = Buffer.alloc(2);
  len.writeUInt16LE(message.length);
  return Buffer.concat([
    Buffer.from([0x52, 0x02, 0x20, 0x06, 0x24, 0x01, 0x0a, 0x0e]),
    len,
    message,
    message.length % 2 ? Buffer.from([0]) : Buffer.alloc(0),
    Buffer.from([0x01, 0x00, route.port, route.slot]), // path size in words, reserved, port, slot
  ]);
}

export interface CipReply {
  service: number;
  status: number;
  ext: number[];
  data: Buffer;
}

export function parseReply(b: Buffer): CipReply {
  if (b.length < 4) throw new Error('short CIP reply');
  const extWords = b[3] as number;
  const ext: number[] = [];
  for (let i = 0; i < extWords; i++) ext.push(b.readUInt16LE(4 + 2 * i));
  return {
    service: b[0] as number,
    status: b[2] as number,
    ext,
    data: b.subarray(4 + extWords * 2),
  };
}

/** Splits a Multiple Service reply into the individual replies. */
export function parseMultiReply(data: Buffer, expected: number): CipReply[] {
  const n = data.readUInt16LE(0);
  if (n !== expected)
    throw new Error(`multiple-service reply has ${n} answers, expected ${expected}`);
  const offs = Array.from({ length: n }, (_, i) => data.readUInt16LE(2 + 2 * i));
  return offs.map((o, i) =>
    parseReply(data.subarray(o, i + 1 < n ? (offs[i + 1] as number) : data.length)),
  );
}

export type Decoded = { value: number | boolean | string; unsafe?: boolean; typeKey: string };

/** Decodes the data of a Read Tag reply (type code first). */
export function decodeTagData(data: Buffer): Decoded & { typeBytes: Buffer } {
  const code = data.readUInt16LE(0);
  if (code === STRUCT_TYPE) {
    const handle = data.readUInt16LE(2);
    if (handle !== STRING_HANDLE)
      throw new Error(`structure type 0x${handle.toString(16)} is not supported (only STRING)`);
    const len = Math.min(data.readUInt32LE(4), STRING_MAX);
    return {
      value: data.subarray(8, 8 + len).toString('latin1'),
      typeKey: 'STRING',
      typeBytes: data.subarray(0, 4),
    };
  }
  const t = TYPES[code];
  if (!t) throw new Error(`data type 0x${code.toString(16)} is not supported`);
  const raw = data.subarray(2, 2 + t.size);
  if (raw.length < t.size) throw new Error('short tag data');
  let value: number | boolean;
  let unsafe = false;
  if (code === 0xc1) value = raw[0] !== 0;
  else if (t.float) value = t.size === 4 ? raw.readFloatLE(0) : raw.readDoubleLE(0);
  else if (t.size === 8) {
    const big = t.signed ? raw.readBigInt64LE(0) : raw.readBigUInt64LE(0);
    value = Number(big);
    unsafe = !Number.isSafeInteger(value);
  } else if (t.signed)
    value = t.size === 1 ? raw.readInt8(0) : t.size === 2 ? raw.readInt16LE(0) : raw.readInt32LE(0);
  else
    value =
      t.size === 1 ? raw.readUInt8(0) : t.size === 2 ? raw.readUInt16LE(0) : raw.readUInt32LE(0);
  return { value, unsafe, typeKey: t.name, typeBytes: data.subarray(0, 2) };
}

/** Encodes a value for a Write Tag of the PLC's own type (`typeKey` from a previous read). */
export function encodeTagData(typeKey: string, value: number | boolean | string): Buffer {
  if (typeKey === 'STRING') {
    if (typeof value !== 'string') throw new Error('value is not text');
    const b = Buffer.from(value, 'latin1');
    if (b.length > STRING_MAX) throw new Error(`text longer than ${STRING_MAX} characters`);
    const out = Buffer.alloc(STRING_BYTES);
    out.writeUInt32LE(b.length, 0);
    b.copy(out, 4);
    return out;
  }
  const code = Object.entries(TYPES).find(([, t]) => t.name === typeKey)?.[0];
  const t = code ? TYPES[Number(code)] : undefined;
  if (!t) throw new Error(`cannot write data type ${typeKey}`);
  if (t.name === 'BOOL') return Buffer.from([value === true || value === 1 ? 0xff : 0x00]);
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error('value is not a number');
  const out = Buffer.alloc(t.size);
  if (t.float) {
    if (t.size === 4) out.writeFloatLE(value);
    else out.writeDoubleLE(value);
    return out;
  }
  const n = Math.round(value);
  const bits = t.size * 8;
  const min = t.signed ? -(2 ** (bits - 1)) : 0;
  const max = t.signed ? 2 ** (bits - 1) - 1 : 2 ** bits - 1;
  if (n < min || n > max) throw new Error(`value ${n} does not fit ${t.name}`);
  if (t.size === 8) {
    if (t.signed) out.writeBigInt64LE(BigInt(n));
    else out.writeBigUInt64LE(BigInt(n));
  } else if (t.signed) {
    if (t.size === 1) out.writeInt8(n);
    else if (t.size === 2) out.writeInt16LE(n);
    else out.writeInt32LE(n);
  } else if (t.size === 1) out.writeUInt8(n);
  else if (t.size === 2) out.writeUInt16LE(n);
  else out.writeUInt32LE(n);
  return out;
}

/** The 2-byte (or STRING's 4-byte) type field to put in a Write Tag request. */
export function typeField(typeKey: string): Buffer {
  if (typeKey === 'STRING') return Buffer.from([0xa0, 0x02, 0xce, 0x0f]);
  const code = Object.entries(TYPES).find(([, t]) => t.name === typeKey)?.[0];
  if (!code) throw new Error(`unknown type ${typeKey}`);
  const b = Buffer.alloc(2);
  b.writeUInt16LE(Number(code));
  return b;
}
