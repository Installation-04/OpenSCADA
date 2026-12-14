import type { TagType, TagValue } from '@openscada/plugin-api';

/** Modbus function codes used by the driver. */
export const FC = {
  readCoils: 0x01,
  readDiscrete: 0x02,
  readHolding: 0x03,
  readInput: 0x04,
  writeCoil: 0x05,
  writeRegister: 0x06,
  writeCoils: 0x0f,
  writeRegisters: 0x10,
  maskWrite: 0x16,
} as const;

export class ModbusException extends Error {
  constructor(
    readonly code: number,
    readonly functionCode: number,
  ) {
    super(
      `Modbus exception ${code} (${EXCEPTIONS[code] ?? 'unknown'}) for function 0x${functionCode.toString(16)}`,
    );
    this.name = 'ModbusException';
  }
}

const EXCEPTIONS: Record<number, string> = {
  1: 'illegal function',
  2: 'illegal data address',
  3: 'illegal data value',
  4: 'server device failure',
  5: 'acknowledge',
  6: 'server device busy',
  8: 'memory parity error',
  10: 'gateway path unavailable',
  11: 'gateway target failed to respond',
};

/** Transport-level failure (timeout, closed link, framing/CRC error): the connection is suspect. */
export class ModbusIOError extends Error {
  constructor(
    message: string,
    readonly kind: 'timeout' | 'closed' | 'crc' | 'frame' = 'closed',
  ) {
    super(message);
    this.name = 'ModbusIOError';
  }
}

/** CRC-16/MODBUS (poly 0xA001, init 0xFFFF). The CRC is sent low byte first. */
export function crc16(buf: Uint8Array): number {
  let crc = 0xffff;
  for (const b of buf) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

export function rtuFrame(unit: number, pdu: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from([unit]), pdu]);
  const out = Buffer.alloc(body.length + 2);
  body.copy(out);
  out.writeUInt16LE(crc16(body), body.length);
  return out;
}

/** Length of the complete RTU response frame, once enough bytes are known; undefined = need more. */
export function rtuResponseLength(buf: Buffer): number | undefined {
  if (buf.length < 2) return undefined;
  const fc = buf[1] as number;
  if (fc & 0x80) return 5;
  switch (fc) {
    case FC.readCoils:
    case FC.readDiscrete:
    case FC.readHolding:
    case FC.readInput:
      return buf.length < 3 ? undefined : 3 + (buf[2] as number) + 2;
    case FC.writeCoil:
    case FC.writeRegister:
    case FC.writeCoils:
    case FC.writeRegisters:
      return 8;
    case FC.maskWrite:
      return 10;
    default:
      return Number.NaN; // unknown function: cannot be framed
  }
}

export const readPdu = (fc: number, start: number, count: number): Buffer => {
  const b = Buffer.alloc(5);
  b[0] = fc;
  b.writeUInt16BE(start, 1);
  b.writeUInt16BE(count, 3);
  return b;
};

export function writeCoilPdu(addr: number, on: boolean): Buffer {
  const b = Buffer.alloc(5);
  b[0] = FC.writeCoil;
  b.writeUInt16BE(addr, 1);
  b.writeUInt16BE(on ? 0xff00 : 0, 3);
  return b;
}

export function writeRegisterPdu(addr: number, value: number): Buffer {
  const b = Buffer.alloc(5);
  b[0] = FC.writeRegister;
  b.writeUInt16BE(addr, 1);
  b.writeUInt16BE(value & 0xffff, 3);
  return b;
}

export function writeRegistersPdu(addr: number, words: number[]): Buffer {
  const b = Buffer.alloc(6 + words.length * 2);
  b[0] = FC.writeRegisters;
  b.writeUInt16BE(addr, 1);
  b.writeUInt16BE(words.length, 3);
  b[5] = words.length * 2;
  words.forEach((w, i) => b.writeUInt16BE(w & 0xffff, 6 + i * 2));
  return b;
}

export function maskWritePdu(addr: number, andMask: number, orMask: number): Buffer {
  const b = Buffer.alloc(7);
  b[0] = FC.maskWrite;
  b.writeUInt16BE(addr, 1);
  b.writeUInt16BE(andMask, 3);
  b.writeUInt16BE(orMask, 5);
  return b;
}

/** Parses a read response into bits (coils/discrete inputs) or 16-bit words (registers). */
export function parseReadResponse(
  pdu: Buffer,
  fc: number,
  count: number,
): { bits: boolean[] } | { words: number[] } {
  if ((pdu[0] as number) & 0x80) throw new ModbusException(pdu[1] as number, fc);
  if (pdu[0] !== fc)
    throw new ModbusIOError(`Unexpected function code 0x${pdu[0]?.toString(16)}`, 'frame');
  const n = pdu[1] as number;
  if (pdu.length < 2 + n) throw new ModbusIOError('Truncated response', 'frame');
  if (fc === FC.readCoils || fc === FC.readDiscrete) {
    if (n < Math.ceil(count / 8))
      throw new ModbusIOError('Response shorter than requested', 'frame');
    return {
      bits: Array.from(
        { length: count },
        (_, i) => (((pdu[2 + (i >> 3)] as number) >> (i & 7)) & 1) === 1,
      ),
    };
  }
  if (n < count * 2) throw new ModbusIOError('Response shorter than requested', 'frame');
  return { words: Array.from({ length: count }, (_, i) => pdu.readUInt16BE(2 + i * 2)) };
}

