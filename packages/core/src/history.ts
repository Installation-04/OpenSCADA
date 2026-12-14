import type { Logger } from '@openscada/plugin-api';
import type { TagSnapshot } from '@openscada/protocol';
import type { EventBus } from './events.js';
import type { TagRegistry } from './registry.js';
import type { HistorianStore, HistorySample } from './storage.js';
import type { TagDef } from './types.js';

export interface RecorderOptions {
  registry: TagRegistry;
  bus: EventBus;
  store: HistorianStore;
  tags: TagDef[];
  logger: Logger;
  /** Flush period, ms (default 1000). */
  flushMs?: number;
  /** Samples per database transaction (default 500). */
  batchSize?: number;
  /** Queue limit while the database is unavailable (default 100 000); oldest samples are dropped. */
  maxQueue?: number;
  now?: () => number;
}

export interface RecorderStats {
  queued: number;
  dropped: number;
  written: number;
  lastError?: string;
}

/**
 * Records tags that have a `history` setting. Samples are batched (one transaction per batch)
 * and kept in a bounded queue when the database fails; they are written once it is back.
 * The queue lives in memory: a hard crash can lose up to `flushMs` of samples (documented).
 */
export class HistoryRecorder {
  private queue: HistorySample[] = [];
  private dropped = 0;
  private written = 0;
  private lastError: string | undefined;
  private flushing: Promise<void> | undefined;
  private off: (() => void) | undefined;
  private timers: NodeJS.Timeout[] = [];
  private readonly cfg = new Map<string, NonNullable<TagDef['history']>>();
  private readonly lastQuality = new Map<string, string>();
  private readonly flushMs: number;
  private readonly batchSize: number;
  private readonly maxQueue: number;
  private readonly now: () => number;

  constructor(private readonly o: RecorderOptions) {
    for (const t of o.tags) if (t.history) this.cfg.set(t.name, t.history);
    this.flushMs = o.flushMs ?? 1000;
    this.batchSize = o.batchSize ?? 500;
    this.maxQueue = o.maxQueue ?? 100_000;
    this.now = o.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.cfg.size > 0;
  }

  start(): void {
    if (!this.enabled) return;
    this.off = this.o.bus.on('tag.changed', (s) => this.onChange(s));
    for (const [name, c] of this.cfg) {
      if (c.mode !== 'interval') continue;
      const t = setInterval(() => {
        const s = this.o.registry.get(name);
        if (s) this.enqueue(s, this.now());
      }, c.everyMs);
      t.unref();
      this.timers.push(t);
    }
    const f = setInterval(() => void this.flush(), this.flushMs);
    f.unref();
    this.timers.push(f);
  }

  /** Stops sampling and writes what is left (best effort). */
  async stop(): Promise<void> {
    this.off?.();
    this.off = undefined;
    this.timers.forEach(clearInterval);
    this.timers = [];
    await this.flush();
  }

  stats(): RecorderStats {
    return {
      queued: this.queue.length,
      dropped: this.dropped,
      written: this.written,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  private onChange(s: TagSnapshot): void {
    const c = this.cfg.get(s.name);
    if (!c) return;
    const qChanged = this.lastQuality.get(s.name) !== s.quality;
    this.lastQuality.set(s.name, s.quality);
    // interval mode only records quality transitions here; values come from the timer
    if (c.mode === 'change' || qChanged) this.enqueue(s, s.timestamp);
  }

  private enqueue(s: TagSnapshot, time: number): void {
    this.queue.push({ tag: s.name, time, value: s.value, quality: s.quality });
    const over = this.queue.length - this.maxQueue;
    if (over > 0) {
      this.queue.splice(0, over);
      this.dropped += over;
    }
    if (this.queue.length >= this.batchSize) void this.flush();
  }

  /** Single flight: concurrent callers wait for the running flush, then flush again if needed. */
  flush(): Promise<void> {
    const run = async () => {
      while (this.queue.length > 0) {
        const batch = this.queue.splice(0, this.batchSize);
        try {
          await this.o.store.append(batch);
          this.written += batch.length;
          if (this.lastError) {
            this.o.logger.info('history storage recovered', { queued: this.queue.length });
            this.lastError = undefined;
          }
        } catch (err) {
          this.queue.unshift(...batch);
          const msg = err instanceof Error ? err.message : String(err);
          if (this.lastError !== msg) this.o.logger.error('history write failed', { error: msg });
          this.lastError = msg;
          return; // retried on the next flush tick
        }
      }
    };
    this.flushing = (this.flushing ?? Promise.resolve()).then(run);
    return this.flushing;
  }
}
