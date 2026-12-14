import type { TagType, TagValue } from '@openscada/plugin-api';

/** Decodes big-endian S7 data. `int64` beyond ±2^53 loses precision (the caller flags it). */
export function decodeValue(type: TagType, b: Uint8Array): TagValue {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  switch (type) {
    case 'bool':
      return (b[0] as number) !== 0;
    case 'int16':
      return dv.getInt16(0);
    case 'uint16':
      return dv.getUint16(0);
    case 'int32':
      return dv.getInt32(0);
    case 'uint32':
      return dv.getUint32(0);
    case 'int64':
      return Number(dv.getBigInt64(0));
    case 'float32':
      return dv.getFloat32(0);
    case 'float64':
      return dv.getFloat64(0);
    case 'string': {
      // S7 STRING: max length, current length, characters (Latin-1)
      const cur = Math.min(b[1] as number, (b[0] as number) || 254, b.length - 2);
      return Buffer.from(b.subarray(2, 2 + cur)).toString('latin1');
    }
  }
}

export function encodeValue(type: TagType, value: TagValue, stringMax = 0): Uint8Array {
  const out = new Uint8Array(type === 'string' ? stringMax + 2 : 8);
  const dv = new DataView(out.buffer);
  const num = () => {
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw new Error('value is not a number');
    return value;
  };
  const int = (min: number, max: number) => {
    const n = Math.round(num());
    if (n < min || n > max) throw new Error(`value ${n} does not fit ${type}`);
    return n;
  };
  switch (type) {
    case 'bool':
      return Uint8Array.of(value === true || value === 1 ? 1 : 0);
    case 'int16':
      dv.setInt16(0, int(-32768, 32767));
      return out.subarray(0, 2);
    case 'uint16':
      dv.setUint16(0, int(0, 65535));
      return out.subarray(0, 2);
    case 'int32':
      dv.setInt32(0, int(-2147483648, 2147483647));
      return out.subarray(0, 4);
    case 'uint32':
      dv.setUint32(0, int(0, 4294967295));
      return out.subarray(0, 4);
    case 'int64':
      dv.setBigInt64(0, BigInt(Math.round(num())));
      return out;
    case 'float32':
      dv.setFloat32(0, num());
      return out.subarray(0, 4);
    case 'float64':
      dv.setFloat64(0, num());
      return out;
    case 'string': {
      if (typeof value !== 'string') throw new Error('value is not text');
      const bytes = Buffer.from(value, 'latin1');
      if (bytes.length > stringMax)
        throw new Error(`text longer than the ${stringMax} characters of the PLC string`);
      out[0] = stringMax;
      out[1] = bytes.length;
      out.set(bytes, 2);
      return out;
    }
  }
}
