import mysql from 'mysql2/promise';
import type { SqlDatabase, SqlExecutor, SqlRow, SqlValue } from './sql.js';

export interface MysqlOptions {
  /** Full connection URL (`mysql://user:password@host:3306/database`); replaces the fields below. */
  url?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: 'disable' | 'require' | 'verify-full';
  /** PEM text of the CA that signed the server certificate. */
  ca?: string;
  poolSize?: number;
  connectTimeoutMs?: number;
  /** Called for errors on idle connections (the pool recovers by itself). */
  onError?: (err: Error) => void;
}

/**
 * MariaDB / MySQL adapter (`mysql2`). Statements use the portable `?` form; the driver substitutes
 * values client-side (`query`, with proper escaping), so `LIMIT ?` works. BIGINT comes back as a JS
 * number, one pooled connection per transaction. Note: DDL commits implicitly in MySQL/MariaDB, so a
 * migration is not atomic here (the migration statements are written to be re-runnable).
 */
export class MysqlDatabase implements SqlDatabase {
  readonly dialect = 'mysql' as const;
  private closed = false;

  private constructor(
    private readonly pool: mysql.Pool,
    readonly description: string,
    private readonly connect: () => Promise<mysql.Connection>,
  ) {}

  static async open(o: MysqlOptions): Promise<MysqlDatabase> {
    const common = {
      connectionLimit: o.poolSize ?? 4,
      connectTimeout: o.connectTimeoutMs ?? 5000,
      supportBigNumbers: true,
      bigNumberStrings: false, // epoch ms and counts fit in 2^53
      charset: 'utf8mb4',
      timezone: 'Z',
      ...(o.ssl === 'require'
        ? { ssl: { rejectUnauthorized: false } }
        : o.ssl === 'verify-full'
          ? { ssl: { rejectUnauthorized: true, ...(o.ca ? { ca: o.ca } : {}) } }
          : {}),
    };
    const pool = o.url
      ? mysql.createPool({ uri: o.url, ...common })
      : mysql.createPool({
          host: o.host ?? 'localhost',
          port: o.port ?? 3306,
          ...(o.database ? { database: o.database } : {}),
          ...(o.user ? { user: o.user } : {}),
          ...(o.password !== undefined ? { password: o.password } : {}),
          ...common,
        });
    const where = o.url
      ? 'mysql (url from environment)'
      : `${o.host ?? 'localhost'}:${o.port ?? 3306}/${o.database ?? ''}`;
    // the migration lock lives on a connection of its own: it must not take the only pooled one
    const connect = () =>
      o.url
        ? mysql.createConnection({ uri: o.url, ...common })
        : mysql.createConnection({
            host: o.host ?? 'localhost',
            port: o.port ?? 3306,
            ...(o.database ? { database: o.database } : {}),
            ...(o.user ? { user: o.user } : {}),
            ...(o.password !== undefined ? { password: o.password } : {}),
            ...common,
          });
    const db = new MysqlDatabase(pool, where, connect);
    try {
      await pool.query('SELECT 1');
    } catch (err) {
      await pool.end().catch(() => undefined);
      throw new Error(`Cannot connect to MariaDB/MySQL at ${where}: ${(err as Error).message}`, {
        cause: err,
      });
    }
    // idle-connection errors surface on the underlying pool
    (pool.pool as unknown as { on(e: string, f: (err: Error) => void): void }).on('error', (err) =>
      o.onError?.(err),
    );
    return db;
  }

  private executor(c: mysql.Pool | mysql.PoolConnection): SqlExecutor {
    const q = async (sql: string, params?: readonly SqlValue[]) =>
      (await c.query(sql, params as unknown[] | undefined))[0];
    return {
      run: async (sql, params) => {
        const r = (await q(sql, params)) as mysql.ResultSetHeader;
        return { changes: r.affectedRows ?? 0 };
      },
      all: async <T = SqlRow>(sql: string, params?: readonly SqlValue[]) =>
        (await q(sql, params)) as unknown as T[],
      get: async <T = SqlRow>(sql: string, params?: readonly SqlValue[]) =>
        ((await q(sql, params)) as unknown as T[])[0],
    };
  }

  run: SqlDatabase['run'] = (sql, params) => this.executor(this.pool).run(sql, params);
  all: SqlDatabase['all'] = (sql, params) => this.executor(this.pool).all(sql, params);
  get: SqlDatabase['get'] = (sql, params) => this.executor(this.pool).get(sql, params);

  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const out = await fn(this.executor(conn));
      await conn.commit();
      return out;
    } catch (err) {
      await conn.rollback().catch(() => undefined);
      throw err;
    } finally {
      conn.release();
    }
  }

  /** Runs `fn` while holding a named lock (`GET_LOCK`): one migrating server at a time. */
  async withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const conn = await this.connect();
    try {
      const [rows] = await conn.query('SELECT GET_LOCK(?, 60) AS ok', [name]);
      if (Number((rows as Array<{ ok: number | null }>)[0]?.ok) !== 1)
        throw new Error('could not get the schema migration lock within 60 s');
      try {
        return await fn();
      } finally {
        await conn.query('SELECT RELEASE_LOCK(?)', [name]).catch(() => undefined);
      }
    } finally {
      await conn.end().catch(() => undefined);
    }
  }

  async sizeBytes(): Promise<number> {
    const r = await this.get<{ n: number | string | null }>(
      'SELECT SUM(data_length + index_length) AS n FROM information_schema.tables WHERE table_schema = DATABASE()',
    );
    return Number(r?.n ?? 0);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pool.end();
  }
}
