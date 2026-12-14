import pg from 'pg';
import type { SqlDatabase, SqlExecutor, SqlRow, SqlValue } from './sql.js';

export interface PostgresOptions {
  /** Full connection URL; replaces host/port/database/user/password. */
  url?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: 'disable' | 'require' | 'verify-full';
  /** PEM text of the CA that signed the server certificate. */
  ca?: string;
  schema?: string;
  poolSize?: number;
  connectTimeoutMs?: number;
  /** Called for errors on idle connections (the pool recovers by itself). */
  onError?: (err: Error) => void;
}

/** `?` placeholders (the portable form used by the stores) → `$1, $2…`. */
export function toPgPlaceholders(sql: string): string {
  let n = 0;
  let inString = false;
  let out = '';
  for (const ch of sql) {
    if (ch === "'") inString = !inString;
    out += ch === '?' && !inString ? `$${++n}` : ch;
  }
  return out;
}

const quoteIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** PostgreSQL adapter (`pg`): BIGINT comes back as a JS number, one pooled connection per transaction. */
export class PostgresDatabase implements SqlDatabase {
  readonly dialect = 'postgres' as const;
  private closed = false;

  private constructor(
    private readonly pool: pg.Pool,
    readonly description: string,
  ) {}

  static async open(o: PostgresOptions): Promise<PostgresDatabase> {
    const schema = o.schema ?? 'public';
    const base: pg.PoolConfig = {
      ...(o.url
        ? { connectionString: o.url }
        : {
            host: o.host ?? 'localhost',
            port: o.port ?? 5432,
            ...(o.database ? { database: o.database } : {}),
            ...(o.user ? { user: o.user } : {}),
            ...(o.password !== undefined ? { password: o.password } : {}),
          }),
      ...(o.ssl === 'require'
        ? { ssl: { rejectUnauthorized: false } }
        : o.ssl === 'verify-full'
          ? { ssl: { rejectUnauthorized: true, ...(o.ca ? { ca: o.ca } : {}) } }
          : {}),
      max: o.poolSize ?? 4,
      connectionTimeoutMillis: o.connectTimeoutMs ?? 5000,
      idleTimeoutMillis: 30_000,
      types: {
        getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
          oid === 20 // int8 → number (epoch ms and counts fit in 2^53)
            ? (v: string) => Number(v)
            : pg.types.getTypeParser(oid, format as 'text')) as never,
      },
    };
    if (schema !== 'public') {
      const boot = new pg.Pool({ ...base, max: 1 });
      try {
        await boot
          .query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)}`)
          .catch((e: { code?: string }) => {
            // two servers creating the same schema at once: the loser gets a unique violation
            if (e.code !== '23505' && e.code !== '42P06') throw e;
          });
      } finally {
        await boot.end();
      }
    }
    const pool = new pg.Pool({ ...base, options: `-c search_path=${schema},public` });
    pool.on('error', (err) => o.onError?.(err));
    const where = o.url
      ? 'postgres (url from environment)'
      : `${o.host ?? 'localhost'}:${o.port ?? 5432}/${o.database ?? ''}`;
    const db = new PostgresDatabase(pool, where);
    try {
      await pool.query('SELECT 1');
    } catch (err) {
      await pool.end().catch(() => undefined);
      throw new Error(`Cannot connect to PostgreSQL at ${where}: ${(err as Error).message}`, {
        cause: err,
      });
    }
    return db;
  }

  private executor(c: pg.Pool | pg.PoolClient): SqlExecutor {
    const q = (sql: string, params?: readonly SqlValue[]) =>
      c.query(toPgPlaceholders(sql), params as unknown[] | undefined);
    return {
      run: async (sql, params) => ({ changes: (await q(sql, params)).rowCount ?? 0 }),
      all: async <T = SqlRow>(sql: string, params?: readonly SqlValue[]) =>
        (await q(sql, params)).rows as T[],
      get: async <T = SqlRow>(sql: string, params?: readonly SqlValue[]) =>
        (await q(sql, params)).rows[0] as T | undefined,
    };
  }

  run: SqlDatabase['run'] = (sql, params) => this.executor(this.pool).run(sql, params);
  all: SqlDatabase['all'] = (sql, params) => this.executor(this.pool).all(sql, params);
  get: SqlDatabase['get'] = (sql, params) => this.executor(this.pool).get(sql, params);

  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(this.executor(client));
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** Runs `fn` while holding a session-level advisory lock (one migrating server at a time). */
  async withAdvisoryLock<T>(key: number, fn: () => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [key]);
      try {
        return await fn();
      } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [key]).catch(() => undefined);
      }
    } finally {
      client.release();
    }
  }

  async sizeBytes(): Promise<number> {
    const r = await this.get<{ n: number }>('SELECT pg_database_size(current_database()) AS n');
    return Number(r?.n ?? 0);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pool.end();
  }
}
