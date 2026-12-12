import type { CalcFunction, Logger, TagValue } from '@openscada/plugin-api';
import type { AlarmEvent, AlarmEventType, AlarmSnapshot, AlarmState } from '@openscada/protocol';
import { csvCell } from './csv.js';
import type { EventBus } from './events.js';
import { compile, evaluate, type CompiledExpression } from './expression.js';
import type { TagRegistry } from './registry.js';
import type { AlarmDef } from './types.js';

export interface JournalQuery {
  /** ms since epoch, inclusive */
  from?: number;
  /** ms since epoch, exclusive */
  to?: number;
  alarm?: string;
  /** Most recent events first; default 1000. */
  limit?: number;
}

/** Where alarm events are recorded. The SQL implementation arrives with the storage milestone. */
export interface AlarmJournal {
  append(event: AlarmEvent): void | Promise<void>;
  query(q: JournalQuery): Promise<AlarmEvent[]>;
  /** Highest event id stored, so that ids keep increasing across restarts. */
  lastId?(): Promise<number>;
}

export class MemoryJournal implements AlarmJournal {
  private events: AlarmEvent[] = [];
  constructor(private readonly capacity = 10_000) {}

  append(e: AlarmEvent): void {
    this.events.push(e);
    if (this.events.length > this.capacity)
      this.events.splice(0, this.events.length - this.capacity);
  }

  async lastId(): Promise<number> {
    return this.events[this.events.length - 1]?.id ?? 0;
  }

  async query(q: JournalQuery): Promise<AlarmEvent[]> {
    const out: AlarmEvent[] = [];
    for (let i = this.events.length - 1; i >= 0 && out.length < (q.limit ?? 1000); i--) {
      const e = this.events[i] as AlarmEvent;
      if (q.from !== undefined && e.time < q.from) continue;
      if (q.to !== undefined && e.time >= q.to) continue;
      if (q.alarm !== undefined && e.alarm !== q.alarm) continue;
      out.push(e);
    }
    return out;
  }
}

const CSV_HEADER = [
  'time',
  'alarm',
  'event',
  'priority',
  'group',
  'state',
  'value',
  'user',
  'comment',
  'target',
  'description',
];

/** Journal export. Oldest event first; text cells are protected against spreadsheet formula injection. */
export function journalToCsv(events: AlarmEvent[]): string {
  const rows = [...events]
    .reverse()
    .map((e) =>
      [
        csvCell(new Date(e.time).toISOString(), false),
        csvCell(e.alarm),
        csvCell(e.event, false),
        csvCell(e.priority, false),
        csvCell(e.group),
        csvCell(e.state, false),
        typeof e.value === 'number'
          ? csvCell(e.value, false)
          : csvCell(e.value === undefined ? undefined : String(e.value)),
        csvCell(e.user),
        csvCell(e.comment),
        csvCell(e.target),
        csvCell(e.description),
      ].join(','),
    );
  return [CSV_HEADER.join(','), ...rows].join('\r\n') + '\r\n';
}

interface Instance {
  def: AlarmDef;
  compiled?: CompiledExpression;
  state: AlarmState;
  /** Condition state before delays are applied (latched for hysteresis). */
  raw: boolean;
  seq: number;
  count: number;
  value?: TagValue;
  activatedAt?: number;
  ackedAt?: number;
  ackedBy?: string;
  returnedAt?: number;
  firstOut: boolean;
  onTimer?: NodeJS.Timeout;
  offTimer?: NodeJS.Timeout;
  escTimers: NodeJS.Timeout[];
  samples: Array<{ t: number; v: number }>;
}

const isActive = (s: AlarmState) => s === 'active_unack' || s === 'active_ack';

/** Higher x is "worse"; stays true until x drops below limit − hysteresis. */
const exceeds = (x: number, limit: number, hyst: number, was: boolean) =>
  was ? x >= limit - hyst : x > limit;

export interface AlarmEngineOptions {
  registry: TagRegistry;
  bus: EventBus;
  journal: AlarmJournal;
  functions?: ReadonlyMap<string, CalcFunction>;
  logger: Logger;
  now?: () => number;
}

