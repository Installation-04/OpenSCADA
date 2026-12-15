import type { TagType, TagValue } from '@openscada/plugin-api';
import type { AlarmPriority, Screen } from '@openscada/protocol';
import type { Role } from './auth/roles.js';

export interface TagDef {
  name: string;
  type: TagType;
  connection?: string;
  address?: string;
  unit?: string;
  description?: string;
  access: 'read' | 'readwrite';
  /** Poll period in ms (connection tags only). */
  scanMs: number;
  min?: number;
  max?: number;
  groups: string[];
  initial?: TagValue;
  /** Raw → engineering linear scaling; `type` is then the raw wire type. */
  scaling?: Scaling;
  deadbandAbs?: number;
  /** Percentage of the range span (requires min and max). */
  deadbandPct?: number;
  /** Makes the tag calculated (see expression.ts). */
  expression?: string;
  /** Historization (see history.ts). Absent = not recorded. */
  history?: HistoryConfig;
  /** Minimum role allowed to write this tag (default `operator`). */
  writeRole?: Exclude<Role, 'viewer'>;
  /** Critical command: the server asks for an explicit second confirmation before writing. */
  confirm?: boolean;
}

export interface HistoryConfig {
  /** `change`: every published change; `interval`: a sample every `everyMs` (plus quality changes). */
  mode: 'change' | 'interval';
  everyMs: number;
}

export interface Scaling {
  rawMin: number;
  rawMax: number;
  engMin: number;
  engMax: number;
  clamp: boolean;
}

export type AlarmKind = 'limit' | 'state' | 'deviation' | 'rate' | 'quality' | 'expression';

export interface AlarmDef {
  name: string;
  description?: string;
  type: AlarmKind;
  tag?: string;
  priority: AlarmPriority;
  group?: string;
  enabled: boolean;
  onDelayMs: number;
  offDelayMs: number;
  ackRequired: boolean;
  /** limit: high|low · deviation: above|below|either · rate: rising|falling|either */
  condition?: string;
  limit?: number;
  hysteresis: number;
  when?: TagValue;
  /** deviation: constant or tag name */
  setpoint?: number | string;
  /** rate: change of `limit` per `perMs` over a sliding `windowMs` */
  perMs: number;
  windowMs: number;
  expression?: string;
  escalate: Array<{ afterMs: number; target: string }>;
}

export interface ConnectionDef {
  name: string;
  driver: string;
  enabled: boolean;
  description?: string;
  /** `worker` isolates the driver in a worker thread; absent = the driver's default. */
  isolation?: 'worker' | 'inline';
  options: Record<string, unknown>;
}

export interface IntegrationDef {
  name: string;
  type: string;
  enabled: boolean;
  description?: string;
  options: Record<string, unknown>;
}

export interface ProjectDef {
  name: string;
  description?: string;
  server: {
    host: string;
    port: number;
    tls?: TlsConfig;
    trustProxy?: boolean | string | string[];
    /** Prometheus endpoint; absent = no /metrics. */
    metrics?: { tokenEnv?: string };
  };
  auth: AuthConfig;
  plugins: string[];
  /** Persistence; absent = everything in memory (nothing survives a restart). */
  storage?: StorageConfig;
}

export interface TlsConfig {
  /** PEM files, relative to the project directory unless absolute. */
  certFile: string;
  keyFile: string;
}

/** An external identity provider declared in `auth.providers`. */
export interface AuthProviderDef {
  name: string;
  type: string;
  label?: string;
  options: Record<string, unknown>;
  roleMap: Partial<Record<Role, string[]>>;
  defaultRole?: Role;
}

export interface AuthConfig {
  /** `none`: no login (writes only on a loopback bind). `local`: users from `usersFile`. */
  mode: 'none' | 'local';
  /** Relative to the project directory unless absolute. Holds password hashes: keep it out of git. */
  usersFile: string;
  sessionIdleMs: number;
  sessionMaxMs: number;
  /** When true, unauthenticated visitors can read (viewer) but not act. */
  allowAnonymousRead: boolean;
  /** Mark the session cookie `Secure` even without `server.tls` (TLS terminated by a proxy). */
  secureCookies: boolean;
  /** Allow `local` mode on a non-loopback address without TLS (not recommended). */
  allowInsecureHttp: boolean;
  /** External identity providers (LDAP, OIDC…); local users keep working. */
  providers: AuthProviderDef[];
}

