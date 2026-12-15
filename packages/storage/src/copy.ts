import type { SqlDatabase, SqlExecutor, SqlRow, SqlValue } from './sql.js';

export interface CopyOptions {
  /** Rows per transaction (default 5000). */
  batchSize?: number;
  /** Count only: nothing is written to the destination. */
  dryRun?: boolean;
  onProgress?: (table: string, copied: number, total: number) => void;
}

export interface TableReport {
  table: string;
  /** Rows in the source. */
  source: number;
  /** Rows already in the destination before the run (resumed work or an unrelated database). */
  destBefore: number;
  /** Rows written by this run. */
  copied: number;
  /** Rows in the destination afterwards (equals `source` when the copy is complete). */
  destAfter: number;
  /** Source and destination agree (count, and first/last timestamp for time series). */
  verified: boolean;
}

interface Table {
  name: string;
  columns: string[];
}

const JOURNAL: Table = {
  name: 'alarm_journal',
  columns: [
    'id',
    'time',
    'alarm',
    'event',
    'priority',
    'grp',
    'state',
    'value',
    'user_name',
    'comment',
    'target',
    'description',
  ],
};
const AUDIT: Table = {
  name: 'audit',
  columns: ['id', 'time', 'user_name', 'ip', 'action', 'target', 'ok', 'detail'],
};
const STATE: Table = { name: 'alarm_state', columns: ['name', 'data', 'updated'] };
const HISTORY: Table = { name: 'history', columns: ['tag', 'time', 'value', 'quality'] };