/**
 * Alarm state machine inspired by ISA-18.2:
 *   normal → active_unack → active_ack → normal
 *                 ↓ (returns before ack)
 *            rtn_unack → (ack) → normal
 * Conditions use hysteresis and on/off delays; bad data never raises or clears a limit alarm
 * (the state is held) — use a `quality` alarm to be told about bad data.
 */
export class AlarmEngine {
  private inst = new Map<string, Instance>();
  private byTag = new Map<string, Instance[]>();
  private seq = 0;
  private eventId = 0;
  private off: (() => void) | undefined;
  private rateTimer: NodeJS.Timeout | undefined;
  private readonly now: () => number;

  constructor(
    private readonly o: AlarmEngineOptions,
    defs: AlarmDef[],
  ) {
    this.now = o.now ?? Date.now;
    for (const def of defs) {
      const i: Instance = {
        def,
        state: 'normal',
        raw: false,
        seq: 0,
        count: 0,
        firstOut: false,
        escTimers: [],
        samples: [],
      };
      if (def.expression) i.compiled = compile(def.expression, o.functions);
      this.inst.set(def.name, i);
      const refs = new Set<string>();
      if (def.tag) refs.add(def.tag);
      if (typeof def.setpoint === 'string') refs.add(def.setpoint);
      for (const r of i.compiled?.refs ?? []) refs.add(r);
      for (const r of refs) this.byTag.set(r, [...(this.byTag.get(r) ?? []), i]);
    }
  }

  start(): void {
    this.off = this.o.bus.on('tag.changed', (s) => {
      for (const i of this.byTag.get(s.name) ?? []) this.evaluate(i);
    });
    for (const i of this.inst.values()) this.evaluate(i);
    // Rate-of-change alarms must be re-evaluated even when the tag stops changing.
    if ([...this.inst.values()].some((i) => i.def.type === 'rate')) {
      this.rateTimer = setInterval(() => {
        for (const i of this.inst.values()) if (i.def.type === 'rate') this.evaluate(i);
      }, 500);
      this.rateTimer.unref();
    }
  }

  stop(): void {
    this.off?.();
    clearInterval(this.rateTimer);
    for (const i of this.inst.values()) {
      clearTimeout(i.onTimer);
      clearTimeout(i.offTimer);
      i.escTimers.forEach(clearTimeout);
      i.escTimers = [];
    }
  }

  private cond(i: Instance): boolean | undefined {
    const d = i.def;
    const reg = this.o.registry;
    if (d.type === 'expression') {
      const r = evaluate(i.compiled as CompiledExpression, {
        get: (n) => reg.ref(n),
        ...(this.o.functions ? { functions: this.o.functions } : {}),
      });
      if (r.quality === 'bad' || r.quality === 'stale' || r.value === null) return undefined;
      return typeof r.value === 'boolean'
        ? r.value
        : typeof r.value === 'number'
          ? r.value !== 0
          : undefined;
    }
    const ref = reg.ref(d.tag as string);
    if (!ref) return undefined;
    if (d.type === 'quality') return ref.quality === 'bad' || ref.quality === 'stale';
    if (ref.quality === 'bad' || ref.quality === 'stale' || ref.value === null) return undefined;
    if (d.type === 'state') return ref.value === d.when;
    if (typeof ref.value !== 'number') return undefined;
    const v = ref.value;
    const hyst = d.hysteresis;
    const limit = d.limit as number;
    switch (d.type) {
      case 'limit':
        return d.condition === 'low'
          ? exceeds(-v, -limit, hyst, i.raw)
          : exceeds(v, limit, hyst, i.raw);
      case 'deviation': {
        let sp: number;
        if (typeof d.setpoint === 'number') sp = d.setpoint;
        else {
          const s = reg.ref(d.setpoint as string);
          if (!s || s.quality === 'bad' || typeof s.value !== 'number') return undefined;
          sp = s.value;
        }
        const dev = v - sp;
        const x = d.condition === 'below' ? -dev : d.condition === 'above' ? dev : Math.abs(dev);
        return exceeds(x, limit, hyst, i.raw);
      }
      case 'rate': {
        const t = this.now();
        i.samples.push({ t, v });
        while (i.samples.length > 1 && (i.samples[0] as { t: number }).t < t - d.windowMs)
          i.samples.shift();
        const first = i.samples[0] as { t: number; v: number };
        if (t - first.t <= 0) return i.raw;
        const rate = ((v - first.v) / (t - first.t)) * d.perMs;
        const x =
          d.condition === 'falling' ? -rate : d.condition === 'rising' ? rate : Math.abs(rate);
        return exceeds(x, limit, hyst, i.raw);
      }
      default:
        return undefined;
    }
  }