/** Connection settings of the PostgreSQL storage (secrets only through environment variables). */
export interface PostgresConfig {
  host: string;
  port: number;
  database: string;
  user?: string;
  /** Name of the environment variable that holds the password. */
  passwordEnv?: string;
  /** Name of an environment variable holding a full connection URL (replaces host/port/user/password). */
  urlEnv?: string;
  ssl: 'disable' | 'require' | 'verify-full';
  /** CA bundle (PEM) for `ssl: verify-full`, relative to the project directory unless absolute. */
  caFile?: string;
  /** Schema that holds the tables (created if missing). */
  schema: string;
  poolSize: number;
  /** Turn the history table into a TimescaleDB hypertable (the extension must be installed). */
  timescale: boolean;
}

/** Connection settings of the MariaDB / MySQL storage (secrets only through environment variables). */
export interface MysqlConfig {
  host: string;
  port: number;
  /** The database must exist; the tables are created in it. */
  database: string;
  user?: string;
  /** Name of the environment variable that holds the password. */
  passwordEnv?: string;
  /** Name of an environment variable holding a full `mysql://` URL (replaces host/port/database/user/password). */
  urlEnv?: string;
  ssl: 'disable' | 'require' | 'verify-full';
  /** CA bundle (PEM) for `ssl: verify-full`, relative to the project directory unless absolute. */
  caFile?: string;
  poolSize: number;
}

/** Connection settings of the SQL Server storage (secrets only through environment variables). */
export interface MssqlConfig {
  host: string;
  port: number;
  /** The database must exist; the tables are created in it. */
  database: string;
  user?: string;
  /** Name of the environment variable that holds the password. */
  passwordEnv?: string;
  /** Name of an environment variable holding a full `mssql://` URL (replaces host/port/database/user/password). */
  urlEnv?: string;
  /** `disable`: no TLS; `require`: TLS, certificate not checked; `verify-full`: TLS and certificate check. */
  ssl: 'disable' | 'require' | 'verify-full';
  /** CA bundle (PEM) for `ssl: verify-full`, relative to the project directory unless absolute. */
  caFile?: string;
  poolSize: number;
}

export interface StorageConfig {
  driver: 'sqlite' | 'postgres' | 'mysql' | 'mssql';
  /** SQLite database file, relative to the project directory unless absolute. */
  path: string;
  /** Present when `driver` is `postgres`. */
  postgres?: PostgresConfig;
  /** Present when `driver` is `mysql` (MariaDB or MySQL). */
  mysql?: MysqlConfig;
  /** Present when `driver` is `mssql` (SQL Server). */
  mssql?: MssqlConfig;
  retention: {
    /** ms; 0 = keep forever */
    historyMs: number;
    journalMs: number;
    /** Audit trail retention; 0 = forever. */
    auditMs: number;
  };
}

export interface LoadedProject {
  dir: string;
  project: ProjectDef;
  connections: ConnectionDef[];
  integrations: IntegrationDef[];
  tags: TagDef[];
  alarms: AlarmDef[];
  screens: Screen[];
  /** Absolute path of the file each screen was loaded from, by screen name. */
  screenFiles: Record<string, string>;
}

export interface ConfigIssue {
  file: string;
  /** 1-based line when it can be determined. */
  line?: number;
  /** JSON-pointer-like path inside the file. */
  path: string;
  message: string;
}

export class ConfigError extends Error {
  constructor(public readonly issues: ConfigIssue[]) {
    super(
      `Invalid configuration (${issues.length} issue${issues.length > 1 ? 's' : ''}):\n` +
        issues.map(formatIssue).join('\n'),
    );
    this.name = 'ConfigError';
  }
}

export function formatIssue(i: ConfigIssue): string {
  return `  ${i.file}${i.line ? ':' + i.line : ''} ${i.path || '/'}: ${i.message}`;
}
