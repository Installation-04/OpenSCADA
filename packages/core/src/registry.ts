import type { Quality, SubQuality, TagValue } from '@openscada/plugin-api';
import type { TagSnapshot } from '@openscada/protocol';
import type { EventBus } from './events.js';
import type { RefValue } from './expression.js';
import type { TagDef } from './types.js';

interface Entry {
  def: TagDef;
  snap: TagSnapshot;
  /** Value before the most recent value change (for `prev()` in expressions). */
  prev?: TagValue;
  /** Last time any update (even unchanged) was received; drives stale detection. */
  updatedAt: number;
}

export interface TagUpdate {
  value: TagValue;
  quality: Quality;
  subQuality?: SubQuality;
  /** Source timestamp if known, else now. */
  timestamp?: number;
}

/** Source of truth for current tag values. Emits `tag.changed` only on value/quality changes. */
export class TagRegistry {
  private entries = new Map<string, Entry>();

  constructor(
    private readonly bus: EventBus,
    private readonly now: () => number = Date.now,
  ) {}

  define(def: TagDef): void {
    const t = this.now();
    const hasInitial = def.initial !== undefined;
    this.entries.set(def.name, {
      def,
      updatedAt: t,
      snap: {
        name: def.name,
        value: hasInitial ? (def.initial as TagValue) : null,
        quality: hasInitial ? 'good' : 'bad',
        ...(hasInitial ? {} : { subQuality: 'not_connected' as const }),
        timestamp: t,
      },
    });
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  def(name: string): TagDef | undefined {
    return this.entries.get(name)?.def;
  }

  defs(): TagDef[] {
    return [...this.entries.values()].map((e) => e.def);
  }

  get(name: string): TagSnapshot | undefined {
    return this.entries.get(name)?.snap;
  }

  /** Snapshot plus previous value, for the expression engine. */
  ref(name: string): RefValue | undefined {
    const e = this.entries.get(name);
    if (!e) return undefined;
    return {
      value: e.snap.value,
      quality: e.snap.quality,
      ...(e.snap.subQuality ? { subQuality: e.snap.subQuality } : {}),
      ...(e.prev !== undefined ? { prev: e.prev } : {}),
    };
  }

  all(): TagSnapshot[] {
    return [...this.entries.values()].map((e) => e.snap);
  }

  /** Returns true if the snapshot changed (and an event was emitted). */
  update(name: string, u: TagUpdate): boolean {
    const e = this.entries.get(name);
    if (!e) return false;
    const t = this.now();
    e.updatedAt = t;
    const prev = e.snap;
    if (prev.value === u.value && prev.quality === u.quality && prev.subQuality === u.subQuality) {
      return false;
    }
    // Deadband: ignore small numeric moves while quality is unchanged.
    if (
      typeof u.value === 'number' &&
      typeof prev.value === 'number' &&
      prev.quality === u.quality &&
      prev.subQuality === u.subQuality
    ) {
      const { def } = e;
      let db = def.deadbandAbs ?? 0;
      if (def.deadbandPct !== undefined && def.min !== undefined && def.max !== undefined) {
        db = Math.max(db, ((def.max - def.min) * def.deadbandPct) / 100);
      }
      if (db > 0 && Math.abs(u.value - prev.value) < db) return false;
    }
    if (prev.value !== u.value) e.prev = prev.value;
    const snap: TagSnapshot = {
      name,
      value: u.value,
      quality: u.quality,
      ...(u.subQuality ? { subQuality: u.subQuality } : {}),
      timestamp: u.timestamp ?? t,
    };
    e.snap = snap;
    this.bus.emit('tag.changed', snap);
    return true;
  }

  /**
   * Confirms that a good value is still current without publishing a change. Used for
   * subscription-based drivers, which only send updates when a value changes.
   */
  touch(name: string): void {
    const e = this.entries.get(name);
    if (e && e.snap.quality === 'good') e.updatedAt = this.now();
  }

  /** Marks connection-bound tags `stale` when no update arrived within `staleAfterMs(def)`. */
  checkStale(staleAfterMs: (def: TagDef) => number): void {
    const t = this.now();
    for (const e of this.entries.values()) {
      if (!e.def.connection || e.snap.quality !== 'good') continue;
      if (t - e.updatedAt > staleAfterMs(e.def)) {
        const keep = e.updatedAt;
        this.update(e.def.name, {
          value: e.snap.value,
          quality: 'stale',
          subQuality: 'stale',
          timestamp: e.snap.timestamp,
        });
        e.updatedAt = keep;
      }
    }
  }
}
