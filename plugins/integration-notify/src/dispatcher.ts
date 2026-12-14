import type { IntegrationAlarmEvent, Logger } from '@openscada/plugin-api';
import {
  PRIORITIES,
  formatEvent,
  formatSummary,
  formatTest,
  type Language,
  type Message,
  type NotifyEventType,
  type Priority,
} from './message.js';

/** A failure that retrying cannot fix (bad address, rejected credentials, malformed request). */
export class PermanentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentError';
  }
}

export interface RouteOptions {
  events?: NotifyEventType[];
  minPriority?: Priority;
  groups?: string[];
  targets?: string[];
  maxPerMinute?: number;
  maxQueue?: number;
  maxAttempts?: number;
  language?: Language;
  sendTestOnStart?: boolean;
}

export type Send = (m: Message) => Promise<void>;

export interface DispatcherDeps {
  name: string;
  logger: Logger;
  now(): number;
  send: Send;
  /** Timer functions, replaceable in tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

interface Queued {
  message: Message;
  attempts: number;
  notBefore: number;
}

const BASE_DELAY_MS = 5_000;
const MAX_DELAY_MS = 5 * 60_000;

/**
 * Decides which alarm events are sent, protects the channel from floods (a burst beyond
 * `maxPerMinute` becomes one summary line per minute) and retries transient failures with a
 * growing delay. Memory use is bounded: the oldest queued message is dropped first.
 */
export class Dispatcher {
  private readonly events: Set<NotifyEventType>;
  private readonly minRank: number;
  private readonly groups: Set<string> | undefined;
  private readonly targets: Set<string> | undefined;
  private readonly limit: number;
  private readonly maxQueue: number;
  private readonly maxAttempts: number;
  private readonly lang: Language;
  private readonly queue: Queued[] = [];
  private stamps: number[] = [];
  private suppressed = 0;
  private busy = false;
  private timer: unknown;
  private stopped = true;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  sent = 0;
  failed = 0;
  dropped = 0;
  lastError: string | undefined;
  lastSentAt: number | undefined;

  constructor(
    private readonly o: RouteOptions,
    private readonly d: DispatcherDeps,
  ) {
    this.events = new Set(o.events ?? ['activate', 'escalate']);
    this.minRank = PRIORITIES.indexOf(o.minPriority ?? 'medium');
    this.groups = o.groups?.length ? new Set(o.groups) : undefined;
    this.targets = o.targets?.length ? new Set(o.targets) : undefined;
    this.limit = o.maxPerMinute ?? 30;
    this.maxQueue = o.maxQueue ?? 200;
    this.maxAttempts = o.maxAttempts ?? 6;
    this.lang = o.language ?? 'en';
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms).unref());
    this.clearTimer = d.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  }

  get queued(): number {
    return this.queue.length;
  }

  start(): void {
    this.stopped = false;
    if (this.o.sendTestOnStart) this.enqueue(formatTest(this.d.name, this.d.now(), this.lang));
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) this.clearTimer(this.timer);
    this.timer = undefined;
  }

  /** True when this event should produce a notification. */
  accepts(e: IntegrationAlarmEvent): boolean {
    if (!this.events.has(e.event)) return false;
    if (PRIORITIES.indexOf(e.priority) < this.minRank) return false;
    if (this.groups && !(e.group !== undefined && this.groups.has(e.group))) return false;
    if (e.event === 'escalate' && this.targets && !(e.target && this.targets.has(e.target)))
      return false;
    return true;
  }

  onEvent(e: IntegrationAlarmEvent): void {
    if (this.stopped || !this.accepts(e)) return;
    const now = this.d.now();
    this.stamps = this.stamps.filter((t) => now - t < 60_000);
    if (this.stamps.length >= this.limit) {
      this.suppressed++;
      // the summary goes out once the minute is over
      this.arm(Math.max(1, 60_000 - (now - (this.stamps[0] ?? now))) + 1);
      return;
    }
    this.stamps.push(now);
    this.enqueue(formatEvent(e, this.d.name, this.lang));
  }

  private enqueue(message: Message): void {
    if (this.queue.length >= this.maxQueue) {
      this.queue.shift();
      this.dropped++;
      this.d.logger.warn('notification queue full: the oldest message was dropped', {
        integration: this.d.name,
      });
    }
    this.queue.push({ message, attempts: 0, notBefore: 0 });
    void this.pump();
  }

  private arm(ms: number): void {
    if (this.stopped || this.timer) return;
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      this.flushSummary();
      void this.pump();
    }, ms);
  }

  private flushSummary(): void {
    const now = this.d.now();
    this.stamps = this.stamps.filter((t) => now - t < 60_000);
    if (this.suppressed > 0 && this.stamps.length < this.limit) {
      const n = this.suppressed;
      this.suppressed = 0;
      this.stamps.push(now);
      this.queue.push({
        message: formatSummary(n, this.d.name, now, this.lang),
        attempts: 0,
        notBefore: 0,
      });
    } else if (this.suppressed > 0) {
      this.arm(1_000);
    }
  }

  /** Sends queued messages one at a time, oldest first. */
  async pump(): Promise<void> {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      while (!this.stopped) {
        const item = this.queue[0];
        if (!item) break;
        const wait = item.notBefore - this.d.now();
        if (wait > 0) {
          this.arm(wait);
          break;
        }
        try {
          await this.d.send(item.message);
          this.queue.shift();
          this.sent++;
          this.lastSentAt = this.d.now();
          this.lastError = undefined;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.lastError = msg;
          item.attempts++;
          if (err instanceof PermanentError || item.attempts >= this.maxAttempts) {
            this.queue.shift();
            this.failed++;
            this.d.logger.error('notification dropped', {
              integration: this.d.name,
              error: msg,
              attempts: item.attempts,
            });
          } else {
            // later messages wait behind this one so that the order is kept
            item.notBefore =
              this.d.now() + Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (item.attempts - 1));
            this.d.logger.warn('notification failed, will retry', {
              integration: this.d.name,
              error: msg,
              attempt: item.attempts,
            });
          }
        }
      }
    } finally {
      this.busy = false;
    }
    if (this.suppressed > 0) this.arm(1_000);
  }
}
