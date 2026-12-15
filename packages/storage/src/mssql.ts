import sql from 'mssql';
import type { SqlDatabase, SqlExecutor, SqlRow, SqlValue } from './sql.js';

export interface MssqlOptions {
  /** Full connection URL (`mssql://user:password@host:1433/database`); replaces the fields below. */
  url?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  /** `disable`: no TLS; `require`: TLS without checking the certificate; `verify-full`: TLS and certificate check. */
  ssl?: 'disable' | 'require' | 'verify-full';
  /** PEM text of the CA that signed the server certificate. */
  ca?: string;
  poolSize?: number;
  connectTimeoutMs?: number;
  /** Called for errors on idle connections (the pool recovers by itself). */
  onError?: (err: Error) => void;
}

/**
 * `?` placeholders (the portable form used by the stores) → `@p0, @p1…`, and a trailing
 * `LIMIT n` / `LIMIT ?` → `OFFSET 0 ROWS FETCH NEXT n ROWS ONLY` (T-SQL has no LIMIT; every
 * statement the stores send with a LIMIT has an ORDER BY, which FETCH requires).
 */
export function toMssql(statement: string): string {
  const s = statement.replace(/\s+LIMIT\s+(\?|\d+)\s*$/i, ' OFFSET 0 ROWS FETCH NEXT $1 ROWS ONLY');
  let n = 0;
  let inString = false;
  let out = '';
  for (const ch of s) {
    if (ch === "'") inString = !inString;
    out += ch === '?' && !inString ? `@p${n++}` : ch;
  }
  return out;
}

function typed(v: SqlValue): {
  type: sql.ISqlTypeFactoryWithNoParams | sql.ISqlType;
  value: unknown;
} {
  if (v === null) return { type: sql.NVarChar(4000), value: null };
  if (typeof v === 'string')
    return { type: sql.NVarChar(v.length > 4000 ? sql.MAX : 4000), value: v };
  if (typeof v === 'bigint') return { type: sql.BigInt, value: v };
  if (Number.isInteger(v))
    return Math.abs(v) <= 2_147_483_647
      ? { type: sql.Int, value: v }
      : { type: sql.BigInt, value: v };
  return { type: sql.Float, value: v };
}

type Requester = () => sql.Request;

/**
 * SQL Server adapter (`mssql` over `tedious`, pure JavaScript). BIGINT columns come back as JS
 * numbers (epoch ms and counts fit in 2^53). Unlike MySQL/MariaDB, DDL is transactional here, so a
 * migration is atomic.
 */
export class MssqlDatabase implements SqlDatabase {
  readonly dialect = 'mssql' as const;
  private closed = false;

  private constructor(
    private readonly pool: sql.ConnectionPool,
    readonly description: string,
    private readonly lockPool: () => Promise<sql.ConnectionPool>,
  ) {}

