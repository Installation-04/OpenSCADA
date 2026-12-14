import type { TagType, TagValue } from '@openscada/plugin-api';

const INT_RANGE: Partial<Record<TagType, [number, number]>> = {
  int16: [-32768, 32767],
  uint16: [0, 65535],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  int64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
};

export type CoerceResult = { ok: true; value: TagValue } | { ok: false; error: string };

/** Strictly converts a requested value to the tag type. Used for writes (never trusts the client). */
export function coerceForWrite(type: TagType, value: unknown): CoerceResult {
  switch (type) {
    case 'bool':
      if (typeof value === 'boolean') return { ok: true, value };
      if (value === 0 || value === 1) return { ok: true, value: value === 1 };
      return { ok: false, error: 'Expected a boolean' };
    case 'string':
      return typeof value === 'string'
        ? { ok: true, value }
        : { ok: false, error: 'Expected a string' };
    case 'float32':
    case 'float64':
      return typeof value === 'number' && Number.isFinite(value)
        ? { ok: true, value }
        : { ok: false, error: 'Expected a finite number' };
    default: {
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return { ok: false, error: 'Expected an integer' };
      }
      const r = INT_RANGE[type];
      if (r && (value < r[0] || value > r[1])) {
        return { ok: false, error: `Value out of ${type} range` };
      }
      return { ok: true, value };
    }
  }
}

/** Lenient normalization of values read from a device (drivers may return numbers for booleans). */
export function normalizeRead(type: TagType, value: TagValue): TagValue {
  if (value === null) return null;
  if (type === 'bool') return typeof value === 'boolean' ? value : Number(value) !== 0;
  if (type === 'string') return String(value);
  return typeof value === 'number' ? value : Number(value);
}