  private evaluate(i: Instance): void {
    if (!i.def.enabled) return;
    const c = this.cond(i);
    if (c === undefined || c === i.raw) return;
    i.raw = c;
    if (c) {
      clearTimeout(i.offTimer);
      i.offTimer = undefined;
      if (isActive(i.state)) return;
      if (i.def.onDelayMs <= 0) this.activate(i);
      else {
        i.onTimer = setTimeout(() => {
          i.onTimer = undefined;
          if (i.raw && !isActive(i.state)) this.activate(i);
        }, i.def.onDelayMs);
      }
    } else {
      clearTimeout(i.onTimer);
      i.onTimer = undefined;
      if (!isActive(i.state)) return;
      if (i.def.offDelayMs <= 0) this.returnToNormal(i);
      else {
        i.offTimer = setTimeout(() => {
          i.offTimer = undefined;
          if (!i.raw && isActive(i.state)) this.returnToNormal(i);
        }, i.def.offDelayMs);
      }
    }
  }

  private currentValue(i: Instance): TagValue | undefined {
    const tag = i.def.tag;
    return tag ? (this.o.registry.get(tag)?.value ?? undefined) : undefined;
  }

  private activate(i: Instance): void {
    const d = i.def;
    i.state = d.ackRequired ? 'active_unack' : 'active_ack';
    i.activatedAt = this.now();
    i.value = this.currentValue(i);
    delete i.ackedAt;
    delete i.ackedBy;
    delete i.returnedAt;
    i.seq = ++this.seq;
    i.count++;
    if (d.group) {
      const others = [...this.inst.values()].filter((x) => x !== i && x.def.group === d.group);
      if (!others.some((x) => isActive(x.state))) {
        i.firstOut = true;
        for (const x of others) {
          if (x.firstOut) {
            x.firstOut = false;
            this.changed(x);
          }
        }
      } else i.firstOut = false;
    }
    this.record(i, 'activate');
    this.armEscalation(i);
  }

  /** Escalation steps are relative to the activation time (also after a restore). */
  private armEscalation(i: Instance): void {
    const since = i.activatedAt ?? this.now();
    i.def.escalate.forEach((step, idx) => {
      const t = setTimeout(
        () => {
          if (i.state === 'active_unack') this.record(i, 'escalate', { target: step.target });
        },
        Math.max(0, step.afterMs - (this.now() - since)),
      );
      t.unref?.();
      i.escTimers[idx] = t;
    });
  }

  /**
   * Re-installs the persisted state after a restart (call before `start()`). Alarms that are still
   * active are assumed to still hold their condition until the first evaluation says otherwise,
   * so a condition that cleared while the server was down produces a normal "return" event.
   * Unknown alarm names (removed from the configuration) are ignored.
   */
  restore(saved: AlarmSnapshot[], lastEventId: number): number {
    this.eventId = Math.max(this.eventId, lastEventId);
    let n = 0;
    for (const s of saved) {
      const i = this.inst.get(s.name);
      if (!i) continue;
      this.seq = Math.max(this.seq, s.seq);
      i.count = s.count;
      i.seq = s.seq;
      if (s.state === 'normal') continue;
      i.state = s.state;
      i.raw = isActive(s.state);
      i.firstOut = s.firstOut;
      if (s.value !== undefined) i.value = s.value;
      if (s.activatedAt !== undefined) i.activatedAt = s.activatedAt;
      if (s.ackedAt !== undefined) i.ackedAt = s.ackedAt;
      if (s.ackedBy) i.ackedBy = s.ackedBy;
      if (s.returnedAt !== undefined) i.returnedAt = s.returnedAt;
      if (s.state === 'active_unack') this.armEscalation(i);
      n++;
    }
    return n;
  }

