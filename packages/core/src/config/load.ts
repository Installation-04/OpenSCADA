import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as AjvNs from 'ajv';
import type { ValidateFunction } from 'ajv';
import * as AjvFormatsNs from 'ajv-formats';
import { LineCounter, parseDocument, isNode, type Document } from 'yaml';
import type { Screen } from '@openscada/protocol';
import { parseDuration } from '../util.js';
import { findCalcCycle } from '../calc.js';
import { compile as compileExpr, type CompiledExpression } from '../expression.js';
import type { CalcFunction } from '@openscada/plugin-api';
import type { Role } from '../auth/roles.js';
import {
  ConfigError,
  type AlarmDef,
  type ConfigIssue,
  type ConnectionDef,
  type IntegrationDef,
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

let validators:
  | Record<
      'project' | 'connection' | 'integration' | 'tags' | 'alarms' | 'screen',
      ValidateFunction
    >
  | undefined;

function getValidators() {
  if (validators) return validators;
  const ajv = new Ajv({ allErrors: true, useDefaults: true, strict: false });
  addFormats(ajv);
  ajv.addSchema(readSchema('common.schema.json'), 'common.json');
  const compile = (f: string) => ajv.compile(readSchema(f));
  validators = {
    project: compile('project.schema.json'),
    connection: compile('connection.schema.json'),
    integration: compile('integration.schema.json'),
    tags: compile('tags.schema.json'),
    alarms: compile('alarms.schema.json'),
    screen: compile('screen.schema.json'),
  };
  return validators;
}

const optionValidators = new WeakMap<object, ValidateFunction>();
function optionsValidator(schema: object): ValidateFunction {
  let v = optionValidators.get(schema);
  if (!v) {
    v = new Ajv({ allErrors: true, strict: false }).compile(schema);
    optionValidators.set(schema, v);
  }
  return v;
}

export interface ScreenCheck {
  ok: boolean;
  /** Blocking problems, `"/widgets/2/w: must be > 0"` style. */
  errors: string[];
}

/**
 * Validates a screen document (as sent by the screen editor) against the screen schema, then
 * checks widget id uniqueness and that every bound tag exists. Same rules as `loadProject`.
 */
export function validateScreen(data: unknown, knownTags: Iterable<string>): ScreenCheck {
  const errors: string[] = [];
  const v = getValidators().screen;
  if (!v(data)) {
    for (const e of v.errors ?? []) {
      let msg = e.message ?? 'invalid';
      if (e.keyword === 'additionalProperties')
        msg = `unknown property "${(e.params as { additionalProperty: string }).additionalProperty}"`;
      if (e.keyword === 'const')
        msg = `must be "${(e.params as { allowedValue: string }).allowedValue}"`;
      errors.push(`${e.instancePath || '/'}: ${msg}`);
    }
    return { ok: false, errors };
  }
  const tags = new Set(knownTags);
  const screen = data as Screen;
  const ids = new Set<string>();
  screen.widgets.forEach((w, i) => {
    if (ids.has(w.id)) errors.push(`/widgets/${i}/id: duplicate widget id "${w.id}"`);
    ids.add(w.id);
    const props = (w.props ?? {}) as { tag?: unknown; tags?: unknown };
    if (typeof props.tag === 'string' && !tags.has(props.tag))
      errors.push(`/widgets/${i}/props/tag: unknown tag "${props.tag}"`);
    if (Array.isArray(props.tags))
      props.tags.forEach((n, k) => {
        if (typeof n === 'string' && !tags.has(n))
          errors.push(`/widgets/${i}/props/tags/${k}: unknown tag "${n}"`);
      });
  });
  return { ok: errors.length === 0, errors };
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

function toProjectDef(
  d: Partial<ProjectDef> & { name: string } & Record<string, unknown>,
): ProjectDef {
  const st = d.storage as
    | {
        driver: 'sqlite' | 'postgres' | 'mysql' | 'mssql';
        path?: string;
        mssql?: {
          host?: string;
          port?: number;
          database?: string;
          user?: string;
          passwordEnv?: string;
          urlEnv?: string;
          ssl?: 'disable' | 'require' | 'verify-full';
          caFile?: string;
          poolSize?: number;
        };
        mysql?: {
          host?: string;
          port?: number;
          database?: string;
          user?: string;
          passwordEnv?: string;
          urlEnv?: string;
          ssl?: 'disable' | 'require' | 'verify-full';
          caFile?: string;
          poolSize?: number;
        };
        postgres?: {
          host?: string;
          port?: number;
          database?: string;
          user?: string;
          passwordEnv?: string;
          urlEnv?: string;
          ssl?: 'disable' | 'require' | 'verify-full';
          caFile?: string;
          schema?: string;
          poolSize?: number;
          timescale?: boolean;
        };
        retention?: {
          history?: number | string;
          journal?: number | string;
          audit?: number | string;
        };
      }
    | undefined;
  const au = (d.auth ?? {}) as {
    mode?: 'none' | 'local';
    usersFile?: string;
    sessionIdleTimeout?: number | string;
    sessionMaxLifetime?: number | string;
    allowAnonymousRead?: boolean;
    secureCookies?: boolean;
    allowInsecureHttp?: boolean;
    providers?: Array<{
      name: string;
      type: string;
      label?: string;
      options?: Record<string, unknown>;
      roleMap?: Partial<Record<Role, string[]>>;
      defaultRole?: Role;
    }>;
  };
  const metrics = (d.server as { metrics?: { enabled?: boolean; tokenEnv?: string } } | undefined)
    ?.metrics;
  const ms = (v: number | string | undefined, dflt: string) => parseDuration(v ?? dflt);
  return {
    name: d.name,
    ...(d.description ? { description: d.description } : {}),
    server: {
      host: d.server?.host ?? '127.0.0.1',
      port: d.server?.port ?? 8080,
      ...(d.server?.tls ? { tls: d.server.tls } : {}),
      ...(metrics && metrics.enabled !== false
        ? { metrics: metrics.tokenEnv ? { tokenEnv: metrics.tokenEnv } : {} }
        : {}),
      ...(d.server?.trustProxy !== undefined && d.server.trustProxy !== false
        ? { trustProxy: d.server.trustProxy }
        : {}),
    },
    auth: {
      mode: au.mode ?? 'none',
      usersFile: au.usersFile ?? 'data/users.json',
      sessionIdleMs: parseDuration(au.sessionIdleTimeout ?? '8h'),
      sessionMaxMs: parseDuration(au.sessionMaxLifetime ?? '24h'),
      allowAnonymousRead: au.allowAnonymousRead ?? false,
      secureCookies: au.secureCookies ?? false,
      allowInsecureHttp: au.allowInsecureHttp ?? false,
      providers: (au.providers ?? []).map((x) => ({
        name: x.name,
        type: x.type,
        ...(x.label ? { label: x.label } : {}),
        options: x.options ?? {},
        roleMap: x.roleMap ?? {},
        ...(x.defaultRole ? { defaultRole: x.defaultRole } : {}),
      })),
    },
    plugins: d.plugins ?? [],
    ...(st
      ? {
          storage: {
            driver: st.driver,
            path: st.path ?? 'data/openscada.db',
            ...(st.driver === 'postgres' && st.postgres
              ? {
                  postgres: {
                    host: st.postgres.host ?? 'localhost',
                    port: st.postgres.port ?? 5432,
                    database: st.postgres.database ?? 'openscada',
                    ...(st.postgres.user ? { user: st.postgres.user } : {}),
                    ...(st.postgres.passwordEnv ? { passwordEnv: st.postgres.passwordEnv } : {}),
                    ...(st.postgres.urlEnv ? { urlEnv: st.postgres.urlEnv } : {}),
                    ssl: st.postgres.ssl ?? 'disable',
                    ...(st.postgres.caFile ? { caFile: st.postgres.caFile } : {}),
                    schema: st.postgres.schema ?? 'public',
                    poolSize: st.postgres.poolSize ?? 4,
                    timescale: st.postgres.timescale ?? false,
                  },
                }
              : {}),
            ...(st.driver === 'mysql' && st.mysql
              ? {
                  mysql: {
                    host: st.mysql.host ?? 'localhost',
                    port: st.mysql.port ?? 3306,
                    database: st.mysql.database ?? 'openscada',
                    ...(st.mysql.user ? { user: st.mysql.user } : {}),
                    ...(st.mysql.passwordEnv ? { passwordEnv: st.mysql.passwordEnv } : {}),
                    ...(st.mysql.urlEnv ? { urlEnv: st.mysql.urlEnv } : {}),
                    ssl: st.mysql.ssl ?? 'disable',
                    ...(st.mysql.caFile ? { caFile: st.mysql.caFile } : {}),
                    poolSize: st.mysql.poolSize ?? 4,
                  },
                }
              : {}),
            ...(st.driver === 'mssql' && st.mssql
              ? {
                  mssql: {
                    host: st.mssql.host ?? 'localhost',
                    port: st.mssql.port ?? 1433,
                    database: st.mssql.database ?? 'openscada',
                    ...(st.mssql.user ? { user: st.mssql.user } : {}),
                    ...(st.mssql.passwordEnv ? { passwordEnv: st.mssql.passwordEnv } : {}),
                    ...(st.mssql.urlEnv ? { urlEnv: st.mssql.urlEnv } : {}),
                    ssl: st.mssql.ssl ?? 'disable',
                    ...(st.mssql.caFile ? { caFile: st.mssql.caFile } : {}),
                    poolSize: st.mssql.poolSize ?? 4,
                  },
                }
              : {}),
            retention: {
              historyMs: ms(st.retention?.history, '365d'),
              journalMs: ms(st.retention?.journal, '730d'),
              auditMs: ms(st.retention?.audit, '730d'),
            },
          },
        }
      : {}),
  };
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

/** Reads only the project file (`openscada.yaml`): enough to know which plugins to load first. */
export function loadProjectHeader(dir: string): ProjectDef {
  const root = path.resolve(dir);
  const issues: ConfigIssue[] = [];
  const file = ['openscada.yaml', 'openscada.yml', 'openscada.json']
    .map((f) => path.join(root, f))
    .find(existsSync);
  if (!file)
    throw new ConfigError([
      { file: 'openscada.yaml', path: '', message: 'Project file not found' },
    ]);
  const rel = path.basename(file);
  const p = parseFile(file, rel, issues);
  if (!p || !validate('project', p, rel, issues)) throw new ConfigError(issues);
  return toProjectDef(p.data as never);
}

/**
 * Loads and validates a project directory. Throws ConfigError listing every issue found
 * (file, line, path, message); nothing is partially applied.
 * `knownDrivers`, when given, enables checking connection `driver` names.
 */
export function loadProject(
  dir: string,
  opts: {
    knownDrivers?: Iterable<string>;
    /** JSON Schemas of drivers' `options`, by protocol; enables validating the options of each connection. */
    driverSchemas?: ReadonlyMap<string, object>;
    /** Names of functions added by plugins, usable in expressions. */
    knownFunctions?: ReadonlyMap<string, CalcFunction>;
    /** Integration types known to the server; enables checking `type` of `integrations/*.yaml`. */
    knownIntegrations?: Iterable<string>;
    /** JSON Schemas of integrations' `options`, by type. */
    integrationSchemas?: ReadonlyMap<string, object>;
    /** Identity provider types known to the server; enables checking `auth.providers`. */
    knownAuthProviders?: Iterable<string>;
    /** JSON Schemas of identity providers' `options`, by type. */
    authProviderSchemas?: ReadonlyMap<string, object>;
  } = {},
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
      project = toProjectDef(p.data as never);
      const known = opts.knownAuthProviders ? [...opts.knownAuthProviders] : undefined;
      const names = new Set<string>();
      project.auth.providers.forEach((prov, i) => {
        const at = `/auth/providers/${i}`;
        const where = (sub: string) => ({
          file: rel(projFile),
          line: lineOf(p.doc, p.lc, `${at}${sub}`),
          path: `${at}${sub}`,
        });
        if (names.has(prov.name))
          issues.push({ ...where('/name'), message: `duplicate provider name "${prov.name}"` });
        names.add(prov.name);
        if (known && !known.includes(prov.type))
          issues.push({
            ...where('/type'),
            message: `unknown identity provider type "${prov.type}" (available: ${known.join(', ') || 'none'})`,
          });
        const schema = opts.authProviderSchemas?.get(prov.type);
        if (schema) {
          const check = optionsValidator(schema);
          if (!check(prov.options)) {
            for (const e of check.errors ?? [])
              issues.push({
                ...where(`/options${e.instancePath}`),
                message: `${e.message ?? 'invalid'}${
                  e.params && 'additionalProperty' in e.params
                    ? ` ("${String(e.params.additionalProperty)}")`
                    : ''
                }`,
              });
          }
        }
      });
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
      isolation?: 'worker' | 'inline';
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
    const optSchema = opts.driverSchemas?.get(d.driver);
    if (optSchema) {
      const check = optionsValidator(optSchema);
      if (!check(d.options ?? {})) {
        for (const e of check.errors ?? []) {
          const at = `/options${e.instancePath}`;
          issues.push({
            file: rel(f),
            line: lineOf(p.doc, p.lc, at),
            path: at,
            message: `${e.message ?? 'invalid'}${
              e.params && 'additionalProperty' in e.params
                ? ` ("${String(e.params.additionalProperty)}")`
                : ''
            }`,
          });
        }
      }
    }
    connections.push({
      name: d.name,
      driver: d.driver,
      enabled: d.enabled ?? true,
      ...(d.description ? { description: d.description } : {}),
      ...(d.isolation ? { isolation: d.isolation } : {}),
      options: d.options ?? {},
    });
  }

  // Integrations
  const integrations: IntegrationDef[] = [];
  const integFile = new Map<string, string>();
  for (const f of listFiles(path.join(root, 'integrations'), ['.yaml', '.yml', '.json'])) {
    const p = parseFile(f, rel(f), issues);
    if (!p || !validate('integration', p, rel(f), issues)) continue;
    const d = p.data as {
      name: string;
      type: string;
      enabled?: boolean;
      description?: string;
      options?: Record<string, unknown>;
    };
    if (integFile.has(d.name)) {
      issues.push({
        file: rel(f),
        line: lineOf(p.doc, p.lc, '/name'),
        path: '/name',
        message: `duplicate integration "${d.name}" (also in ${integFile.get(d.name)})`,
      });
      continue;
    }
    integFile.set(d.name, rel(f));
    if (opts.knownIntegrations && ![...opts.knownIntegrations].includes(d.type)) {
      issues.push({
        file: rel(f),
        line: lineOf(p.doc, p.lc, '/type'),
        path: '/type',
        message: `unknown integration type "${d.type}" (available: ${[...opts.knownIntegrations].join(', ') || 'none'})`,
      });
    }
    const optSchema = opts.integrationSchemas?.get(d.type);
    if (optSchema) {
      const check = optionsValidator(optSchema);
      if (!check(d.options ?? {})) {
        for (const e of check.errors ?? []) {
          const at = `/options${e.instancePath}`;
          issues.push({
            file: rel(f),
            line: lineOf(p.doc, p.lc, at),
            path: at,
            message: `${e.message ?? 'invalid'}${
              e.params && 'additionalProperty' in e.params
                ? ` ("${String(e.params.additionalProperty)}")`
                : ''
            }`,
          });
        }
      }
    }
    integrations.push({
      name: d.name,
      type: d.type,
      enabled: d.enabled ?? true,
      ...(d.description ? { description: d.description } : {}),
      options: d.options ?? {},
    });
  }

  // Tags
  const tags: TagDef[] = [];
  const tagFile = new Map<string, string>();
  const calcSources = new Map<string, CompiledExpression>();
  const exprLoc = new Map<string, { file: string; line?: number | undefined }>();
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
      const bad = (sub: string, message: string) =>
        issues.push({ file: rel(f), line: at(sub), path: `${ptr}/${sub}`, message });
      const expression = t.expression as string | undefined;
      if (expression !== undefined) {
        if (conn !== undefined || t.address || t.initial !== undefined) {
          bad('expression', 'a calculated tag cannot have connection, address or initial');
        }
        if (t.access === 'readwrite') bad('access', 'a calculated tag is read-only');
        if (t.writeRole || t.confirm)
          bad(t.writeRole ? 'writeRole' : 'confirm', 'a calculated tag is read-only');
        try {
          calcSources.set(name, compileExpr(expression, opts.knownFunctions));
        } catch (e) {
          bad('expression', e instanceof Error ? e.message : String(e));
        }
        exprLoc.set(name, { file: rel(f), line: at('expression') });
      }
      const scaling = t.scaling as
        | { rawMin: number; rawMax: number; engMin: number; engMax: number; clamp?: boolean }
        | undefined;
      if (scaling) {
        if (conn === undefined) bad('scaling', 'scaling requires a connection');
        if (scaling.rawMin === scaling.rawMax) bad('scaling', 'rawMin and rawMax must differ');
        if (scaling.engMin === scaling.engMax) bad('scaling', 'engMin and engMax must differ');
        if (['bool', 'string'].includes(t.type as string))
          bad('scaling', `scaling is not applicable to type ${String(t.type)}`);
      }
      const db = t.deadband as { abs?: number; pct?: number } | undefined;
      if (db?.pct !== undefined && (range?.min === undefined || range?.max === undefined)) {
        bad('deadband', 'deadband.pct requires range.min and range.max');
      }
      let history: TagDef['history'];
      const h = t.history as
        boolean | { mode?: 'change' | 'interval'; every?: number | string } | undefined;
      if (h) {
        if (t.type === 'string') bad('history', 'history is not available for string tags');
        const mode = typeof h === 'object' ? (h.mode ?? 'change') : 'change';
        let everyMs = 1000;
        if (typeof h === 'object' && h.every !== undefined) everyMs = parseDuration(h.every);
        if (mode === 'interval' && typeof h === 'object' && h.every === undefined)
          bad('history', 'history.mode "interval" requires "every"');
        if (everyMs < 100) bad('history/every', 'history.every must be at least 100 ms');
        history = { mode, everyMs };
      }
      tags.push({
        name,
        type: t.type as TagDef['type'],
        ...(conn !== undefined ? { connection: conn } : {}),
        ...(t.address ? { address: t.address as string } : {}),
        ...(t.unit ? { unit: t.unit as string } : {}),
        ...(t.description ? { description: t.description as string } : {}),
        access: (t.access as 'read' | 'readwrite' | undefined) ?? 'read',
        ...(t.writeRole ? { writeRole: t.writeRole as TagDef['writeRole'] } : {}),
        ...(t.confirm === true ? { confirm: true } : {}),
        scanMs,
        ...(range?.min !== undefined ? { min: range.min } : {}),
        ...(range?.max !== undefined ? { max: range.max } : {}),
        groups: (t.groups as string[] | undefined) ?? [],
        ...(t.initial !== undefined ? { initial: t.initial as TagDef['initial'] } : {}),
        ...(scaling ? { scaling: { ...scaling, clamp: scaling.clamp ?? false } } : {}),
        ...(db?.abs !== undefined ? { deadbandAbs: db.abs } : {}),
        ...(db?.pct !== undefined ? { deadbandPct: db.pct } : {}),
        ...(expression !== undefined ? { expression } : {}),
        ...(history ? { history } : {}),
      });
    });
  }

  // Calculated tags: references must exist and must not form a cycle.
  for (const [name, c] of calcSources) {
    const loc = exprLoc.get(name) as { file: string; line?: number | undefined };
    for (const r of c.refs) {
      if (!tagFile.has(r)) {
        issues.push({
          ...loc,
          path: `expression of ${name}`,
          message: `unknown tag "${r}" in expression`,
        });
      }
    }
  }
  const cycle = findCalcCycle(new Map([...calcSources].map(([n, c]) => [n, c.refs])));
  if (cycle) {
    const loc = exprLoc.get(cycle[0] as string) as { file: string; line?: number | undefined };
    issues.push({
      ...loc,
      path: `expression of ${cycle[0]}`,
      message: `circular reference: ${cycle.join(' → ')}`,
    });
  }

  // Alarms
  const alarms: AlarmDef[] = [];
  const alarmFile = new Map<string, string>();
  for (const f of listFiles(path.join(root, 'alarms'), ['.yaml', '.yml', '.json'])) {
    const p = parseFile(f, rel(f), issues);
    if (!p || !validate('alarms', p, rel(f), issues)) continue;
    const raw = (p.data as { alarms: Array<Record<string, unknown>> }).alarms;
    raw.forEach((a, i) => {
      const ptr = `/alarms/${i}`;
      const bad = (sub: string, message: string) =>
        issues.push({
          file: rel(f),
          line: lineOf(p.doc, p.lc, `${ptr}/${sub}`),
          path: `${ptr}/${sub}`,
          message,
        });
      const name = a.name as string;
      const type = a.type as AlarmDef['type'];
      if (alarmFile.has(name)) {
        bad('name', `duplicate alarm "${name}" (also in ${alarmFile.get(name)})`);
        return;
      }
      alarmFile.set(name, rel(f));
      const tag = a.tag as string | undefined;
      if (type !== 'expression') {
        if (!tag) bad('type', `alarm type "${type}" requires "tag"`);
        else if (!tagFile.has(tag)) bad('tag', `unknown tag "${tag}"`);
      }
      const needs = (k: string, ok: boolean) =>
        ok || bad(k, `alarm type "${type}" requires "${k}"`);
      if (type === 'limit') {
        needs('condition', a.condition === 'high' || a.condition === 'low');
        needs('limit', typeof a.limit === 'number');
      } else if (type === 'deviation') {
        needs('condition', ['above', 'below', 'either'].includes(a.condition as string));
        needs('limit', typeof a.limit === 'number');
        needs('setpoint', a.setpoint !== undefined);
        if (typeof a.setpoint === 'string' && !tagFile.has(a.setpoint))
          bad('setpoint', `unknown tag "${a.setpoint}"`);
      } else if (type === 'rate') {
        needs('condition', ['rising', 'falling', 'either'].includes(a.condition as string));
        needs('limit', typeof a.limit === 'number');
        needs('per', a.per !== undefined);
      } else if (type === 'state') {
        needs('when', a.when !== undefined);
      } else if (type === 'expression') {
        needs('expression', typeof a.expression === 'string');
        if (typeof a.expression === 'string') {
          try {
            for (const r of compileExpr(a.expression, opts.knownFunctions).refs) {
              if (!tagFile.has(r)) bad('expression', `unknown tag "${r}" in expression`);
            }
          } catch (e) {
            bad('expression', e instanceof Error ? e.message : String(e));
          }
        }
      }
      const dur = (k: string, dflt: number) =>
        a[k] === undefined ? dflt : parseDuration(a[k] as number | string);
      alarms.push({
        name,
        ...(a.description ? { description: a.description as string } : {}),
        type,
        ...(tag ? { tag } : {}),
        priority: (a.priority as AlarmDef['priority'] | undefined) ?? 'medium',
        ...(a.group ? { group: a.group as string } : {}),
        enabled: (a.enabled as boolean | undefined) ?? true,
        onDelayMs: dur('onDelay', 0),
        offDelayMs: dur('offDelay', 0),
        ackRequired: (a.ackRequired as boolean | undefined) ?? true,
        ...(a.condition ? { condition: a.condition as string } : {}),
        ...(a.limit !== undefined ? { limit: a.limit as number } : {}),
        hysteresis: (a.hysteresis as number | undefined) ?? 0,
        ...(a.when !== undefined ? { when: a.when as AlarmDef['when'] } : {}),
        ...(a.setpoint !== undefined ? { setpoint: a.setpoint as number | string } : {}),
        perMs: dur('per', 1000),
        windowMs: dur('window', 10_000),
        ...(a.expression ? { expression: a.expression as string } : {}),
        escalate: (
          (a.escalate as Array<{ after: number | string; target: string }> | undefined) ?? []
        ).map((e) => ({
          afterMs: parseDuration(e.after),
          target: e.target,
        })),
      });
    });
  }

  // Screens
  const screens: Screen[] = [];
  const screenNames = new Set<string>();
  const screenFiles: Record<string, string> = {};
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
    screenFiles[s.name] = f;
    s.widgets.forEach((w, i) => {
      const props = (w.props ?? {}) as { tag?: unknown; tags?: unknown };
      const bound: Array<[string, string]> = [];
      if (typeof props.tag === 'string') bound.push([props.tag, 'tag']);
      if (Array.isArray(props.tags)) {
        props.tags.forEach((n, k) => typeof n === 'string' && bound.push([n, `tags/${k}`]));
      }
      for (const [n, sub] of bound) {
        if (!tagFile.has(n)) {
          issues.push({
            file: rel(f),
            line: lineOf(p.doc, p.lc, `/widgets/${i}/props/${sub}`),
            path: `/widgets/${i}/props/${sub}`,
            message: `unknown tag "${n}"`,
          });
        }
      }
    });
    screens.push(s);
  }

  if (issues.length || !project) throw new ConfigError(issues);
  return { dir: root, project, connections, integrations, tags, alarms, screens, screenFiles };
}
