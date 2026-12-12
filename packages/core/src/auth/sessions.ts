import { createHash, randomBytes } from 'node:crypto';
import type { Role } from './roles.js';

export interface Session {
  /** sha256 of the cookie token; the token itself is never stored. */
  id: string;
  user: string;
  role: Role;
  ip: string;
  created: number;
  lastSeen: number;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** In-memory sessions: a restart logs everybody out. Sliding idle timeout + absolute lifetime. */
export class SessionStore {
  private sessions = new Map<string, Session>();
  private sweeper: NodeJS.Timeout | undefined;

  constructor(
    private readonly idleMs: number,
    private readonly maxMs: number,
    private readonly now: () => number = Date.now,
  ) {
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref();
  }

  create(user: string, role: Role, ip: string): { token: string; session: Session } {
    const token = randomBytes(32).toString('base64url');
    const t = this.now();
    const session: Session = { id: hashToken(token), user, role, ip, created: t, lastSeen: t };
    this.sessions.set(session.id, session);
    return { token, session };
  }

  /** Returns the live session for a cookie token and slides its idle timer. */
  get(token: string | undefined): Session | undefined {
    if (!token) return undefined;
    const s = this.sessions.get(hashToken(token));
    if (!s) return undefined;
    const t = this.now();
    if (t - s.lastSeen > this.idleMs || t - s.created > this.maxMs) {
      this.sessions.delete(s.id);
      return undefined;
    }
    s.lastSeen = t;
    return s;
  }

  /** Whether a session is still valid, without sliding it (used by long-lived sockets). */
  valid(s: Session): boolean {
    const live = this.sessions.get(s.id);
    return !!live && this.now() - live.created <= this.maxMs;
  }

  destroy(token: string | undefined): void {
    if (token) this.sessions.delete(hashToken(token));
  }

  /** Ends every session of a user (password change, role change, disabled, removed). */
  destroyUser(user: string): number {
    let n = 0;
    for (const [id, s] of this.sessions)
      if (s.user.toLowerCase() === user.toLowerCase()) {
        this.sessions.delete(id);
        n++;
      }
    return n;
  }

  /** Updates the role of live sessions after a role change. */
  count(): number {
    return this.sessions.size;
  }

  private sweep(): void {
    const t = this.now();
    for (const [id, s] of this.sessions)
      if (t - s.lastSeen > this.idleMs || t - s.created > this.maxMs) this.sessions.delete(id);
  }

  close(): void {
    clearInterval(this.sweeper);
  }
}
