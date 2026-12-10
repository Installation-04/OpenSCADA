import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlarmSnapshot } from '@openscada/protocol';
import {
  AlarmEngine,
  EventBus,
  HistoryRecorder,
  MemoryJournal,
  TagRegistry,
  loadProject,
  silentLogger,
  type AlarmDef,
  type HistorianStore,
  type HistorySample,
  type TagDef,
} from '../src/index.js';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tag = (
  name: string,
  history?: TagDef['history'],
  type: TagDef['type'] = 'float32',
): TagDef => ({
  name,
  type,
  access: 'read',
  scanMs: 1000,
  groups: [],
  initial: 0,
  ...(history ? { history } : {}),
});

class FakeStore implements HistorianStore {
  rows: HistorySample[] = [];
  fail = false;
  calls = 0;
  async append(s: HistorySample[]) {
    this.calls++;
    if (this.fail) throw new Error('db down');
    this.rows.push(...s);
  }
  async query() {
    return { bucketMs: 0, points: [] };
  }
  async prune() {
    return 0;
  }
}

function setup(tags: TagDef[], extra: { maxQueue?: number; batchSize?: number } = {}) {
  const bus = new EventBus();
  const registry = new TagRegistry(bus);
  tags.forEach((t) => registry.define(t));
  const store = new FakeStore();
  const rec = new HistoryRecorder({
    registry,
    bus,
    store,
    tags,
    logger: silentLogger,
    flushMs: 1000,
    ...extra,
  });
  rec.start();
  return { registry, store, rec };
}

describe('HistoryRecorder', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('records changes of historized tags only, in batches', async () => {
    const { registry, store, rec } = setup([tag('A', { mode: 'change', everyMs: 1000 }), tag('B')]);
    registry.update('A', { value: 1, quality: 'good' });
    registry.update('A', { value: 2, quality: 'good' });
    registry.update('B', { value: 9, quality: 'good' });
    expect(store.calls).toBe(0); // nothing written until the flush tick
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.rows.map((r) => [r.tag, r.value])).toEqual([
      ['A', 1],
      ['A', 2],
    ]);
    expect(rec.stats()).toMatchObject({ queued: 0, written: 2, dropped: 0 });
  });

  it('samples at a fixed interval and records quality transitions at once', async () => {
    const { registry, store } = setup([tag('A', { mode: 'interval', everyMs: 500 })]);
    registry.update('A', { value: 5, quality: 'good' }); // first quality seen → recorded
    await vi.advanceTimersByTimeAsync(2100);
    const periodic = store.rows.filter((r) => r.quality === 'good');
    expect(periodic.length).toBeGreaterThanOrEqual(3);
    registry.update('A', { value: 5, quality: 'bad' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.rows.some((r) => r.quality === 'bad')).toBe(true);
  });

  it('keeps samples while the database is down and writes them, in order, once it is back', async () => {
    const { registry, store, rec } = setup([tag('A', { mode: 'change', everyMs: 1000 })]);
    store.fail = true;
    registry.update('A', { value: 1, quality: 'good' });
    await vi.advanceTimersByTimeAsync(2500);
    registry.update('A', { value: 2, quality: 'good' });
    expect(rec.stats()).toMatchObject({ queued: 2, lastError: 'db down' });
    store.fail = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.rows.map((r) => r.value)).toEqual([1, 2]);
    expect(rec.stats()).toMatchObject({ queued: 0 });
    expect(rec.stats().lastError).toBeUndefined();
  });

  it('drops the oldest samples when the queue is full and counts them', async () => {
    const { registry, store, rec } = setup([tag('A', { mode: 'change', everyMs: 1000 })], {
      maxQueue: 3,
    });
    store.fail = true;
    for (let i = 1; i <= 5; i++) registry.update('A', { value: i, quality: 'good' });
    expect(rec.stats()).toMatchObject({ queued: 3, dropped: 2 });
    store.fail = false;
    await rec.flush();
    expect(store.rows.map((r) => r.value)).toEqual([3, 4, 5]);
  });

  it('flushes what is left on stop', async () => {
    const { registry, store, rec } = setup([tag('A', { mode: 'change', everyMs: 1000 })]);
    registry.update('A', { value: 7, quality: 'good' });
    await rec.stop();
    expect(store.rows).toHaveLength(1);
  });
});

