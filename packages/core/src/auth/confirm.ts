import { randomBytes } from 'node:crypto';

interface Pending {
  user: string;
  tag: string;
  value: string;
  expires: number;
}

/**
 * Two-step confirmation of critical writes, enforced by the server: the first request is
 * answered with a single-use token bound to (user, tag, value); the write only happens when the
 * same user repeats the same request with that token before it expires.
 */
export class ConfirmationStore {
  private pending = new Map<string, Pending>();

  constructor(
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
    private readonly max = 1000,
  ) {}

  issue(user: string, tag: string, value: unknown): { token: string; expiresInMs: number } {
    const t = this.now();
    for (const [k, p] of this.pending) if (p.expires <= t) this.pending.delete(k);
    while (this.pending.size >= this.max) {
      this.pending.delete(this.pending.keys().next().value as string);
    }
    const token = randomBytes(16).toString('base64url');
    this.pending.set(token, { user, tag, value: JSON.stringify(value), expires: t + this.ttlMs });
    return { token, expiresInMs: this.ttlMs };
  }

  /** True once; the token is consumed whatever the outcome. */
  consume(token: string, user: string, tag: string, value: unknown): boolean {
    const p = this.pending.get(token);
    this.pending.delete(token);
    return (
      !!p &&
      p.expires > this.now() &&
      p.user === user &&
      p.tag === tag &&
      p.value === JSON.stringify(value)
    );
  }
}
