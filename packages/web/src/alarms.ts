import type { AlarmPriority, AlarmSnapshot, AlarmState } from '@openscada/protocol';

export const PRIORITY_ORDER: AlarmPriority[] = ['critical', 'high', 'medium', 'low', 'advisory'];

/** Colour is never the only cue: each priority also has a distinct shape and a label. */
export const PRIORITY_ICON: Record<AlarmPriority, string> = {
  critical: '▲',
  high: '■',
  medium: '●',
  low: '◆',
  advisory: '○',
};

export const needsAck = (s: AlarmState) => s === 'active_unack' || s === 'rtn_unack';

/** Unacknowledged first, then by priority, then by activation order. */
export function sortAlarms(list: Iterable<AlarmSnapshot>): AlarmSnapshot[] {
  const rank = (p: AlarmPriority) => PRIORITY_ORDER.indexOf(p);
  return [...list]
    .filter((a) => a.state !== 'normal')
    .sort(
      (a, b) =>
        Number(!needsAck(a.state)) - Number(!needsAck(b.state)) ||
        rank(a.priority) - rank(b.priority) ||
        a.seq - b.seq,
    );
}

export function countByPriority(
  list: Iterable<AlarmSnapshot>,
): Partial<Record<AlarmPriority, number>> {
  const out: Partial<Record<AlarmPriority, number>> = {};
  for (const a of list) if (a.state !== 'normal') out[a.priority] = (out[a.priority] ?? 0) + 1;
  return out;
}

/** The most urgent alarm among those on a tag (any non-normal state). */
export function worstAlarm(list: Iterable<AlarmSnapshot>, tag: string): AlarmSnapshot | undefined {
  return sortAlarms([...list].filter((a) => a.tag === tag))[0];
}