/** Checks the echo/acknowledgement of a write function; throws on exception or mismatch. */
export function checkWriteResponse(pdu: Buffer, fc: number): void {
  if ((pdu[0] as number) & 0x80) throw new ModbusException(pdu[1] as number, fc);
  if (pdu[0] !== fc)
    throw new ModbusIOError(`Unexpected function code 0x${pdu[0]?.toString(16)}`, 'frame');
}

/**
 * Word/byte order of multi-register values, named after the byte positions of a 32-bit value as
 * received: `ABCD` big-endian (Modbus standard), `CDAB` words swapped, `BADC` bytes swapped
 * inside each word, `DCBA` fully little-endian. 64-bit values follow the same two swaps.
 */
export type ByteOrder = 'ABCD' | 'CDAB' | 'BADC' | 'DCBA';
export const BYTE_ORDERS: readonly ByteOrder[] = ['ABCD', 'CDAB', 'BADC', 'DCBA'];

const orderSwaps = (o: ByteOrder) => ({
  words: o === 'CDAB' || o === 'DCBA',
  bytes: o === 'BADC' || o === 'DCBA',
});

/** Words as received → big-endian bytes (most significant first). */
function toCanonical(words: number[], order: ByteOrder): Buffer {
  const { words: ws, bytes: bs } = orderSwaps(order);
  const list = ws ? [...words].reverse() : words;
  const b = Buffer.alloc(list.length * 2);
  list.forEach((w, i) => {
    b.writeUInt16BE(bs ? ((w & 0xff) << 8) | (w >> 8) : w, i * 2);
  });
  return b;
}

/** Inverse of {@link toCanonical}. */
function fromCanonical(buf: Buffer, order: ByteOrder): number[] {
  const { words: ws, bytes: bs } = orderSwaps(order);
  const out: number[] = [];
  for (let i = 0; i < buf.length; i += 2) {
    const w = buf.readUInt16BE(i);
    out.push(bs ? ((w & 0xff) << 8) | (w >> 8) : w);
  }
  return ws ? out.reverse() : out;
}

/** Number of 16-bit registers a type occupies, or undefined if not supported. */
export function registerCount(type: TagType): number | undefined {
  switch (type) {
    case 'bool':
    case 'int16':
    case 'uint16':
      return 1;
    case 'int32':
    case 'uint32':
    case 'float32':
      return 2;
    case 'int64':
    case 'float64':
      return 4;
    default:
      return undefined;
  }
}

export function decodeRegisters(type: TagType, words: number[], order: ByteOrder): TagValue {
  if (type === 'bool') return words[0] !== 0;
  const b = toCanonical(words, order);
  switch (type) {
    case 'int16':
      return b.readInt16BE(0);
    case 'uint16':
      return b.readUInt16BE(0);
    case 'int32':
      return b.readInt32BE(0);
    case 'uint32':
      return b.readUInt32BE(0);
    case 'float32':
      return b.readFloatBE(0);
    case 'int64':
      return Number(b.readBigInt64BE(0));
    case 'float64':
      return b.readDoubleBE(0);
    default:
      throw new Error(`Unsupported type ${type}`);
  }
}

export function encodeRegisters(type: TagType, value: TagValue, order: ByteOrder): number[] {
  const n = registerCount(type);
  if (n === undefined) throw new Error(`Unsupported type ${type}`);
  const b = Buffer.alloc(n * 2);
  if (type === 'bool') {
    b.writeUInt16BE(value ? 1 : 0, 0);
    return fromCanonical(b, order);
  }
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error('A finite number is required');
  const intRange = (min: number, max: number) => {
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(`Value ${value} does not fit ${type}`);
  };
  switch (type) {
    case 'int16':
      intRange(-32768, 32767);
      b.writeInt16BE(value, 0);
      break;
    case 'uint16':
      intRange(0, 65535);
      b.writeUInt16BE(value, 0);
      break;
    case 'int32':
      intRange(-2147483648, 2147483647);
      b.writeInt32BE(value, 0);
      break;
    case 'uint32':
      intRange(0, 4294967295);
      b.writeUInt32BE(value, 0);
      break;
    case 'float32':
      b.writeFloatBE(value, 0);
      break;
    case 'int64':
      if (!Number.isSafeInteger(value)) throw new Error(`Value ${value} is not a safe integer`);
      b.writeBigInt64BE(BigInt(value), 0);
      break;
    case 'float64':
      b.writeDoubleBE(value, 0);
      break;
  }
  return fromCanonical(b, order);
}
