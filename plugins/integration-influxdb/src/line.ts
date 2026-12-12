import type { IntegrationTag, IntegrationTagState } from '@openscada/plugin-api';

const esc = (s: string, chars: RegExp) => s.replace(chars, '\\$&');
const escMeasurement = (s: string) => esc(s, /[, ]/g);
const escKey = (s: string) => esc(s, /[,= ]/g);
const escString = (s: string) =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n]+/g, ' ');

const QUALITY = { good: 0, uncertain: 1, bad: 2, stale: 3 } as const;

/**
 * InfluxDB line protocol for one tag state, millisecond timestamp:
 * `openscada,tag=Tank1/Level,unit=% value=47.5,q=0i 1700000000000`.
 * Numbers and booleans (as 0/1, like the SQL historian) go in the float field `value`, text in
 * the string field `text`; a bad or stale sample has no value, only its quality `q`.
 */
export function toLine(
  measurement: string,
  s: IntegrationTagState,
  tag: Pick<IntegrationTag, 'unit'> | undefined,
): string {
  const tags = `tag=${escKey(s.name)}${tag?.unit ? `,unit=${escKey(tag.unit)}` : ''}`;
  const fields: string[] = [];
  const usable = s.quality === 'good' || s.quality === 'uncertain';
  if (usable) {
    if (typeof s.value === 'number' && Number.isFinite(s.value)) fields.push(`value=${s.value}`);
    else if (typeof s.value === 'boolean') fields.push(`value=${s.value ? 1 : 0}`);
    else if (typeof s.value === 'string') fields.push(`text="${escString(s.value)}"`);
  }
  fields.push(`q=${QUALITY[s.quality]}i`);
  return `${escMeasurement(measurement)},${tags} ${fields.join(',')} ${Math.trunc(s.timestamp)}`;
}
