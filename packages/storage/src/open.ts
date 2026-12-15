import { readFileSync } from 'node:fs';
import { resolveProjectPath } from '@openscada/core';
import type {
  MssqlConfig,
  MysqlConfig,
  PostgresConfig,
  Storage,
  StorageConfig,
  StorageFactory,
} from '@openscada/core';
import { MssqlDatabase } from './mssql.js';
import { MysqlDatabase } from './mysql.js';
import { PostgresDatabase } from './postgres.js';
import { SqliteDatabase } from './sqlite.js';
import { MIGRATIONS } from './schema.js';
import { migrate } from './sql.js';
import { SqlAlarmJournal, SqlAlarmStateStore, SqlAudit, SqlHistorian } from './stores.js';

export interface OpenedSqlite extends Storage {
  readonly db: SqliteDatabase;
  backup(dest: string): Promise<void>;
}

/** Opens (and migrates) a SQLite storage at `file`. */
export async function openSqliteStorage(
  file: string,
  opts: { synchronous?: 'normal' | 'full' } = {},
): Promise<OpenedSqlite> {
  const db = await SqliteDatabase.open({ file, ...opts });
  try {
    await migrate(db, MIGRATIONS);
  } catch (err) {
    await db.close();
    throw err;
  }
  const journal = new SqlAlarmJournal(db);
  const historian = new SqlHistorian(db);
  const alarmState = new SqlAlarmStateStore(db);
  const audit = new SqlAudit(db);
  return {
    db,
    driver: 'sqlite',
    location: file,
    journal,
    historian,
    alarmState,
    audit,
    backup: (dest) => db.backup(dest),
    async status() {
      return {
        sizeBytes: db.sizeBytes(),
        historyRows: await historian.count(),
        journalRows: await journal.count(),
      };
    },
    async prune(retention) {
      const now = Date.now();
      return {
        history: retention.historyMs > 0 ? await historian.prune(now - retention.historyMs) : 0,
        journal: retention.journalMs > 0 ? await journal.prune(now - retention.journalMs) : 0,
        audit: retention.auditMs > 0 ? await audit.prune(now - retention.auditMs) : 0,
      };
    },
    close: () => db.close(),
  };
}

export interface OpenedPostgres extends Storage {
  readonly db: PostgresDatabase;
  readonly timescale: boolean;
}

/** Connection settings of a project's PostgreSQL storage; the password comes from the environment. */
export function postgresOptionsFromConfig(
  cfg: PostgresConfig,
  projectDir: string,
  env: Record<string, string | undefined> = process.env,
  onError?: (e: Error) => void,
) {
  const need = (name: string, what: string) => {
    const v = env[name];
    if (v === undefined || v === '')
      throw new Error(`environment variable ${name} (${what}) is not set`);
    return v;
  };
  return {
    ...(cfg.urlEnv
      ? { url: need(cfg.urlEnv, 'urlEnv') }
      : {
          host: cfg.host,
          port: cfg.port,
          database: cfg.database,
          ...(cfg.user ? { user: cfg.user } : {}),
          ...(cfg.passwordEnv ? { password: need(cfg.passwordEnv, 'passwordEnv') } : {}),
        }),
    ssl: cfg.ssl,
    ...(cfg.caFile ? { ca: readFileSync(resolveProjectPath(projectDir, cfg.caFile), 'utf8') } : {}),
    schema: cfg.schema,
    poolSize: cfg.poolSize,
    ...(onError ? { onError } : {}),
  };
}

/** Lock key for "one server migrates the schema at a time" ("OSCD"). */
const MIGRATION_LOCK = 0x4f534344;

