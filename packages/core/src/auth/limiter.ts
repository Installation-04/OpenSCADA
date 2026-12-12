/**
 * Slows down password guessing. Failures are counted per (client address, user name) pair — so an
 * attacker cannot lock a legitimate user out from elsewhere — and per client address overall.
 */
export class LoginLimiter {
  private pairs = new Map<string, { fails: number; until: number; last: number }>();
  private ips = new Map<string, number[]>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly opts = {
      freeAttempts: 5,
      baseLockMs: 30_000,
      maxLockMs: 15 * 60_000,
      ipWindowMs: 10 * 60_000,
      ipMaxFails: 30,
      maxEntries: 10_000,
    },
  ) {}

  private pairKey = (ip: string, user: string) => `${ip}|${user.toLowerCase()}`;

  /** Seconds to wait before trying again, or 0 when an attempt is allowed. */
  retryAfterSec(ip: string, user: string): number {
    const t = this.now();
    const p = this.pairs.get(this.pairKey(ip, user));
    let wait = p && p.until > t ? p.until - t : 0;
    const hits = (this.ips.get(ip) ?? []).filter((x) => t - x < this.opts.ipWindowMs);
    if (hits.length >= this.opts.ipMaxFails) {
      const first = hits[0] as number;
      wait = Math.max(wait, first + this.opts.ipWindowMs - t);
    }
    return wait > 0 ? Math.ceil(wait / 1000) : 0;
  }

  failure(ip: string, user: string): void {
    const t = this.now();
    const k = this.pairKey(ip, user);
    const p = this.pairs.get(k) ?? { fails: 0, until: 0, last: t };
    p.fails++;
    p.last = t;
    if (p.fails >= this.opts.freeAttempts) {
      p.until =
        t +
        Math.min(
          this.opts.maxLockMs,
          this.opts.baseLockMs * 2 ** (p.fails - this.opts.freeAttempts),
        );
    }
    this.pairs.set(k, p);
    const hits = (this.ips.get(ip) ?? []).filter((x) => t - x < this.opts.ipWindowMs);
    hits.push(t);
    this.ips.set(ip, hits);
    this.trim();
  }

  success(ip: string, user: string): void {
    this.pairs.delete(this.pairKey(ip, user));
  }

  private trim(): void {
    if (this.pairs.size <= this.opts.maxEntries && this.ips.size <= this.opts.maxEntries) return;
    const t = this.now();
    for (const [k, p] of this.pairs) if (t - p.last > this.opts.maxLockMs) this.pairs.delete(k);
    for (const [k, v] of this.ips)
      if (v.every((x) => t - x > this.opts.ipWindowMs)) this.ips.delete(k);
    // still too many: forget the oldest
    while (this.pairs.size > this.opts.maxEntries) {
      const first = this.pairs.keys().next().value as string;
      this.pairs.delete(first);
    }
  }
}
