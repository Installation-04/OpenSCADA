import type { Quality, TagValue } from '@openscada/plugin-api';
import type { AlarmEvent, AlarmPriority, AlarmSnapshot, AlarmState } from '@openscada/protocol';
import type {
  AlarmJournal,
  AuditAction,
  AuditEntry,
  AuditQuery,
  AuditStore,
  AlarmStateStore,
  HistorianStore,
  HistoryQuery,
  HistoryResult,
  HistorySample,
  JournalQuery,
} from '@openscada/core';
import type { SqlDatabase, SqlValue } from './sql.js';

const QUALITY_CODE: Record<Quality, number> = { good: 0, uncertain: 1, bad: 2, stale: 3 };
const QUALITY_NAME: Quality[] = ['good', 'uncertain', 'bad', 'stale'];
const quality = (code: SqlValue): Quality => QUALITY_NAME[Number(code)] ?? 'bad';

interface JournalRow {
  id: number;
  time: number;
  alarm: string;
  event: string;
  priority: string;
  grp: string | null;
  state: string;
  value: string | null;
  user_name: string | null;
  comment: string | null;
  target: string | null;
  description: string | null;
}

export class SqlAlarmJournal implements AlarmJournal {
  constructor(private readonly db: SqlDatabase) {}

  async append(e: AlarmEvent): Promise<void> {
    await this.db.run(
      `INSERT INTO alarm_journal
        (id, time, alarm, event, priority, grp, state, value, user_name, comment, target, description)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        e.id,
        e.time,
        e.alarm,
        e.event,
        e.priority,
        e.group ?? null,
        e.state,
        e.value === undefined ? null : JSON.stringify(e.value),
        e.user ?? null,
        e.comment ?? null,
        e.target ?? null,
        e.description ?? null,
      ],
    );
  }

  async lastId(): Promise<number> {
    const r = await this.db.get<{ m: number | null }>('SELECT MAX(id) AS m FROM alarm_journal');
    return Number(r?.m ?? 0);
  }

  async query(q: JournalQuery): Promise<AlarmEvent[]> {
    const where: string[] = [];
    const params: SqlValue[] = [];
    if (q.from !== undefined) {
      where.push('time >= ?');
      params.push(q.from);
    }
    if (q.to !== undefined) {
      where.push('time < ?');
      params.push(q.to);
    }
    if (q.alarm !== undefined) {
      where.push('alarm = ?');
      params.push(q.alarm);
    }
    const limit = Math.max(1, Math.min(q.limit ?? 1000, 100_000));
    const rows = await this.db.all<JournalRow>(
      `SELECT * FROM alarm_journal ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY id DESC LIMIT ?`,
      [...params, limit],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      time: Number(r.time),
      alarm: r.alarm,
      event: r.event as AlarmEvent['event'],
      priority: r.priority as AlarmPriority,
      ...(r.grp ? { group: r.grp } : {}),
      state: r.state as AlarmState,
      ...(r.value !== null ? { value: JSON.parse(r.value) as TagValue } : {}),
      ...(r.user_name ? { user: r.user_name } : {}),
      ...(r.comment ? { comment: r.comment } : {}),
      ...(r.target ? { target: r.target } : {}),
      ...(r.description ? { description: r.description } : {}),
    }));
  }

  async prune(before: number): Promise<number> {
    return (await this.db.run('DELETE FROM alarm_journal WHERE time < ?', [before])).changes;
  }

  async count(): Promise<number> {
    return Number((await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM alarm_journal'))?.n);
  }
}

export class SqlAlarmStateStore implements AlarmStateStore {
  constructor(private readonly db: SqlDatabase) {}

  async load(): Promise<AlarmSnapshot[]> {
    const rows = await this.db.all<{ data: string }>('SELECT data FROM alarm_state');
    const out: AlarmSnapshot[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.data) as AlarmSnapshot);
      } catch {
        /* a damaged row is skipped; the alarm starts from normal */
      }
    }
    return out;
  }

  async save(a: AlarmSnapshot): Promise<void> {
    // UPDATE then INSERT keeps the statement portable across SQL dialects.
    const data = JSON.stringify(a);
    const r = await this.db.run('UPDATE alarm_state SET data = ?, updated = ? WHERE name = ?', [
      data,
      Date.now(),
      a.name,
    ]);
    if (r.changes === 0)
      await this.db.run('INSERT INTO alarm_state (name, data, updated) VALUES (?, ?, ?)', [
        a.name,
        data,
        Date.now(),
      ]);
  }
}

function numeric(s: HistorySample): number | null {
  if (s.quality === 'bad' || s.quality === 'stale') return null;
  if (typeof s.value === 'number') return Number.isFinite(s.value) ? s.value : null;
  if (typeof s.value === 'boolean') return s.value ? 1 : 0;
  return null;
}

export class SqlHistorian implements HistorianStore {
  private rowCache: { at: number; n: number } | undefined;

  constructor(private readonly db: SqlDatabase) {}

  async append(samples: HistorySample[]): Promise<void> {
    if (samples.length === 0) return;
    await this.db.transaction(async (tx) => {
      for (const s of samples)
        await tx.run('INSERT INTO history (tag, time, value, quality) VALUES (?, ?, ?, ?)', [
          s.tag,
          s.time,
          numeric(s),
          QUALITY_CODE[s.quality],
        ]);
    });
  }

  async query(q: HistoryQuery): Promise<HistoryResult> {
    const maxPoints = Math.max(2, Math.min(q.maxPoints ?? 1000, 20_000));
    const range = [q.tag, q.from, q.to] as const;
    const total = Number(
      (
        await this.db.get<{ n: number }>(
          'SELECT COUNT(*) AS n FROM history WHERE tag = ? AND time >= ? AND time < ?',
          range,
        )
      )?.n ?? 0,
    );
    if (total > maxPoints) {
      const bucketMs = Math.max(1, Math.ceil((q.to - q.from) / maxPoints));
      const rows = await this.db.all<{
        b: number;
        v: number | null;
        mn: number | null;
        mx: number | null;
        qv: number | null;
        qa: number;
      }>(
        this.db.dialect === 'mssql'
          ? // T-SQL cannot GROUP BY an alias: compute the bucket in a derived table
            `SELECT b, AVG(value) AS v, MIN(value) AS mn, MAX(value) AS mx,
                MIN(CASE WHEN value IS NOT NULL THEN quality END) AS qv, MAX(quality) AS qa
         FROM (SELECT CAST((time - ?) / ? AS BIGINT) AS b, value, quality
               FROM history WHERE tag = ? AND time >= ? AND time < ?) h
         GROUP BY b ORDER BY b`
          : `SELECT ${this.db.dialect === 'mysql' ? 'CAST(FLOOR((time - ?) / ?) AS SIGNED)' : 'CAST((time - ?) / ? AS INTEGER)'} AS b, AVG(value) AS v, MIN(value) AS mn,
                MAX(value) AS mx, MIN(CASE WHEN value IS NOT NULL THEN quality END) AS qv,
                MAX(quality) AS qa
         FROM history WHERE tag = ? AND time >= ? AND time < ?
         GROUP BY b ORDER BY b`,
        [q.from, bucketMs, q.tag, q.from, q.to],
      );
      return {
        bucketMs,
        points: rows.map((r) => ({
          t: q.from + Number(r.b) * bucketMs,
          v: r.v === null ? null : Number(r.v),
          q: quality(r.qv ?? r.qa),
          ...(r.mn !== null && r.mx !== null ? { min: Number(r.mn), max: Number(r.mx) } : {}),
        })),
      };
    }
    const before = await this.db.get<{ time: number; value: number | null; quality: number }>(
      'SELECT time, value, quality FROM history WHERE tag = ? AND time < ? ORDER BY time DESC LIMIT 1',
      [q.tag, q.from],
    );
    const rows = await this.db.all<{ time: number; value: number | null; quality: number }>(
      'SELECT time, value, quality FROM history WHERE tag = ? AND time >= ? AND time < ? ORDER BY time',
      range,
    );
    const pts = (before ? [before, ...rows] : rows).map((r) => ({
      t: Number(r.time),
      v: r.value === null ? null : Number(r.value),
      q: quality(r.quality),
    }));
    return { bucketMs: 0, points: pts };
  }

  async prune(before: number): Promise<number> {
    this.rowCache = undefined;
    return (await this.db.run('DELETE FROM history WHERE time < ?', [before])).changes;
  }

  /** Row count, cached for 30 s (COUNT(*) is linear on big tables). */
  async count(): Promise<number> {
    const now = Date.now();
    if (this.rowCache && now - this.rowCache.at < 30_000) return this.rowCache.n;
    const n = Number((await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM history'))?.n);
    this.rowCache = { at: now, n };
    return n;
  }
}

export class SqlAudit implements AuditStore {
  constructor(private readonly db: SqlDatabase) {}

  async append(e: AuditEntry): Promise<void> {
    await this.db.run(
      'INSERT INTO audit (time, user_name, ip, action, target, ok, detail) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [e.time, e.user, e.ip ?? null, e.action, e.target ?? null, e.ok ? 1 : 0, e.detail ?? null],
    );
  }

  async query(q: AuditQuery): Promise<AuditEntry[]> {
    const where: string[] = [];
    const args: SqlValue[] = [];
    if (q.from !== undefined) {
      where.push('time >= ?');
      args.push(q.from);
    }
    if (q.to !== undefined) {
      where.push('time < ?');
      args.push(q.to);
    }
    if (q.user) {
      where.push('user_name = ?');
      args.push(q.user);
    }
    if (q.action) {
      where.push('action = ?');
      args.push(q.action);
    }
    const limit = Math.min(Math.max(Math.trunc(q.limit ?? 200), 1), 5000);
    const rows = await this.db.all<{
      id: number;
      time: number;
      user_name: string;
      ip: string | null;
      action: string;
      target: string | null;
      ok: number;
      detail: string | null;
    }>(
      `SELECT id, time, user_name, ip, action, target, ok, detail FROM audit
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${limit}`,
      args,
    );
    return rows.map((r) => ({
      id: Number(r.id),
      time: Number(r.time),
      user: r.user_name,
      ...(r.ip ? { ip: r.ip } : {}),
      action: r.action as AuditAction,
      ...(r.target ? { target: r.target } : {}),
      ok: Number(r.ok) === 1,
      ...(r.detail ? { detail: r.detail } : {}),
    }));
  }

  async prune(before: number): Promise<number> {
    return (await this.db.run('DELETE FROM audit WHERE time < ?', [before])).changes;
  }
}
