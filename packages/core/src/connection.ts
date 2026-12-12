import type { Driver, ItemRef, ItemResult, Logger, Subscription } from '@openscada/plugin-api';
import type { ConnectionStatus } from '@openscada/protocol';
import { normalizeRead } from './coerce.js';
import { toEng } from './scale.js';
import type { EventBus } from './events.js';
import type { TagRegistry } from './registry.js';
import type { ConnectionDef, TagDef } from './types.js';
import { backoffDelay } from './util.js';

export interface ConnectionOptions {
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** Per-operation timeout for connect/read, ms. */
  timeoutMs?: number;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<never>((_, rej) => {
      t = setTimeout(() => rej(new Error(`${what} timed out after ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

/**
 * Runs one driver: connects with automatic backoff, polls tag groups (or uses subscriptions),
 * applies quality on failures and keeps diagnostics. Drivers only speak their protocol.
 */
export class ConnectionRunner {
  private state: ConnectionStatus['state'] = 'idle';
  private lastError: string | undefined;
  private lastLatencyMs: number | undefined;
  private reads = 0;
  private errors = 0;
  private reconnects = 0;
  private attempt = 0;
  private stopped = true;
  private timers = new Set<NodeJS.Timeout>();
  private subscription: Subscription | undefined;
  private generation = 0;

  constructor(
    readonly def: ConnectionDef,
    private readonly driver: Driver,
    private readonly tags: TagDef[],
    private readonly registry: TagRegistry,
    private readonly bus: EventBus,
    private readonly logger: Logger,
    private readonly opts: ConnectionOptions = {},
  ) {}

  get tagDefs(): readonly TagDef[] {
    return this.tags;
  }

  getDriver(): Driver {
    return this.driver;
  }

  status(): ConnectionStatus {
    let details: ConnectionStatus['details'];
    try {
      details = this.driver.diagnostics().details;
    } catch {
      // diagnostics must never break the status page
    }
    return {
      name: this.def.name,
      protocol: this.driver.info.protocol,
      state: this.state,
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(this.lastLatencyMs !== undefined ? { lastLatencyMs: this.lastLatencyMs } : {}),
      reads: this.reads,
      errors: this.errors,
      reconnects: this.reconnects,
      ...(details ? { details } : {}),
    };
  }

  isConnected(): boolean {
    return this.state === 'connected';
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connectLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.generation++;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    try {
      await this.subscription?.unsubscribe();
    } catch {
      /* ignore */
    }
    this.subscription = undefined;
    try {
      await this.driver.disconnect();
    } catch {
      /* ignore */
    }
    this.setState('idle');
  }

  private setState(s: ConnectionStatus['state']): void {
    if (this.state === s) return;
    this.state = s;
    this.bus.emit('connection.state', this.status());
  }

  private schedule(fn: () => void, ms: number): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.stopped) fn();
    }, ms);
    this.timers.add(t);
  }

  private markAllBad(sub: 'comm_failure' | 'not_connected'): void {
    for (const t of this.tags) {
      const cur = this.registry.get(t.name);
      this.registry.update(t.name, {
        value: cur?.value ?? null,
        quality: 'bad',
        subQuality: sub,
        ...(cur ? { timestamp: cur.timestamp } : {}),
      });
    }
  }

  private async connectLoop(): Promise<void> {
    const gen = ++this.generation;
    this.setState('connecting');
    try {
      await withTimeout(this.driver.connect(), this.opts.timeoutMs ?? 10_000, 'connect');
      if (this.stopped || gen !== this.generation) return;
      this.attempt = 0;
      this.lastError = undefined;
      this.setState('connected');
      this.logger.info('connected', { connection: this.def.name });
      await this.startAcquisition(gen);
    } catch (err) {
      if (this.stopped || gen !== this.generation) return;
      this.fail(err, gen);
    }
  }

  private fail(err: unknown, gen: number): void {
    if (this.stopped || gen !== this.generation) return;
    this.generation++; // invalidate pollers of the failed session
    this.errors++;
    this.lastError = err instanceof Error ? err.message : String(err);
    this.logger.warn('connection failure', { connection: this.def.name, error: this.lastError });
    this.markAllBad('comm_failure');
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.setState('disconnected');
    void this.driver.disconnect().catch(() => {});
    const delay = backoffDelay(this.attempt++, this.opts.backoffBaseMs, this.opts.backoffMaxMs);
    this.reconnects++;
    this.schedule(() => void this.connectLoop(), delay);
  }

  private apply(results: ItemResult[], byAddress: Map<string, TagDef[]>): void {
    for (const r of results) {
      for (const tag of byAddress.get(r.address) ?? []) {
        let value = r.value;
        let quality = r.quality;
        let subQuality = r.subQuality;
        if (quality === 'good' && value !== null) {
          value = normalizeRead(tag.type, value);
          if (tag.scaling && typeof value === 'number') value = toEng(value, tag.scaling);
          if (
            typeof value === 'number' &&
            ((tag.min !== undefined && value < tag.min) ||
              (tag.max !== undefined && value > tag.max))
          ) {
            quality = 'uncertain';
            subQuality = 'out_of_range';
          }
        }
        this.registry.update(tag.name, {
          value,
          quality,
          ...(subQuality ? { subQuality } : {}),
          ...(r.timestamp !== undefined ? { timestamp: r.timestamp } : {}),
        });
      }
    }
  }

  private async startAcquisition(gen: number): Promise<void> {
    const byAddress = new Map<string, TagDef[]>();
    for (const t of this.tags) {
      const list = byAddress.get(t.address as string) ?? [];
      list.push(t);
      byAddress.set(t.address as string, list);
    }
    const items = (defs: TagDef[]): ItemRef[] => {
      const seen = new Set<string>();
      const out: ItemRef[] = [];
      for (const t of defs) {
        if (seen.has(t.address as string)) continue;
        seen.add(t.address as string);
        out.push({ address: t.address as string, type: t.type });
      }
      return out;
    };

    if (this.driver.subscribe && this.tags.length) {
      const sampling = Math.min(...this.tags.map((t) => t.scanMs));
      this.subscription = await this.driver.subscribe(
        items(this.tags),
        (updates) => {
          if (gen === this.generation) this.apply(updates, byAddress);
        },
        { samplingMs: sampling, onError: (err) => this.fail(err, gen) },
      );
      // Subscriptions only report changes: while the session is healthy, unchanged values are
      // still current. A dead link ends the subscription (onError), which stops this timer.
      const touch = setInterval(() => {
        if (this.stopped || gen !== this.generation) return;
        for (const t of this.tags) this.registry.touch(t.name);
      }, 500);
      touch.unref();
      this.timers.add(touch);
      return;
    }

    // Poll groups by scan period; reads of one group never overlap.
    const groups = new Map<number, TagDef[]>();
    for (const t of this.tags) groups.set(t.scanMs, [...(groups.get(t.scanMs) ?? []), t]);
    for (const [period, defs] of groups) {
      const refs = items(defs);
      const tick = async (): Promise<void> => {
        if (this.stopped || gen !== this.generation) return;
        const t0 = Date.now();
        try {
          const res = await withTimeout(
            this.driver.read(refs),
            this.opts.timeoutMs ?? 10_000,
            'read',
          );
          if (this.stopped || gen !== this.generation) return;
          this.lastLatencyMs = Date.now() - t0;
          this.reads++;
          this.apply(res, byAddress);
        } catch (err) {
          this.fail(err, gen);
          return;
        }
        this.schedule(() => void tick(), Math.max(0, period - (Date.now() - t0)));
      };
      void tick();
    }
  }
}