/** Opens (and migrates) a PostgreSQL storage; optionally makes `history` a TimescaleDB hypertable. */
export async function openPostgresStorage(
  opts: Parameters<typeof PostgresDatabase.open>[0],
  extra: { timescale?: boolean } = {},
): Promise<OpenedPostgres> {
  const db = await PostgresDatabase.open(opts);
  try {
    await db.withAdvisoryLock(MIGRATION_LOCK, async () => {
      await migrate(db, MIGRATIONS);
      if (extra.timescale) {
        try {
          await db.run('CREATE EXTENSION IF NOT EXISTS timescaledb SCHEMA public');
          // `time` is epoch milliseconds: one chunk per 7 days.
          await db.run(
            "SELECT create_hypertable('history', 'time', chunk_time_interval => 604800000, if_not_exists => TRUE, migrate_data => TRUE)",
          );
        } catch (err) {
          throw new Error(
            `TimescaleDB could not be enabled (is the extension installed and may this user create it?): ${(err as Error).message}`,
            { cause: err },
          );
        }
      }
    });
  } catch (err) {
    await db.close();
    throw err;
  }
  const journal = new SqlAlarmJournal(db);
  const historian = new SqlHistorian(db);
  const alarmState = new SqlAlarmStateStore(db);
  const audit = new SqlAudit(db);
  return {
    db,
    timescale: !!extra.timescale,
    driver: extra.timescale ? 'postgres+timescale' : 'postgres',
    location: db.description,
    journal,
    historian,
    alarmState,
    audit,
    async status() {
      return {
        sizeBytes: await db.sizeBytes(),
        historyRows: await historian.count(),
        journalRows: await journal.count(),
      };
    },
    async prune(retention) {
      const now = Date.now();
      return {
        history: retention.historyMs > 0 ? await historian.prune(now - retention.historyMs) : 0,
        journal: retention.journalMs > 0 ? await journal.prune(now - retention.journalMs) : 0,
        audit: retention.auditMs > 0 ? await audit.prune(now - retention.auditMs) : 0,
      };
    },
    close: () => db.close(),
  };
}

export interface OpenedMysql extends Storage {
  readonly db: MysqlDatabase;
}

/** Connection settings of a project's MariaDB/MySQL storage; the password comes from the environment. */
export function mysqlOptionsFromConfig(
  cfg: MysqlConfig,
  projectDir: string,
  env: Record<string, string | undefined> = process.env,
  onError?: (e: Error) => void,
) {
  const need = (name: string, what: string) => {
    const v = env[name];
    if (v === undefined || v === '')
      throw new Error(`environment variable ${name} (${what}) is not set`);
    return v;
  };
  return {
    ...(cfg.urlEnv
      ? { url: need(cfg.urlEnv, 'urlEnv') }
      : {
          host: cfg.host,
          port: cfg.port,
          database: cfg.database,
          ...(cfg.user ? { user: cfg.user } : {}),
          ...(cfg.passwordEnv ? { password: need(cfg.passwordEnv, 'passwordEnv') } : {}),
        }),
    ssl: cfg.ssl,
    ...(cfg.caFile ? { ca: readFileSync(resolveProjectPath(projectDir, cfg.caFile), 'utf8') } : {}),
    poolSize: cfg.poolSize,
    ...(onError ? { onError } : {}),
  };
}

/** Opens (and migrates) a MariaDB/MySQL storage. */
export async function openMysqlStorage(
  opts: Parameters<typeof MysqlDatabase.open>[0],
): Promise<OpenedMysql> {
  const db = await MysqlDatabase.open(opts);
  try {
    await db.withLock('openscada_migrate', () => migrate(db, MIGRATIONS));
  } catch (err) {
    await db.close();
    throw err;
  }
  const journal = new SqlAlarmJournal(db);
  const historian = new SqlHistorian(db);
  const alarmState = new SqlAlarmStateStore(db);
  const audit = new SqlAudit(db);
  return {
    db,
    driver: 'mysql',
    location: db.description,
    journal,
    historian,
    alarmState,
    audit,
    async status() {
      return {
        sizeBytes: await db.sizeBytes(),
        historyRows: await historian.count(),
        journalRows: await journal.count(),
      };
    },
    async prune(retention) {
      const now = Date.now();
      return {
        history: retention.historyMs > 0 ? await historian.prune(now - retention.historyMs) : 0,
        journal: retention.journalMs > 0 ? await journal.prune(now - retention.journalMs) : 0,
        audit: retention.auditMs > 0 ? await audit.prune(now - retention.auditMs) : 0,
      };
    },
    close: () => db.close(),
  };
}

export interface OpenedMssql extends Storage {
  readonly db: MssqlDatabase;
}

/** Connection settings of a project's SQL Server storage; the password comes from the environment. */
export function mssqlOptionsFromConfig(
  cfg: MssqlConfig,
  projectDir: string,
  env: Record<string, string | undefined> = process.env,
  onError?: (e: Error) => void,
) {
  const need = (name: string, what: string) => {
    const v = env[name];
    if (v === undefined || v === '')
      throw new Error(`environment variable ${name} (${what}) is not set`);
    return v;
  };
  return {
    ...(cfg.urlEnv
      ? { url: need(cfg.urlEnv, 'urlEnv') }
      : {
          host: cfg.host,
          port: cfg.port,
          database: cfg.database,
          ...(cfg.user ? { user: cfg.user } : {}),
          ...(cfg.passwordEnv ? { password: need(cfg.passwordEnv, 'passwordEnv') } : {}),
        }),
    ssl: cfg.ssl,
    ...(cfg.caFile ? { ca: readFileSync(resolveProjectPath(projectDir, cfg.caFile), 'utf8') } : {}),
    poolSize: cfg.poolSize,
    ...(onError ? { onError } : {}),
  };
}