  private clearEscalation(i: Instance): void {
    i.escTimers.forEach(clearTimeout);
    i.escTimers = [];
  }

  private returnToNormal(i: Instance): void {
    i.returnedAt = this.now();
    this.clearEscalation(i);
    i.state = i.state === 'active_unack' && i.def.ackRequired ? 'rtn_unack' : 'normal';
    if (i.state === 'normal') i.firstOut = false;
    this.record(i, 'rtn');
  }

  ack(name: string, user: string, comment?: string): { ok: boolean; error?: string } {
    const i = this.inst.get(name);
    if (!i) return { ok: false, error: 'Unknown alarm' };
    if (i.state === 'active_unack') {
      i.state = 'active_ack';
      i.ackedAt = this.now();
      i.ackedBy = user;
      this.clearEscalation(i);
      this.record(i, 'ack', { user, ...(comment ? { comment } : {}) });
      return { ok: true };
    }
    if (i.state === 'rtn_unack') {
      i.state = 'normal';
      i.firstOut = false;
      i.ackedAt = this.now();
      i.ackedBy = user;
      this.record(i, 'rtn_ack', { user, ...(comment ? { comment } : {}) });
      return { ok: true };
    }
    return { ok: false, error: 'Alarm is not waiting for acknowledgement' };
  }

  ackAll(user: string, comment?: string): number {
    let n = 0;
    for (const i of this.inst.values()) {
      if (
        (i.state === 'active_unack' || i.state === 'rtn_unack') &&
        this.ack(i.def.name, user, comment).ok
      )
        n++;
    }
    return n;
  }

  private snapshot(i: Instance): AlarmSnapshot {
    const d = i.def;
    return {
      name: d.name,
      ...(d.description ? { description: d.description } : {}),
      ...(d.tag ? { tag: d.tag } : {}),
      priority: d.priority,
      ...(d.group ? { group: d.group } : {}),
      state: i.state,
      ...(i.value !== undefined ? { value: i.value } : {}),
      ...(d.limit !== undefined ? { limit: d.limit } : {}),
      ...(i.activatedAt !== undefined ? { activatedAt: i.activatedAt } : {}),
      ...(i.ackedAt !== undefined ? { ackedAt: i.ackedAt } : {}),
      ...(i.ackedBy ? { ackedBy: i.ackedBy } : {}),
      ...(i.returnedAt !== undefined ? { returnedAt: i.returnedAt } : {}),
      firstOut: i.firstOut,
      seq: i.seq,
      count: i.count,
      ackRequired: d.ackRequired,
    };
  }

  private changed(i: Instance): void {
    this.o.bus.emit('alarm.changed', this.snapshot(i));
  }

  private record(i: Instance, event: AlarmEventType, extra: Partial<AlarmEvent> = {}): void {
    const e: AlarmEvent = {
      id: ++this.eventId,
      time: this.now(),
      alarm: i.def.name,
      event,
      priority: i.def.priority,
      ...(i.def.group ? { group: i.def.group } : {}),
      ...(i.def.description ? { description: i.def.description } : {}),
      state: i.state,
      ...(i.value !== undefined ? { value: i.value } : {}),
      ...extra,
    };
    Promise.resolve(this.o.journal.append(e)).catch((err: unknown) =>
      this.o.logger.error('alarm journal write failed', {
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    this.o.bus.emit('alarm.event', e);
    this.changed(i);
  }

  /** Alarms that are not normal (or all configured alarms), most urgent first. */
  list(includeNormal = false): AlarmSnapshot[] {
    const prio = { critical: 0, high: 1, medium: 2, low: 3, advisory: 4 } as const;
    const unack = (s: AlarmState) => (s === 'active_unack' || s === 'rtn_unack' ? 0 : 1);
    return [...this.inst.values()]
      .filter((i) => includeNormal || i.state !== 'normal')
      .map((i) => this.snapshot(i))
      .sort(
        (a, b) =>
          unack(a.state) - unack(b.state) || prio[a.priority] - prio[b.priority] || a.seq - b.seq,
      );
  }

  get(name: string): AlarmSnapshot | undefined {
    const i = this.inst.get(name);
    return i ? this.snapshot(i) : undefined;
  }
}
