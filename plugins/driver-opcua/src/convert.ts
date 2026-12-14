import type { Quality, SubQuality, TagValue } from '@openscada/plugin-api';

export interface StatusLike {
  value: number;
  name: string;
}

/** Severity of an OPC UA StatusCode: 0 good, 1 uncertain, 2–3 bad (top two bits). */
export function qualityOf(status: StatusLike): { quality: Quality; subQuality?: SubQuality } {
  const severity = status.value >>> 30;
  if (severity === 0) return { quality: 'good' };
  const n = status.name;
  let sub: SubQuality = 'unknown';
  if (
    /NodeId|AttributeId|BrowseName|NotReadable|NotWritable|TypeMismatch|NotSupported|IndexRange|Config/i.test(
      n,
    )
  )
    sub = 'config_error';
  else if (
    /Communication|NotConnected|ConnectionClosed|ConnectionRejected|Timeout|SessionClosed|SessionIdInvalid|SecureChannel|ServerNot|Shutdown|Disconnect/i.test(
      n,
    )
  )
    sub = 'comm_failure';
  else if (/Sensor|DeviceFailure|ConfigurationError/i.test(n)) sub = 'sensor_fail';
  else if (/OutOfRange|EngineeringUnits/i.test(n)) sub = 'out_of_range';
  else if (/WaitingForInitialData|NoData|NoValue/i.test(n)) sub = 'no_data';
  return { quality: severity === 1 ? 'uncertain' : 'bad', subQuality: sub };
}

const TWO32 = 4294967296;

/** OPC UA Int64/UInt64 arrive as `[high, low]`; returns a number, or undefined when not exactly representable. */
export function int64ToNumber(v: unknown, signed: boolean): number | undefined {
  if (typeof v === 'bigint') {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : undefined;
  }
  if (Array.isArray(v) && v.length === 2) {
    const hi = v[0] as number;
    const lo = v[1] as number;
    const big = signed
      ? BigInt.asIntN(64, (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0))
      : (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
    const n = Number(big);
    return Number.isSafeInteger(n) ? n : undefined;
  }
  return undefined;
}

/** Splits a safe integer into the `[high, low]` form used for 64-bit variants. */
export function numberToInt64(n: number): [number, number] {
  const u = BigInt.asUintN(64, BigInt(n));
  return [Number(u >> 32n), Number(u & 0xffffffffn)];
}

export { TWO32 };

/** Converts a scalar variant payload to a tag value; undefined = type not representable. */
export function scalarToTag(dataType: string, value: unknown): TagValue | undefined {
  switch (dataType) {
    case 'Boolean':
      return Boolean(value);
    case 'SByte':
    case 'Byte':
    case 'Int16':
    case 'UInt16':
    case 'Int32':
    case 'UInt32':
    case 'Float':
    case 'Double':
      return typeof value === 'number' ? value : undefined;
    case 'Int64':
      return int64ToNumber(value, true);
    case 'UInt64':
      return int64ToNumber(value, false);
    case 'String':
      return typeof value === 'string' ? value : value == null ? '' : String(value);
    case 'DateTime':
      return value instanceof Date ? value.getTime() : undefined;
    case 'LocalizedText':
      return (value as { text?: string } | null)?.text ?? '';
    default:
      return undefined;
  }
}
