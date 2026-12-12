import type { IntegrationTag, IntegrationTagState, TagValue } from '@openscada/plugin-api';

/** `*` matches any characters, `?` one character. Case-sensitive. */
export function globToRegExp(pattern: string): RegExp {
  const re = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${re}$`);
}

export interface Selector {
  include?: string[];
  exclude?: string[];
}

/**
 * Pattern forms: `Tank*` matches tag names, `group:Process` matches the tag group.
 * With no `include`, every tag is selected; `exclude` always wins.
 */
export function makeSelector(sel: Selector): (t: IntegrationTag) => boolean {
  const compile = (list: string[] | undefined) =>
    (list ?? []).map((p) =>
      p.startsWith('group:') ? { group: p.slice(6) } : { re: globToRegExp(p) },
    );
  const inc = compile(sel.include);
  const exc = compile(sel.exclude);
  const hit = (list: ReturnType<typeof compile>, t: IntegrationTag) =>
    list.some((m) =>
      'group' in m ? t.groups.includes(m.group as string) : (m.re as RegExp).test(t.name),
    );
  return (t) => (inc.length === 0 || hit(inc, t)) && !hit(exc, t);
}

/** Tag name → MQTT topic segment(s): wildcard and NUL characters are replaced. */
export function topicOf(base: string, tag: string): string {
  return `${base}/${tag.replace(/[+#\0]/g, '_')}`;
}

export function isNumeric(t: IntegrationTag): boolean {
  return t.type !== 'bool' && t.type !== 'string';
}

export function jsonState(s: IntegrationTagState, unit?: string): string {
  return JSON.stringify({ v: s.value, q: s.quality, t: s.timestamp, ...(unit ? { u: unit } : {}) });
}

export function plainValue(v: TagValue): string {
  return v === null ? '' : String(v);
}

/** Parses a command payload for a tag type. Throws on a payload that does not fit. */
export function parseCommand(payload: string, tag: IntegrationTag): TagValue {
  const p = payload.trim();
  if (tag.type === 'string') return payload;
  if (tag.type === 'bool') {
    if (/^(true|on|1)$/i.test(p)) return true;
    if (/^(false|off|0)$/i.test(p)) return false;
    throw new Error(`"${p}" is not a boolean`);
  }
  const n = Number(p);
  if (p === '' || !Number.isFinite(n)) throw new Error(`"${p}" is not a number`);
  return n;
}