describe('alarm restore', () => {
  const def: AlarmDef = {
    name: 'High',
    type: 'limit',
    tag: 'L',
    priority: 'high',
    enabled: true,
    onDelayMs: 0,
    offDelayMs: 0,
    ackRequired: true,
    condition: 'high',
    limit: 80,
    hysteresis: 0,
    perMs: 1000,
    windowMs: 10_000,
    escalate: [{ afterMs: 5000, target: 'supervisor' }],
  };
  const saved: AlarmSnapshot = {
    name: 'High',
    priority: 'high',
    state: 'active_unack',
    firstOut: false,
    seq: 7,
    count: 3,
    ackRequired: true,
    activatedAt: Date.now() - 1000,
    value: 90,
  };

  function engine(initial: number) {
    const bus = new EventBus();
    const registry = new TagRegistry(bus);
    registry.define({ ...tag('L'), initial });
    const journal = new MemoryJournal();
    const e = new AlarmEngine({ registry, bus, journal, logger: silentLogger }, [def]);
    const events: string[] = [];
    bus.on('alarm.event', (x) => events.push(`${x.id}:${x.event}`));
    return { e, registry, events };
  }

  beforeEach(() => vi.useFakeTimers({ now: Date.now() }));
  afterEach(() => vi.useRealTimers());

  it('keeps an unacknowledged alarm active, continues ids and counters, re-arms escalation', () => {
    const { e, events } = engine(90);
    expect(e.restore([saved], 41)).toBe(1);
    e.start();
    expect(e.list()[0]).toMatchObject({ state: 'active_unack', count: 3, seq: 7, value: 90 });
    expect(events).toEqual([]); // no duplicate "activate" for a condition that never cleared
    vi.advanceTimersByTime(4100); // 1 s already elapsed before the restart
    expect(events).toEqual(['42:escalate']);
    expect(e.ack('High', 'op').ok).toBe(true);
    expect(events.at(-1)).toBe('43:ack');
  });

  it('returns to normal (and journals it) when the condition cleared while down', () => {
    const { e, events } = engine(10);
    e.restore([saved], 5);
    e.start();
    expect(e.list()[0]?.state).toBe('rtn_unack');
    expect(events).toEqual(['6:rtn']);
  });

  it('ignores alarms that no longer exist in the configuration', () => {
    const { e } = engine(0);
    expect(e.restore([{ ...saved, name: 'Gone' }], 0)).toBe(0);
  });
});

describe('history and storage configuration', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-cfg-'));
    mkdirSync(path.join(dir, 'tags'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const project = (extra = '') =>
    writeFileSync(
      path.join(dir, 'openscada.yaml'),
      `schema: openscada/project/v1\nname: P\n${extra}`,
    );
  const tags = (body: string) =>
    writeFileSync(path.join(dir, 'tags', 't.yaml'), `schema: openscada/tags/v1\ntags:\n${body}`);

  it('parses storage defaults and durations in days', () => {
    project('storage:\n  driver: sqlite\n  retention: { history: 30d }\n');
    tags('  - { name: A, type: float32, initial: 0, history: true }\n');
    const p = loadProject(dir);
    expect(p.project.storage).toEqual({
      driver: 'sqlite',
      path: 'data/openscada.db',
      retention: {
        historyMs: 30 * 86_400_000,
        journalMs: 730 * 86_400_000,
        auditMs: 730 * 86_400_000,
      },
    });
    expect(p.tags[0]?.history).toEqual({ mode: 'change', everyMs: 1000 });
  });

  it('accepts retention 0 (forever) and no storage section', () => {
    project('storage: { driver: sqlite, retention: { history: 0, journal: 0 } }\n');
    tags('  - { name: A, type: float32, initial: 0 }\n');
    expect(loadProject(dir).project.storage?.retention).toEqual({
      historyMs: 0,
      journalMs: 0,
      auditMs: 730 * 86_400_000,
    });
    project();
    expect(loadProject(dir).project.storage).toBeUndefined();
  });

  it('rejects history on strings and interval mode without a period', () => {
    project();
    tags(
      '  - { name: S, type: string, initial: x, history: true }\n' +
        '  - { name: N, type: float32, initial: 0, history: { mode: interval } }\n',
    );
    expect(() => loadProject(dir)).toThrow(/not available for string tags[\s\S]*requires "every"/);
  });
});
