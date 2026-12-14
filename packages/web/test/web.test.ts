import { describe, expect, it } from 'vitest';
import type { TagSnapshot } from '@openscada/protocol';
import { formatValue, presentation } from '../src/format';
import { pickLocale, t } from '../src/i18n';
import { segments } from '../src/widgets/Trend';

const snap = (over: Partial<TagSnapshot>): TagSnapshot => ({
  name: 'x',
  value: 1.234,
  quality: 'good',
  timestamp: 0,
  ...over,
});

describe('format', () => {
  it('never shows a number for bad data', () => {
    expect(formatValue(snap({ quality: 'bad' }))).toBe('???');
    expect(formatValue(snap({ value: null }))).toBe('???');
    expect(formatValue(undefined)).toBe('???');
  });
  it('formats numbers with the requested decimals and keeps other types', () => {
    expect(formatValue(snap({}), 1)).toBe('1.2');
    expect(formatValue(snap({ value: true }))).toBe('true');
    expect(presentation(snap({ quality: 'stale' }))).toBe('stale');
    expect(presentation(snap({ quality: 'uncertain' }))).toBe('uncertain');
  });
});

describe('i18n', () => {
  it('picks French for fr-* locales and English otherwise', () => {
    expect(pickLocale('fr-CA')).toBe('fr');
    expect(pickLocale('en-US')).toBe('en');
    expect(t('connected', 'fr-CA')).toBe('Connecté');
  });
});

describe('trend segments', () => {
  it('breaks the line on bad data and extends the last value to now', () => {
    const segs = segments(
      [
        { t: 1000, v: 1 },
        { t: 2000, v: 2 },
        { t: 3000, v: null },
        { t: 4000, v: 5 },
      ],
      0,
      5000,
    );
    expect(segs).toHaveLength(2);
    expect(segs[0]!.at(-1)).toEqual([2000, 2]); // gap starts at the first bad sample
    expect(segs[1]!.at(-1)).toEqual([5000, 5]);
  });
  it('starts a window at the level held before it', () => {
    const segs = segments(
      [
        { t: 100, v: 7 },
        { t: 5000, v: 8 },
      ],
      1000,
      6000,
    );
    expect(segs[0]![0]).toEqual([1000, 7]);
  });
  it('returns nothing without data', () => {
    expect(segments([], 0, 1000)).toEqual([]);
  });
});
