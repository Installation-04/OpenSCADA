import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as AjvNs from 'ajv';
import type { ValidateFunction } from 'ajv';
import * as AjvFormatsNs from 'ajv-formats';
import { LineCounter, parseDocument, isNode, type Document } from 'yaml';
import type { Screen } from '@openscada/protocol';
import { parseDuration } from '../util.js';
import {
  ConfigError,
  type ConfigIssue,
  type ConnectionDef,
  type LoadedProject,
  type ProjectDef,
  type TagDef,
} from '../types.js';

// ajv ships CommonJS; resolve the constructor under both interop styles.
const Ajv = ((AjvNs as { default?: unknown }).default ??
  (AjvNs as { Ajv?: unknown }).Ajv ??
  AjvNs) as new (o: object) => AjvNs.default;
const addFormats = ((AjvFormatsNs as { default?: unknown }).default ?? AjvFormatsNs) as (
  a: unknown,
) => void;

const schemaDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../schemas');
const readSchema = (f: string) => JSON.parse(readFileSync(path.join(schemaDir, f), 'utf8'));

let validators: Record<'project' | 'connection' | 'tags' | 'screen', ValidateFunction> | undefined;

function getValidators() {
  if (validators) return validators;
  const ajv = new Ajv({ allErrors: true, useDefaults: true, strict: false });
  addFormats(ajv);
  ajv.addSchema(readSchema('common.schema.json'), 'common.json');
  const compile = (f: string) => ajv.compile(readSchema(f));
  validators = {
    project: compile('project.schema.json'),
    connection: compile('connection.schema.json'),
    tags: compile('tags.schema.json'),
    screen: compile('screen.schema.json'),
  };
  return validators;
}

/** Absolute path of the published JSON Schemas (for editors and docs). */
export const SCHEMA_DIR = schemaDir;

function lineOf(doc: Document.Parsed, lc: LineCounter, ptr: string): number | undefined {
  const segs = ptr
    .split('/')
    .slice(1)
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
    .map((s) => (/^\d+$/.test(s) ? Number(s) : s));
  for (let n = segs.length; n >= 0; n--) {
    const node = doc.getIn(segs.slice(0, n), true);
    if (isNode(node) && node.range) return lc.linePos(node.range[0]).line;
  }
  return undefined;
}

interface Parsed {
  data: unknown;
  doc: Document.Parsed;
  lc: LineCounter;
}

function parseFile(file: string, rel: string, issues: ConfigIssue[]): Parsed | undefined {
  const lc = new LineCounter();
  const doc = parseDocument(readFileSync(file, 'utf8'), { lineCounter: lc });
  if (doc.errors.length) {
    for (const e of doc.errors) {
      issues.push({
        file: rel,
        line: e.linePos?.[0].line,
        path: '',
        message: e.message.split('\n')[0] ?? e.message,
      });
    }
    return undefined;
  }
  return { data: doc.toJS(), doc, lc };
}

function validate(
  kind: keyof NonNullable<typeof validators>,
  p: Parsed,
  rel: string,
  issues: ConfigIssue[],
): boolean {
  const v = getValidators()[kind];
  if (v(p.data)) return true;
  for (const e of v.errors ?? []) {
    let msg = e.message ?? 'invalid';
    if (e.keyword === 'additionalProperties')
      msg = `unknown property "${(e.params as { additionalProperty: string }).additionalProperty}"`;
    if (e.keyword === 'enum')
      msg += `: ${(e.params as { allowedValues: unknown[] }).allowedValues.join(', ')}`;
    if (e.keyword === 'const')
      msg = `must be "${(e.params as { allowedValue: string }).allowedValue}"`;
    issues.push({
      file: rel,
      line: lineOf(p.doc, p.lc, e.instancePath),
      path: e.instancePath,
      message: msg,
    });
  }
  return false;
}

function listFiles(dir: string, exts: string[]): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => exts.includes(path.extname(f).toLowerCase()))
    .sort()
    .map((f) => path.join(dir, f));
}

/**
 * Loads and validates a project directory. Throws ConfigError listing every issue found
 * (file, line, path, message); nothing is partially applied.
 * `knownDrivers`, when given, enables checking connection `driver` names.
 */
