import type { TagType, TagValue } from '@openscada/plugin-api';

/** `topic` or `topic#json.path` (a concrete topic cannot contain `#`, so the split is unambiguous). */
export interface MqttAddress {
  topic: string;
  /** Path inside a JSON payload, e.g. `value`, `data.temps[2]`; absent = the whole payload. */
  path?: string[];
}

export function parseAddress(address: string): MqttAddress {
  const i = address.indexOf('#');
  const topic = i < 0 ? address : address.slice(0, i);
  const raw = i < 0 ? '' : address.slice(i + 1);
  if (!topic) throw new Error('MQTT address: empty topic');
  if (topic.includes('+'))
    throw new Error('MQTT address: wildcards are not allowed in a tag topic');
  if (topic.startsWith('/') && topic.length === 1) throw new Error('MQTT address: invalid topic');
  if (i < 0) return { topic };
  const path = parsePath(raw);
  return path.length ? { topic, path } : { topic };
}

export function parsePath(raw: string): string[] {
  let s = raw.trim();
  if (s.startsWith('$')) s = s.slice(1);
  if (s.startsWith('.')) s = s.slice(1);
  const out: string[] = [];
  const re = /([^.[\]]+)|\[(\d+)\]/g;
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(s))) {
    out.push((m[1] ?? m[2]) as string);
    consumed = re.lastIndex;
  }
  if (s && consumed === 0) throw new Error(`MQTT address: invalid JSON path "${raw}"`);
  return out;
}

function pick(obj: unknown, path: string[]): unknown {
  let cur = obj;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

const TRUE = new Set(['true', '1', 'on', 'yes']);
const FALSE = new Set(['false', '0', 'off', 'no']);

function coerce(v: unknown, type: TagType | undefined): TagValue {
  if (v === null || v === undefined) throw new Error('no value');
  if (type === 'string') return typeof v === 'string' ? v : JSON.stringify(v);
  if (type === 'bool') {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (TRUE.has(s)) return true;
      if (FALSE.has(s)) return false;
    }
    throw new Error(`not a boolean: ${JSON.stringify(v)}`);
  }
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('not a finite number');
    return v;
  }
  if (typeof v === 'string') {
    const n = Number(v.trim());
    if (v.trim() !== '' && Number.isFinite(n)) return n;
  }
  throw new Error(`not a number: ${JSON.stringify(v)}`);
}

/** Turns a received payload into a tag value. Throws when it cannot (the caller marks the tag bad). */
export function decodePayload(
  buf: Uint8Array,
  addr: MqttAddress,
  type: TagType | undefined,
): TagValue {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  if (addr.path) {
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      throw new Error('payload is not JSON');
    }
    return coerce(pick(doc, addr.path), type);
  }
  const t = text.trim();
  if (type === 'string' || type === undefined) return type === 'string' ? text : guess(t);
  // A bare JSON scalar ("true", 12.5, "text") is accepted as well as raw text.
  let v: unknown = t;
  if (/^[[{"]/.test(t)) {
    try {
      v = JSON.parse(t);
    } catch {
      /* keep the raw text */
    }
  }
  return coerce(v, type);
}

function guess(t: string): TagValue {
  const n = Number(t);
  if (t !== '' && Number.isFinite(n)) return n;
  const l = t.toLowerCase();
  if (l === 'true') return true;
  if (l === 'false') return false;
  return t;
}

/** Builds the payload to publish for a write. */
export function encodePayload(value: TagValue, addr: MqttAddress, format: 'raw' | 'json'): string {
  if (addr.path) {
    // Nest the value at the path: {"a":{"b":value}}.
    let doc: unknown = value;
    for (let i = addr.path.length - 1; i >= 0; i--) {
      const k = addr.path[i] as string;
      doc = /^\d+$/.test(k) ? Object.assign([], { [Number(k)]: doc }) : { [k]: doc };
    }
    return JSON.stringify(doc);
  }
  if (format === 'json') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}
