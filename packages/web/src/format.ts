import type { TagSnapshot } from '@openscada/protocol';

export type Presentation = 'ok' | 'bad' | 'stale' | 'uncertain';

export function presentation(s: TagSnapshot | undefined): Presentation {
  if (!s || s.quality === 'bad' || s.value === null) return 'bad';
  return s.quality === 'good' ? 'ok' : s.quality;
}

/** Formats a value for display. Bad data never shows a number. */
export function formatValue(s: TagSnapshot | undefined, decimals?: number): string {
  if (presentation(s) === 'bad') return '???';
  const v = (s as TagSnapshot).value;
  if (typeof v === 'number') return decimals === undefined ? String(v) : v.toFixed(decimals);
  return String(v);
}