export function loadProject(
  dir: string,
  opts: { knownDrivers?: Iterable<string> } = {},
): LoadedProject {
  const root = path.resolve(dir);
  const issues: ConfigIssue[] = [];
  const rel = (f: string) => path.relative(root, f).split(path.sep).join('/');

  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new ConfigError([{ file: dir, path: '', message: 'Project directory not found' }]);
  }

  // Project file
  const projFile = ['openscada.yaml', 'openscada.yml', 'openscada.json']
    .map((f) => path.join(root, f))
    .find(existsSync);
  let project: ProjectDef | undefined;
  if (!projFile) {
    issues.push({ file: 'openscada.yaml', path: '', message: 'Project file not found' });
  } else {
    const p = parseFile(projFile, rel(projFile), issues);
    if (p && validate('project', p, rel(projFile), issues)) {
      const d = p.data as Partial<ProjectDef> & { name: string };
      project = {
        name: d.name,
        ...(d.description ? { description: d.description } : {}),
        server: { host: d.server?.host ?? '127.0.0.1', port: d.server?.port ?? 8080 },
        plugins: d.plugins ?? [],
      };
    }
  }

  // Connections
  const connections: ConnectionDef[] = [];
  const connFile = new Map<string, string>();
  for (const f of listFiles(path.join(root, 'connections'), ['.yaml', '.yml', '.json'])) {
    const p = parseFile(f, rel(f), issues);
    if (!p || !validate('connection', p, rel(f), issues)) continue;
    const d = p.data as {
      name: string;
      driver: string;
      enabled?: boolean;
      description?: string;
      options?: Record<string, unknown>;
    };
    if (connFile.has(d.name)) {
      issues.push({
        file: rel(f),
        line: lineOf(p.doc, p.lc, '/name'),
        path: '/name',
        message: `duplicate connection "${d.name}" (also in ${connFile.get(d.name)})`,
      });
      continue;
    }
    connFile.set(d.name, rel(f));
    if (opts.knownDrivers && ![...opts.knownDrivers].includes(d.driver)) {
      issues.push({
        file: rel(f),
        line: lineOf(p.doc, p.lc, '/driver'),
        path: '/driver',
        message: `unknown driver "${d.driver}" (available: ${[...opts.knownDrivers].join(', ') || 'none'})`,
      });
    }
    connections.push({
      name: d.name,
      driver: d.driver,
      enabled: d.enabled ?? true,
      ...(d.description ? { description: d.description } : {}),
      options: d.options ?? {},
    });
  }

  // Tags
  const tags: TagDef[] = [];
  const tagFile = new Map<string, string>();
  for (const f of listFiles(path.join(root, 'tags'), ['.yaml', '.yml', '.json'])) {
    const p = parseFile(f, rel(f), issues);
    if (!p || !validate('tags', p, rel(f), issues)) continue;
    const raw = (p.data as { tags: Array<Record<string, unknown>> }).tags;
    raw.forEach((t, i) => {
      const ptr = `/tags/${i}`;
      const at = (sub: string) => lineOf(p.doc, p.lc, `${ptr}/${sub}`);
      const name = t.name as string;
      if (tagFile.has(name)) {
        issues.push({
          file: rel(f),
          line: at('name'),
          path: `${ptr}/name`,
          message: `duplicate tag "${name}" (also in ${tagFile.get(name)})`,
        });
        return;
      }
      tagFile.set(name, rel(f));
      const conn = t.connection as string | undefined;
      if (conn !== undefined && !connFile.has(conn)) {
        issues.push({
          file: rel(f),
          line: at('connection'),
          path: `${ptr}/connection`,
          message: `unknown connection "${conn}"`,
        });
      }
      if (conn !== undefined && !t.address) {
        issues.push({
          file: rel(f),
          line: at('name'),
          path: `${ptr}/address`,
          message: 'a tag bound to a connection requires "address"',
        });
      }
      if (conn === undefined && t.address) {
        issues.push({
          file: rel(f),
          line: at('address'),
          path: `${ptr}/address`,
          message: '"address" requires "connection"',
        });
      }
      const range = t.range as { min?: number; max?: number } | undefined;
      if (range && range.min !== undefined && range.max !== undefined && range.min > range.max) {
        issues.push({
          file: rel(f),
          line: at('range'),
          path: `${ptr}/range`,
          message: 'range.min must be ≤ range.max',
        });
      }
      let scanMs = 1000;
      if (t.scan !== undefined) {
        scanMs = parseDuration(t.scan as number | string);
        if (scanMs < 50) {
          issues.push({
            file: rel(f),
            line: at('scan'),
            path: `${ptr}/scan`,
            message: 'scan period must be at least 50 ms',
          });
        }
      }
      tags.push({
        name,
        type: t.type as TagDef['type'],
        ...(conn !== undefined ? { connection: conn } : {}),
        ...(t.address ? { address: t.address as string } : {}),
        ...(t.unit ? { unit: t.unit as string } : {}),
        ...(t.description ? { description: t.description as string } : {}),
        access: (t.access as 'read' | 'readwrite' | undefined) ?? 'read',
        scanMs,
        ...(range?.min !== undefined ? { min: range.min } : {}),
        ...(range?.max !== undefined ? { max: range.max } : {}),
        groups: (t.groups as string[] | undefined) ?? [],
        ...(t.initial !== undefined ? { initial: t.initial as TagDef['initial'] } : {}),
      });
    });
  }

  // Screens
  const screens: Screen[] = [];
  const screenNames = new Set<string>();
  for (const f of listFiles(path.join(root, 'screens'), ['.json', '.yaml', '.yml'])) {
    const p = parseFile(f, rel(f), issues);
    if (!p || !validate('screen', p, rel(f), issues)) continue;
    const s = p.data as Screen;
    if (screenNames.has(s.name)) {
      issues.push({
        file: rel(f),
        line: lineOf(p.doc, p.lc, '/name'),
        path: '/name',
        message: `duplicate screen "${s.name}"`,
      });
      continue;
    }
    screenNames.add(s.name);
    s.widgets.forEach((w, i) => {
      const bound = (w.props as { tag?: unknown } | undefined)?.tag;
      if (typeof bound === 'string' && !tagFile.has(bound)) {
        issues.push({
          file: rel(f),
          line: lineOf(p.doc, p.lc, `/widgets/${i}/props/tag`),
          path: `/widgets/${i}/props/tag`,
          message: `unknown tag "${bound}"`,
        });
      }
    });
    screens.push(s);
  }

  if (issues.length || !project) throw new ConfigError(issues);
  return { dir: root, project, connections, tags, screens };
}