const count = async (db: SqlExecutor, t: string) =>
  Number((await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`))?.n ?? 0);

async function insertRows(
  tx: SqlExecutor,
  t: Table,
  rows: SqlRow[],
  dialect?: SqlDatabase['dialect'],
): Promise<void> {
  const insert = `INSERT INTO ${t.name} (${t.columns.join(', ')}) VALUES (${t.columns.map(() => '?').join(', ')})`;
  // SQL Server takes an explicit value for an IDENTITY column only while IDENTITY_INSERT is on, and
  // that setting lasts one batch: it goes in the same statement as the insert
  const sql =
    dialect === 'mssql' && t.name === 'audit'
      ? `SET IDENTITY_INSERT audit ON; ${insert}; SET IDENTITY_INSERT audit OFF`
      : insert;
  for (const r of rows)
    await tx.run(
      sql,
      t.columns.map((c) => (r[c] ?? null) as SqlValue),
    );
}

/** Copies rows keyed by an increasing integer `id`; resumes after the destination's highest id. */
async function copyById(
  src: SqlDatabase,
  dst: SqlDatabase,
  t: Table,
  o: Required<Pick<CopyOptions, 'batchSize' | 'dryRun'>> & Pick<CopyOptions, 'onProgress'>,
): Promise<TableReport> {
  const source = await count(src, t.name);
  const destBefore = await count(dst, t.name);
  let copied = 0;
  if (!o.dryRun) {
    let last = Number(
      (await dst.get<{ m: number | null }>(`SELECT MAX(id) AS m FROM ${t.name}`))?.m ?? 0,
    );
    for (;;) {
      const rows = await src.all(
        `SELECT ${t.columns.join(', ')} FROM ${t.name} WHERE id > ? ORDER BY id LIMIT ${o.batchSize}`,
        [last],
      );
      if (rows.length === 0) break;
      await dst.transaction((tx) => insertRows(tx, t, rows, dst.dialect));
      copied += rows.length;
      last = Number(rows[rows.length - 1]?.id);
      o.onProgress?.(t.name, destBefore + copied, source);
    }
  }
  const destAfter = o.dryRun ? destBefore : await count(dst, t.name);
  return { table: t.name, source, destBefore, copied, destAfter, verified: destAfter === source };
}

async function copyHistory(
  src: SqlDatabase,
  dst: SqlDatabase,
  o: Required<Pick<CopyOptions, 'batchSize' | 'dryRun'>> & Pick<CopyOptions, 'onProgress'>,
): Promise<TableReport> {
  const t = HISTORY;
  const source = await count(src, t.name);
  const destBefore = await count(dst, t.name);
  let copied = 0;
  if (!o.dryRun) {
    // Resume: the last timestamp in the destination may be incomplete (interrupted batch) —
    // delete it and copy it again from the source.
    const m = (await dst.get<{ m: number | null }>('SELECT MAX(time) AS m FROM history'))?.m;
    let cursor = m === null || m === undefined ? -Infinity : Number(m);
    if (Number.isFinite(cursor)) await dst.run('DELETE FROM history WHERE time = ?', [cursor]);
    let written = Number.isFinite(cursor) ? await count(dst, t.name) : 0;
    for (;;) {
      const from = Number.isFinite(cursor) ? cursor : -9e15;
      let rows = await src.all(
        `SELECT tag, time, value, quality FROM history WHERE time >= ? ORDER BY time, tag LIMIT ${o.batchSize}`,
        [from],
      );
      if (rows.length === 0) break;
      let next: number | undefined;
      if (rows.length === o.batchSize) {
        // Never split a timestamp across two batches.
        const lastTime = Number(rows[rows.length - 1]?.time);
        const keep = rows.filter((r) => Number(r.time) < lastTime);
        if (keep.length === 0) {
          rows = await src.all(
            'SELECT tag, time, value, quality FROM history WHERE time = ? ORDER BY tag',
            [lastTime],
          );
          next = lastTime + 1;
        } else {
          rows = keep;
          next = lastTime;
        }
      }
      await dst.transaction((tx) => insertRows(tx, t, rows, dst.dialect));
      copied += rows.length;
      written += rows.length;
      o.onProgress?.(t.name, written, source);
      if (next === undefined) break;
      cursor = next;
    }
  }
  const destAfter = o.dryRun ? destBefore : await count(dst, t.name);
  let verified = destAfter === source;
  if (verified && source > 0) {
    const a = await src.get<{ a: number; b: number }>(
      'SELECT MIN(time) AS a, MAX(time) AS b FROM history',
    );
    const b = await dst.get<{ a: number; b: number }>(
      'SELECT MIN(time) AS a, MAX(time) AS b FROM history',
    );
    verified = Number(a?.a) === Number(b?.a) && Number(a?.b) === Number(b?.b);
  }
  return { table: t.name, source, destBefore, copied, destAfter, verified };
}

async function copyState(
  src: SqlDatabase,
  dst: SqlDatabase,
  o: { dryRun: boolean; onProgress?: CopyOptions['onProgress'] },
): Promise<TableReport> {
  const t = STATE;
  const source = await count(src, t.name);
  const destBefore = await count(dst, t.name);
  let copied = 0;
  if (!o.dryRun) {
    const rows = await src.all(`SELECT name, data, updated FROM alarm_state`);
    await dst.transaction(async (tx) => {
      for (const r of rows) {
        const res = await tx.run('UPDATE alarm_state SET data = ?, updated = ? WHERE name = ?', [
          r.data as string,
          Number(r.updated),
          r.name as string,
        ]);
        if (res.changes === 0)
          await tx.run('INSERT INTO alarm_state (name, data, updated) VALUES (?, ?, ?)', [
            r.name as string,
            r.data as string,
            Number(r.updated),
          ]);
        copied++;
      }
    });
    o.onProgress?.(t.name, copied, source);
  }
  const destAfter = o.dryRun ? destBefore : await count(dst, t.name);
  return { table: t.name, source, destBefore, copied, destAfter, verified: destAfter >= source };
}

/**
 * Copies history, alarm journal, alarm state and audit trail from `src` to `dst` (both already
 * migrated to the same schema, in any direction between the supported databases). Batches are
 * transactions; an interrupted run is resumed by running the command again. The destination
 * must not receive new data from a running server while it is being filled.
 */
export async function copyData(
  src: SqlDatabase,
  dst: SqlDatabase,
  opts: CopyOptions = {},
): Promise<TableReport[]> {
  const o = {
    batchSize: Math.max(1, opts.batchSize ?? 5000),
    dryRun: opts.dryRun ?? false,
    ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
  };
  const reports = [
    await copyState(src, dst, o),
    await copyById(src, dst, JOURNAL, o),
    await copyById(src, dst, AUDIT, o),
    await copyHistory(src, dst, o),
  ];
  if (!o.dryRun && dst.dialect === 'postgres')
    await dst.run(
      "SELECT setval(pg_get_serial_sequence('audit', 'id'), COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM audit",
    );
  return reports;
}
