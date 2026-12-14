import type { Scaling } from './types.js';

/** Raw (wire) value → engineering value. */
export function toEng(raw: number, s: Scaling): number {
  const v = s.engMin + ((raw - s.rawMin) * (s.engMax - s.engMin)) / (s.rawMax - s.rawMin);
  if (!s.clamp) return v;
  return Math.min(Math.max(s.engMin, s.engMax), Math.max(Math.min(s.engMin, s.engMax), v));
}

/** Engineering value → raw (wire) value (inverse of {@link toEng}, ignoring clamping). */
export function toRaw(eng: number, s: Scaling): number {
  return s.rawMin + ((eng - s.engMin) * (s.rawMax - s.rawMin)) / (s.engMax - s.engMin);
}
