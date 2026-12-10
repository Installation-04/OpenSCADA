import {
  definePlugin,
  type Driver,
  type DriverContext,
  type DriverFactory,
  type ItemRef,
  type ItemResult,
  type TagValue,
  type WriteResult,
} from '@openscada/plugin-api';

export type SignalSpec =
  | { kind: 'sine'; amplitude?: number; offset?: number; period?: number | string; phase?: number }
  | { kind: 'ramp'; min?: number; max?: number; period?: number | string }
  | { kind: 'square'; period?: number | string; duty?: number }
  | { kind: 'noise'; mean?: number; stddev?: number }
  | { kind: 'random'; min?: number; max?: number }
  | { kind: 'counter'; step?: number; everyMs?: number | string }
  | { kind: 'memory'; initial?: boolean | number | string }
  | {
      kind: 'tank';
      /** Address of a boolean signal; while true the tank fills. */
      pump: string;
      min?: number;
      max?: number;
      fillRate?: number;
      drainRate?: number;
      initial?: number;
    };

export interface SimulatorOptions {
  /** Seed of the pseudo-random generator (noise, random). */
  seed?: number;
  signals?: Record<string, SignalSpec>;
  /** Make reads fail for `forMs` starting `afterMs` after connect (to exercise reconnection). */
  outage?: { afterMs: number; forMs: number };
}

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
function ms(v: number | string | undefined, dflt: number): number {
  if (v === undefined) return dflt;
  if (typeof v === 'number') return v;
  const m = /^([0-9.]+)(ms|s|m|h)$/.exec(v);
  if (!m) throw new Error(`Invalid duration "${v}"`);
  return Number(m[1]) * (UNITS[m[2] as string] as number);
}

/** Small deterministic PRNG (mulberry32). */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimulatorDriver implements Driver {
  readonly info: Driver['info'];
  private connectedAt: number | undefined;
  private rnd: () => number;
  private memory = new Map<string, TagValue>();
  private tankLevel = new Map<string, number>();
  private lastStep: number | undefined;
  private reads = 0;

  constructor(
    private readonly ctx: DriverContext,
    private readonly opts: SimulatorOptions,
  ) {
    this.info = { id: ctx.connectionName, protocol: 'simulator' };
    this.rnd = prng(opts.seed ?? 1);
    for (const [addr, s] of Object.entries(opts.signals ?? {})) {
      if (s.kind === 'memory') this.memory.set(addr, s.initial ?? 0);
      if (s.kind === 'tank') this.tankLevel.set(addr, s.initial ?? 50);
    }
  }

  async connect(): Promise<void> {
    this.connectedAt = this.ctx.now();
    this.lastStep = this.connectedAt;
  }

  async disconnect(): Promise<void> {
    this.connectedAt = undefined;
  }

  private inOutage(now: number): boolean {
    const o = this.opts.outage;
    if (!o || this.connectedAt === undefined) return false;
    const t = now - this.connectedAt;
    return t >= o.afterMs && t < o.afterMs + o.forMs;
  }

  private step(now: number): void {
    const last = this.lastStep ?? now;
    const dt = Math.max(0, now - last) / 1000;
    this.lastStep = now;
    for (const [addr, s] of Object.entries(this.opts.signals ?? {})) {
      if (s.kind !== 'tank') continue;
      const pumpOn = this.evaluate(s.pump, now) === true;
      const min = s.min ?? 0;
      const max = s.max ?? 100;
      const level = this.tankLevel.get(addr) ?? min;
      const next = level + ((pumpOn ? (s.fillRate ?? 4) : 0) - (s.drainRate ?? 2)) * dt;
      this.tankLevel.set(addr, Math.min(max, Math.max(min, next)));
    }
  }

  private evaluate(address: string, now: number): TagValue | undefined {
    const s = this.opts.signals?.[address];
    if (!s) return undefined;
    const t = now - (this.connectedAt ?? now);
    switch (s.kind) {
      case 'sine': {
        const period = ms(s.period, 60_000);
        return (
          (s.offset ?? 0) +
          (s.amplitude ?? 1) * Math.sin((2 * Math.PI * t) / period + (s.phase ?? 0))
        );
      }
      case 'ramp': {
        const min = s.min ?? 0;
        const max = s.max ?? 100;
        return min + (max - min) * ((t % ms(s.period, 60_000)) / ms(s.period, 60_000));
      }
      case 'square': {
        const period = ms(s.period, 10_000);
        return (t % period) / period < (s.duty ?? 0.5);
      }
      case 'noise': {
        // Box–Muller
        const u = Math.max(this.rnd(), 1e-12);
        const v = this.rnd();
        return (
          (s.mean ?? 0) + (s.stddev ?? 1) * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
        );
      }
      case 'random': {
        const min = s.min ?? 0;
        return min + ((s.max ?? 1) - min) * this.rnd();
      }
      case 'counter':
        return Math.floor(t / ms(s.everyMs, 1000)) * (s.step ?? 1);
      case 'memory':
        return this.memory.get(address) ?? 0;
      case 'tank':
        return this.tankLevel.get(address) ?? 0;
    }
  }

  async read(items: ItemRef[]): Promise<ItemResult[]> {
    const now = this.ctx.now();
    if (this.connectedAt === undefined) throw new Error('Not connected');
    if (this.inOutage(now)) throw new Error('Simulated communication outage');
    this.step(now);
    this.reads++;
    return items.map((it) => {
      const value = this.evaluate(it.address, now);
      return value === undefined
        ? { address: it.address, value: null, quality: 'bad', subQuality: 'config_error' }
        : { address: it.address, value, quality: 'good', timestamp: now };
    });
  }

  async write(item: ItemRef, value: TagValue): Promise<WriteResult> {
    if (this.connectedAt === undefined) return { ok: false, error: 'Not connected' };
    const s = this.opts.signals?.[item.address];
    if (!s) return { ok: false, error: `Unknown address "${item.address}"` };
    if (s.kind !== 'memory')
      return { ok: false, error: `Signal "${item.address}" is not writable` };
    this.memory.set(item.address, value);
    return { ok: true };
  }

  diagnostics() {
    return {
      details: {
        signals: Object.keys(this.opts.signals ?? {}).length,
        reads: this.reads,
        outage: this.connectedAt !== undefined && this.inOutage(this.ctx.now()),
      },
    };
  }
}

export const simulatorFactory: DriverFactory = {
  protocol: 'simulator',
  workerEntry: import.meta.url,
  optionsSchema: {
    type: 'object',
    properties: {
      seed: { type: 'integer' },
      signals: { type: 'object' },
      outage: {
        type: 'object',
        required: ['afterMs', 'forMs'],
        properties: { afterMs: { type: 'number' }, forMs: { type: 'number' } },
      },
    },
  },
  create: (ctx, options) => new SimulatorDriver(ctx, options as SimulatorOptions),
};

export default definePlugin({
  register(host) {
    host.registerDriver(simulatorFactory);
  },
});