  static config(o: MssqlOptions, poolSize: number): sql.config {
    let host = o.host ?? 'localhost';
    let port = o.port ?? 1433;
    let database = o.database;
    let user = o.user;
    let password = o.password;
    if (o.url) {
      const u = new URL(o.url);
      host = decodeURIComponent(u.hostname);
      if (u.port) port = Number(u.port);
      database = decodeURIComponent(u.pathname.replace(/^\//, '')) || undefined;
      if (u.username) user = decodeURIComponent(u.username);
      if (u.password) password = decodeURIComponent(u.password);
    }
    const ssl = o.ssl ?? 'disable';
    return {
      server: host,
      port,
      ...(database ? { database } : {}),
      ...(user ? { user } : {}),
      ...(password !== undefined ? { password } : {}),
      connectionTimeout: o.connectTimeoutMs ?? 5000,
      requestTimeout: 30_000,
      pool: { max: poolSize, min: 0, idleTimeoutMillis: 30_000 },
      options: {
        encrypt: ssl !== 'disable',
        trustServerCertificate: ssl !== 'verify-full',
        ...(ssl === 'verify-full' && o.ca ? { cryptoCredentialsDetails: { ca: o.ca } } : {}),
      },
    };
  }

  static async open(o: MssqlOptions): Promise<MssqlDatabase> {
    const cfg = MssqlDatabase.config(o, o.poolSize ?? 4);
    const where = o.url
      ? 'mssql (url from environment)'
      : `${cfg.server}:${cfg.port}/${cfg.database ?? ''}`;
    const pool = new sql.ConnectionPool(cfg);
    pool.on('error', (err: Error) => o.onError?.(err));
    try {
      await pool.connect();
      await pool.request().query('SELECT 1 AS ok');
    } catch (err) {
      await pool.close().catch(() => undefined);
      throw new Error(`Cannot connect to SQL Server at ${where}: ${(err as Error).message}`, {
        cause: err,
      });
    }
    // the migration lock lives on a connection of its own: it must not take the only pooled one
    const lockPool = async () => {
      const p = new sql.ConnectionPool(MssqlDatabase.config(o, 1));
      p.on('error', (err: Error) => o.onError?.(err));
      await p.connect();
      return p;
    };
    return new MssqlDatabase(pool, where, lockPool);
  }

  private executor(request: Requester): SqlExecutor {
    const exec = async (statement: string, params?: readonly SqlValue[]) => {
      const req = request();
      (params ?? []).forEach((v, i) => {
        const t = typed(v);
        req.input(`p${i}`, t.type as sql.ISqlType, t.value);
      });
      return req.query(toMssql(statement));
    };
    const rows = <T>(r: sql.IResult<unknown>): T[] => {
      const set = (r.recordset ?? []) as unknown as SqlRow[];
      const cols = (
        r.recordset as unknown as { columns?: Record<string, { type: unknown }> } | undefined
      )?.columns;
      const big = Object.keys(cols ?? {}).filter((c) => cols![c]!.type === sql.BigInt);
      if (big.length)
        for (const row of set)
          for (const c of big) if (typeof row[c] === 'string') row[c] = Number(row[c]);
      return set as unknown as T[];
    };
    return {
      run: async (statement, params) => {
        const r = await exec(statement, params);
        return { changes: r.rowsAffected.reduce((a, b) => a + b, 0) };
      },
      all: async <T = SqlRow>(statement: string, params?: readonly SqlValue[]) =>
        rows<T>(await exec(statement, params)),
      get: async <T = SqlRow>(statement: string, params?: readonly SqlValue[]) =>
        rows<T>(await exec(statement, params))[0],
    };
  }

  run: SqlDatabase['run'] = (statement, params) =>
    this.executor(() => this.pool.request()).run(statement, params);
  all: SqlDatabase['all'] = (statement, params) =>
    this.executor(() => this.pool.request()).all(statement, params);
  get: SqlDatabase['get'] = (statement, params) =>
    this.executor(() => this.pool.request()).get(statement, params);

  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const tx = new sql.Transaction(this.pool);
    await tx.begin();
    try {
      const out = await fn(this.executor(() => new sql.Request(tx)));
      await tx.commit();
      return out;
    } catch (err) {
      await tx.rollback().catch(() => undefined);
      throw err;
    }
  }

  /** Runs `fn` while holding a named application lock (`sp_getapplock`): one migrating server at a time. */
  async withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const p = await this.lockPool(); // one connection: the session-owned lock stays with it
    try {
      const r = await p
        .request()
        .input('res', sql.NVarChar(255), name)
        .query(
          "DECLARE @r INT; EXEC @r = sp_getapplock @Resource = @res, @LockMode = 'Exclusive', @LockOwner = 'Session', @LockTimeout = 60000; SELECT @r AS r",
        );
      if (Number((r.recordset[0] as { r: number } | undefined)?.r ?? -1) < 0)
        throw new Error('could not get the schema migration lock within 60 s');
      try {
        return await fn();
      } finally {
        await p
          .request()
          .input('res', sql.NVarChar(255), name)
          .query("EXEC sp_releaseapplock @Resource = @res, @LockOwner = 'Session'")
          .catch(() => undefined);
      }
    } finally {
      await p.close().catch(() => undefined);
    }
  }

  /** Allocated size of the database files (data and log are counted separately by SQL Server; this is the data file). */
  async sizeBytes(): Promise<number> {
    const r = await this.get<{ n: number | string | null }>(
      'SELECT SUM(CAST(size AS BIGINT)) * 8192 AS n FROM sys.database_files WHERE type = 0',
    );
    return Number(r?.n ?? 0);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pool.close();
  }
}
