import type { IntegrationAlarmEvent } from '@openscada/plugin-api';

export const PRIORITIES = ['advisory', 'low', 'medium', 'high', 'critical'] as const;
export type Priority = (typeof PRIORITIES)[number];
export type NotifyEventType = IntegrationAlarmEvent['event'];

export interface Message {
  /** One line, e.g. `[CRITICAL] Tank high level: ACTIVE`. */
  subject: string;
  /** Several lines of detail. */
  text: string;
  /** Machine-readable form (webhook JSON). */
  data: {
    event: NotifyEventType;
    alarm: string;
    priority: Priority;
    group?: string;
    description?: string;
    value?: string | number | boolean;
    user?: string;
    comment?: string;
    target?: string;
    time: string;
    source: string;
  };
}

const WORDS = {
  en: {
    activate: 'ACTIVE',
    ack: 'ACKNOWLEDGED',
    rtn: 'RETURNED TO NORMAL',
    rtn_ack: 'RETURN ACKNOWLEDGED',
    escalate: 'NOT ACKNOWLEDGED — ESCALATION',
    value: 'Value',
    group: 'Group',
    by: 'By',
    comment: 'Comment',
    to: 'Escalated to',
    time: 'Time',
    summary: (n: number) =>
      `${n} further notification${n === 1 ? '' : 's'} suppressed (rate limit)`,
    test: 'Test notification',
  },
  fr: {
    activate: 'ACTIVE',
    ack: 'ACQUITTÉE',
    rtn: 'RETOUR À LA NORMALE',
    rtn_ack: 'RETOUR ACQUITTÉ',
    escalate: 'NON ACQUITTÉE — ESCALADE',
    value: 'Valeur',
    group: 'Groupe',
    by: 'Par',
    comment: 'Commentaire',
    to: 'Escaladée à',
    time: 'Heure',
    summary: (n: number) =>
      `${n} autre${n === 1 ? '' : 's'} notification${n === 1 ? '' : 's'} supprimée${n === 1 ? '' : 's'} (limite de débit)`,
    test: 'Notification de test',
  },
} as const;

export type Language = keyof typeof WORDS;

/** One line of free text from the project is cut so that a message stays readable. */
const clip = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const clean = (s: string) => s.replace(/[\r\n\t]+/g, ' ');

export function formatEvent(e: IntegrationAlarmEvent, source: string, lang: Language): Message {
  const w = WORDS[lang];
  const what = clip(clean(e.description ?? e.alarm), 120);
  const subject = `[${e.priority.toUpperCase()}] ${what}: ${w[e.event]}`;
  const lines = [subject];
  if (e.description && e.description !== e.alarm) lines.push(`${e.alarm}`);
  if (e.value !== undefined) lines.push(`${w.value}: ${String(e.value)}`);
  if (e.group) lines.push(`${w.group}: ${clean(e.group)}`);
  if (e.target) lines.push(`${w.to}: ${clean(e.target)}`);
  if (e.user) lines.push(`${w.by}: ${clean(e.user)}`);
  if (e.comment) lines.push(`${w.comment}: ${clip(clean(e.comment))}`);
  const iso = new Date(e.time).toISOString();
  lines.push(`${w.time}: ${iso}`);
  return {
    subject,
    text: lines.join('\n'),
    data: {
      event: e.event,
      alarm: e.alarm,
      priority: e.priority,
      ...(e.group !== undefined ? { group: e.group } : {}),
      ...(e.description !== undefined ? { description: e.description } : {}),
      ...(e.value !== undefined ? { value: e.value as string | number | boolean } : {}),
      ...(e.user !== undefined ? { user: e.user } : {}),
      ...(e.comment !== undefined ? { comment: e.comment } : {}),
      ...(e.target !== undefined ? { target: e.target } : {}),
      time: iso,
      source,
    },
  };
}

export function formatSummary(n: number, source: string, now: number, lang: Language): Message {
  const text = WORDS[lang].summary(n);
  return {
    subject: text,
    text,
    data: {
      event: 'activate',
      alarm: '*',
      priority: 'low',
      description: text,
      time: new Date(now).toISOString(),
      source,
    },
  };
}

export function formatTest(source: string, now: number, lang: Language): Message {
  const text = `${WORDS[lang].test} (${source})`;
  return {
    subject: text,
    text,
    data: {
      event: 'activate',
      alarm: 'test',
      priority: 'advisory',
      description: text,
      time: new Date(now).toISOString(),
      source,
    },
  };
}
