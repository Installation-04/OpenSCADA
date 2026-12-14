import { statSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { SqlDatabase, SqlExecutor, SqlRow, SqlValue } from './sql.js';

type SqliteModule = typeof NodeSqlite;

/** `node:sqlite` is stable enough for us but still prints an ExperimentalWarning on load. */
async function loadSqlite(): Promise<SqliteModule> {
  const original = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === 'string' ? warning : warning.message;
    if (/SQLite/i.test(text)) return;
    return (original as (...a: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return await import('node:sqlite');
  } finally {
    process.emitWarning = original;
  }
}

export interface SqliteOptions {
  /** `:memory:` for a throw-away database. */
  file: string;
  /** Default `normal`: safe against application crashes; the last commits can be lost on power failure. */
  synchronous?: 'normal' | 'full';
  busyTimeoutMs?: number;
}

/**
 * SQLite adapter on Node's built-in `node:sqlite` (no native add-on to compile or ship, which
 * keeps the Windows and arm64 builds simple). WAL mode: readers never block the writer.
 * Operations are serialised through a queue so a transaction never interleaves with other work.
 */
export class SqliteDatabase implements SqlDatabase {
  readonly dialect = 'sqlite' as const;
  private readonly cache = new Map<string, StatementSync>();
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;

  private constructor(
    private readonly db: DatabaseSync,
    readonly file: string,
  ) {}

  static async open(opts: SqliteOptions): Promise<SqliteDatabase> {
    const mod = await loadSqlite();
    if (opts.file !== ':memory:')
      mkdirSync(path.dirname(path.resolve(opts.file)), { recursive: true });
    const db = new mod.DatabaseSync(opts.file);
    const self = new SqliteDatabase(db, opts.file);
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(opts.busyTimeoutMs ?? 5000))}`);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(`PRAGMA synchronous = ${opts.synchronous === 'full' ? 'FULL' : 'NORMAL'}`);
    db.exec('PRAGMA foreign_keys = ON');
    return self;
  }

  private stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) {
      if (this.cache.size > 200) this.cache.clear();
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  private queue<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Database is closed'));
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private exec(): SqlExecutor {
    const bind = (p?: readonly SqlValue[]) => (p ?? []) as SqlValue[];
    return {
      run: async (sql, params) => {
        const r = this.stmt(sql).run(...bind(params));
        return { changes: Number(r.changes) };
      },
      all: async <T = SqlRow>(sql: string, params?: readonly SqlValue[]) =>
        this.stmt(sql).all(...bind(params)) as T[],
      get: async <T = SqlRow>(sql: string, params?: readonly SqlValue[]) =>
        this.stmt(sql).get(...bind(params)) as T | undefined,
    };
  }

  run: SqlDatabase['run'] = (sql, params) => this.queue(() => this.exec().run(sql, params));
  all: SqlDatabase['all'] = (sql, params) =>
    this.queue(() => this.exec().all(sql, params)) as never;
  get: SqlDatabase['get'] = (sql, params) =>
    this.queue(() => this.exec().get(sql, params)) as never;

  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return this.queue(async () => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const out = await fn(this.exec());
        this.db.exec('COMMIT');
        return out;
      } catch (err) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          /* already rolled back by SQLite */
        }
        throw err;
      }
    });
  }

  /** Consistent online copy (`VACUUM INTO`); fails if `dest` already exists. */
  backup(dest: string): Promise<void> {
    return this.queue(() => {
      mkdirSync(path.dirname(path.resolve(dest)), { recursive: true });
      this.db.prepare('VACUUM INTO ?').run(path.resolve(dest));
    });
  }

  /** Size of the database file plus its WAL, in bytes (0 for in-memory databases). */
  sizeBytes(): number {
    if (this.file === ':memory:') return 0;
    let n = 0;
    for (const f of [this.file, `${this.file}-wal`]) {
      try {
        n += statSync(f).size;
      } catch {
        /* file may not exist yet */
      }
    }
    return n;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    await this.tail.catch(() => undefined);
    this.closed = true;
    this.cache.clear();
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      /* best effort */
    }
    this.db.close();
  }
}
