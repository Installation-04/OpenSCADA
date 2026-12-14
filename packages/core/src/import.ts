import { stringify } from 'yaml';
import { parseCsv } from './csv.js';

export type ImportProfile = 'generic' | 'studio5000';

export interface ImportedTag {
  name: string;
  connection: string;
  address: string;
  type: string;
  unit?: string;
  description?: string;
  access: 'read' | 'readwrite';
  scan?: string;
  range?: { min?: number; max?: number };
  groups?: string[];
}

export interface ImportResult {
  tags: ImportedTag[];
  warnings: string[];
}

export interface ImportOptions {
  profile: ImportProfile;
  /** Connection the imported tags are bound to. */
  connection: string;
  /** Default scan period written to each tag, e.g. "1s". */
  scan?: string;
}

const TYPES = [
  'bool',
  'int16',
  'uint16',
  'int32',
  'uint32',
  'int64',
  'float32',
  'float64',
  'string',
];

/** Atomic Logix data types → OpenSCADA types. SINT/USINT/BYTE have no 8-bit type and widen to 16 bits. */
const LOGIX_TYPES: Record<string, string> = {
  BOOL: 'bool',
  SINT: 'int16',
  USINT: 'uint16',
  INT: 'int16',
  UINT: 'uint16',
  DINT: 'int32',
  UDINT: 'uint32',
  LINT: 'int64',
  REAL: 'float32',
  LREAL: 'float64',
  STRING: 'string',
};

function header(row: string[]): Map<string, number> {
  return new Map(row.map((c, i) => [c.trim().toLowerCase(), i]));
}

function importGeneric(rows: string[][], opts: ImportOptions): ImportResult {
  const res: ImportResult = { tags: [], warnings: [] };
  if (!rows.length) return res;
  const h = header(rows[0] as string[]);
  for (const need of ['name', 'address', 'type']) {
    if (!h.has(need))
      throw new Error(`Generic CSV needs a "${need}" column (found: ${[...h.keys()].join(', ')})`);
  }
  const col = (r: string[], k: string) => (h.has(k) ? (r[h.get(k) as number] ?? '').trim() : '');
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const name = col(r, 'name');
    const type = col(r, 'type').toLowerCase();
    if (!name) return;
    if (!TYPES.includes(type)) {
      res.warnings.push(`line ${line}: "${name}" skipped — unknown type "${col(r, 'type')}"`);
      return;
    }
    const min = col(r, 'min');
    const max = col(r, 'max');
    const access = col(r, 'access').toLowerCase();
    res.tags.push({
      name,
      connection: col(r, 'connection') || opts.connection,
      address: col(r, 'address'),
      type,
      ...(col(r, 'unit') ? { unit: col(r, 'unit') } : {}),
      ...(col(r, 'description') ? { description: col(r, 'description') } : {}),
      access: access === 'readwrite' || access === 'rw' ? 'readwrite' : 'read',
      ...(col(r, 'scan') || opts.scan ? { scan: col(r, 'scan') || (opts.scan as string) } : {}),
      ...(min !== '' || max !== ''
        ? {
            range: {
              ...(min !== '' && !Number.isNaN(Number(min)) ? { min: Number(min) } : {}),
              ...(max !== '' && !Number.isNaN(Number(max)) ? { max: Number(max) } : {}),
            },
          }
        : {}),
      ...(col(r, 'groups')
        ? {
            groups: col(r, 'groups')
              .split(';')
              .map((g) => g.trim())
              .filter(Boolean),
          }
        : {}),
    });
  });
  return res;
}

/**
 * Rockwell Studio 5000 / RSLogix 5000 tag export (Tools → Export Tags).
 *
 * EXPERIMENTAL: written from the documented layout (`remark,` header lines, then a row
 * `TYPE,SCOPE,NAME,DESCRIPTION,DATATYPE,SPECIFIER,ATTRIBUTES` and `TAG,…` rows) and tested only on
 * synthetic files, not on real exports. Only atomic tags are imported; structures (UDTs, timers,
 * counters…), arrays, aliases and tags with ExternalAccess := None are skipped with a warning.
 * A program-scoped tag gets the address `Program:<scope>.<name>`.
 */
function importStudio5000(rows: string[][], opts: ImportOptions): ImportResult {
  const res: ImportResult = { tags: [], warnings: [] };
  const hi = rows.findIndex(
    (r) =>
      (r[0] ?? '').trim().toUpperCase() === 'TYPE' &&
      r.some((c) => c.trim().toUpperCase() === 'NAME'),
  );
  if (hi < 0)
    throw new Error('Not a Studio 5000 tag export: header row (TYPE,SCOPE,NAME,…) not found');
  const h = header(rows[hi] as string[]);
  const get = (r: string[], k: string) => (r[h.get(k) ?? -1] ?? '').trim();
  rows.slice(hi + 1).forEach((r, i) => {
    const line = hi + i + 2;
    const kind = get(r, 'type').toUpperCase();
    if (kind === '' || kind === 'REMARK') return;
    if (kind === 'COMMENT') return; // member comments are not tags
    const name = get(r, 'name');
    if (kind === 'ALIAS') {
      res.warnings.push(`line ${line}: alias "${name}" skipped`);
      return;
    }
    if (kind !== 'TAG') return;
    const dt = get(r, 'datatype');
    const mapped = LOGIX_TYPES[dt.toUpperCase()];
    if (!mapped) {
      res.warnings.push(
        `line ${line}: "${name}" skipped — data type "${dt}" is not atomic or not supported`,
      );
      return;
    }
    const attrs = get(r, 'attributes');
    const ext = /ExternalAccess\s*:=\s*([A-Za-z/ ]+?)\s*(?:,|\)|$)/.exec(attrs)?.[1]?.toLowerCase();
    if (ext === 'none') {
      res.warnings.push(`line ${line}: "${name}" skipped — ExternalAccess is None`);
      return;
    }
    const scope = get(r, 'scope');
    res.tags.push({
      name: scope ? `${scope}/${name}` : name,
      connection: opts.connection,
      address: scope ? `Program:${scope}.${name}` : name,
      type: mapped,
      ...(get(r, 'description') ? { description: get(r, 'description') } : {}),
      access: ext === 'read/write' ? 'readwrite' : 'read',
      ...(opts.scan ? { scan: opts.scan } : {}),
    });
  });
  return res;
}

export function importTagsCsv(csv: string, opts: ImportOptions): ImportResult {
  const rows = parseCsv(csv);
  const res =
    opts.profile === 'studio5000' ? importStudio5000(rows, opts) : importGeneric(rows, opts);
  // Tag names must be unique: keep the first and warn about the others.
  const seen = new Set<string>();
  res.tags = res.tags.filter((t) => {
    if (seen.has(t.name)) {
      res.warnings.push(`duplicate tag "${t.name}" skipped`);
      return false;
    }
    seen.add(t.name);
    return true;
  });
  return res;
}

/** Serialises imported tags as a `tags/*.yaml` file. */
export function tagsToYaml(tags: ImportedTag[]): string {
  return (
    '# Generated by `openscada import-tags` — review before use.\n' +
    stringify({ schema: 'openscada/tags/v1', tags }, { lineWidth: 0 })
  );
}
