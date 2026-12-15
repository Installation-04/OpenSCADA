/**
 * Minimal SQL abstraction used by every store. Statements are written in the portable subset of
 * SQL (`?` placeholders, CAST, standard aggregates); an adapter translates what differs
 * (placeholders, DDL). SQLite is implemented here; PostgreSQL and others implement the same
 * interface later without touching the stores.
 */
export type SqlValue = string | number | bigint | null;
export type SqlRow = Record<string, SqlValue>;

export interface SqlExecutor {
  /** Executes a statement that returns no rows. */
  run(sql: string, params?: readonly SqlValue[]): Promise<{ changes: number }>;
  all<T = SqlRow>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  get<T = SqlRow>(sql: string, params?: readonly SqlValue[]): Promise<T | undefined>;
}

export interface SqlDatabase extends SqlExecutor {
  readonly dialect: 'sqlite' | 'postgres' | 'mysql' | 'mssql';
  /** Runs `fn` in a transaction: committed if it resolves, rolled back if it throws. */
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface Migration {
  /** Strictly increasing integer. Never edit or renumber a released migration. */
  id: number;
  name: string;
  up(db: SqlExecutor, dialect: SqlDatabase['dialect']): Promise<void>;
}

/**
 * Applies pending migrations in order, each in its own transaction, and records them in
 * `schema_migrations`. Refuses to run against a database created by a newer version.
 */
export async function migrate(
  db: SqlDatabase,
  migrations: readonly Migration[],
): Promise<number[]> {
  await db.run(
    db.dialect === 'mssql'
      ? "IF OBJECT_ID(N'schema_migrations', N'U') IS NULL CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name NVARCHAR(MAX) NOT NULL, applied_at BIGINT NOT NULL)"
      : 'CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at BIGINT NOT NULL)',
  );
  const done = new Set(
    (await db.all<{ id: number }>('SELECT id FROM schema_migrations')).map((r) => Number(r.id)),
  );
  const known = new Set(migrations.map((m) => m.id));
  const unknown = [...done].filter((id) => !known.has(id));
  if (unknown.length) {
    throw new Error(
      `The database was created by a newer OpenSCADA (unknown schema migration ${unknown.join(', ')}). ` +
        'Upgrade OpenSCADA or restore a compatible backup.',
    );
  }
  const applied: number[] = [];
  for (const m of [...migrations].sort((a, b) => a.id - b.id)) {
    if (done.has(m.id)) continue;
    await db.transaction(async (tx) => {
      await m.up(tx, db.dialect);
      await tx.run('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)', [
        m.id,
        m.name,
        Date.now(),
      ]);
    });
    applied.push(m.id);
  }
  return applied;
}