/** Opens (and migrates) a SQL Server storage. */
export async function openMssqlStorage(
  opts: Parameters<typeof MssqlDatabase.open>[0],
): Promise<OpenedMssql> {
  const db = await MssqlDatabase.open(opts);
  try {
    await db.withLock('openscada_migrate', () => migrate(db, MIGRATIONS));
  } catch (err) {
    await db.close();
    throw err;
  }
  const journal = new SqlAlarmJournal(db);
  const historian = new SqlHistorian(db);
  const alarmState = new SqlAlarmStateStore(db);
  const audit = new SqlAudit(db);
  return {
    db,
    driver: 'mssql',
    location: db.description,
    journal,
    historian,
    alarmState,
    audit,
    async status() {
      return {
        sizeBytes: await db.sizeBytes(),
        historyRows: await historian.count(),
        journalRows: await journal.count(),
      };
    },
    async prune(retention) {
      const now = Date.now();
      return {
        history: retention.historyMs > 0 ? await historian.prune(now - retention.historyMs) : 0,
        journal: retention.journalMs > 0 ? await journal.prune(now - retention.journalMs) : 0,
        audit: retention.auditMs > 0 ? await audit.prune(now - retention.auditMs) : 0,
      };
    },
    close: () => db.close(),
  };
}

/** The factory the server and CLI give to `Runtime.create`. */
export const openStorage: StorageFactory = async (config, ctx) => {
  if (config.driver === 'postgres') {
    if (!config.postgres) throw new Error('storage.postgres is required for driver "postgres"');
    const s = await openPostgresStorage(
      postgresOptionsFromConfig(config.postgres, ctx.projectDir, process.env, (e) =>
        ctx.logger.warn('postgres connection error', { error: e.message }),
      ),
      { timescale: config.postgres.timescale },
    );
    ctx.logger.info('storage opened', { driver: s.driver, location: s.location });
    return s;
  }
  if (config.driver === 'mysql') {
    if (!config.mysql) throw new Error('storage.mysql is required for driver "mysql"');
    const s = await openMysqlStorage(
      mysqlOptionsFromConfig(config.mysql, ctx.projectDir, process.env, (e) =>
        ctx.logger.warn('mysql connection error', { error: e.message }),
      ),
    );
    ctx.logger.info('storage opened', { driver: s.driver, location: s.location });
    return s;
  }
  if (config.driver === 'mssql') {
    if (!config.mssql) throw new Error('storage.mssql is required for driver "mssql"');
    const s = await openMssqlStorage(
      mssqlOptionsFromConfig(config.mssql, ctx.projectDir, process.env, (e) =>
        ctx.logger.warn('mssql connection error', { error: e.message }),
      ),
    );
    ctx.logger.info('storage opened', { driver: s.driver, location: s.location });
    return s;
  }
  const file =
    config.path === ':memory:' ? ':memory:' : resolveProjectPath(ctx.projectDir, config.path);
  const s = await openSqliteStorage(file);
  ctx.logger.info('storage opened', { driver: 'sqlite', file });
  return s;
};

/** Opens the storage described by a project's `storage` section (used by the CLI tools). */
export async function openConfiguredStorage(
  config: StorageConfig,
  projectDir: string,
): Promise<OpenedSqlite | OpenedPostgres | OpenedMysql | OpenedMssql> {
  if (config.driver === 'mssql') {
    if (!config.mssql) throw new Error('storage.mssql is required for driver "mssql"');
    return openMssqlStorage(mssqlOptionsFromConfig(config.mssql, projectDir));
  }
  if (config.driver === 'mysql') {
    if (!config.mysql) throw new Error('storage.mysql is required for driver "mysql"');
    return openMysqlStorage(mysqlOptionsFromConfig(config.mysql, projectDir));
  }
  if (config.driver === 'postgres') {
    if (!config.postgres) throw new Error('storage.postgres is required for driver "postgres"');
    return openPostgresStorage(postgresOptionsFromConfig(config.postgres, projectDir), {
      timescale: config.postgres.timescale,
    });
  }
  return openSqliteStorage(resolveProjectPath(projectDir, config.path));
}
