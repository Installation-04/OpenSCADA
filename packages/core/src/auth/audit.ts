export type AuditAction =
  | 'login'
  | 'login_failed'
  | 'logout'
  | 'password_change'
  | 'write'
  | 'write_denied'
  | 'write_confirm_requested'
  | 'ack'
  | 'screen_save'
  | 'screen_delete'
  | 'user_add'
  | 'user_update'
  | 'user_remove'
  | 'denied';

export interface AuditEntry {
  /** Assigned by the store. */
  id?: number;
  time: number;
  /** User name, or `anonymous` / the name that failed to log in. */
  user: string;
  ip?: string;
  action: AuditAction;
  /** Tag, alarm, screen or user the action applies to. */
  target?: string;
  ok: boolean;
  /** Short human-readable detail (value written, error, role change…). Never a secret. */
  detail?: string;
}

export interface AuditQuery {
  from?: number;
  to?: number;
  user?: string;
  action?: AuditAction;
  /** Newest first; default 200, at most 5000. */
  limit?: number;
}

export interface AuditStore {
  append(e: AuditEntry): Promise<void>;
  query(q: AuditQuery): Promise<AuditEntry[]>;
  prune(before: number): Promise<number>;
}

/** Bounded in-memory trail, used when the project has no storage section. */
export class MemoryAudit implements AuditStore {
  private rows: AuditEntry[] = [];
  private nextId = 1;
  constructor(private readonly max = 10_000) {}

  async append(e: AuditEntry): Promise<void> {
    this.rows.push({ ...e, id: this.nextId++ });
    if (this.rows.length > this.max) this.rows.splice(0, this.rows.length - this.max);
  }
  async query(q: AuditQuery): Promise<AuditEntry[]> {
    const limit = Math.min(Math.max(q.limit ?? 200, 1), 5000);
    const out: AuditEntry[] = [];
    for (let i = this.rows.length - 1; i >= 0 && out.length < limit; i--) {
      const r = this.rows[i] as AuditEntry;
      if (q.from !== undefined && r.time < q.from) continue;
      if (q.to !== undefined && r.time >= q.to) continue;
      if (q.user && r.user !== q.user) continue;
      if (q.action && r.action !== q.action) continue;
      out.push(r);
    }
    return out;
  }
  async prune(before: number): Promise<number> {
    const n = this.rows.length;
    this.rows = this.rows.filter((r) => r.time >= before);
    return n - this.rows.length;
  }
}

export function auditToCsv(rows: AuditEntry[]): string {
  const esc = (v: unknown) => {
    let s = v === undefined || v === null ? '' : String(v);
    // neutralise spreadsheet formula injection
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['id', 'time', 'user', 'ip', 'action', 'target', 'ok', 'detail'];
  return [
    head.join(','),
    ...rows.map((r) =>
      [r.id, new Date(r.time).toISOString(), r.user, r.ip, r.action, r.target, r.ok, r.detail]
        .map(esc)
        .join(','),
    ),
  ].join('\r\n');
}
