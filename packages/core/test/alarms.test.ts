import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlarmEvent } from '@openscada/protocol';
import {
  AlarmEngine,
  EventBus,
  MemoryJournal,
  TagRegistry,
  journalToCsv,
  silentLogger,
  type AlarmDef,
  type TagDef,
} from '../src/index.js';

const tag = (name: string, type: TagDef['type'] = 'float32'): TagDef => ({
  name,
  type,
  access: 'read',
  scanMs: 1000,
  groups: [],
  initial: type === 'bool' ? false : 0,
});

const alarm = (over: Partial<AlarmDef> & Pick<AlarmDef, 'name' | 'type'>): AlarmDef => ({
  priority: 'medium',
  enabled: true,
  onDelayMs: 0,
  offDelayMs: 0,
  ackRequired: true,
  hysteresis: 0,
  perMs: 1000,
  windowMs: 10_000,
  escalate: [],
  ...over,
});

function setup(
  defs: AlarmDef[],
  tags: TagDef[] = [tag('L'), tag('SP'), tag('B', 'bool'), tag('X')],
) {
  const bus = new EventBus();
  const registry = new TagRegistry(bus);
  tags.forEach((t) => registry.define(t));
  const journal = new MemoryJournal();
  const engine = new AlarmEngine({ registry, bus, journal, logger: silentLogger }, defs);
  const events: AlarmEvent[] = [];
  bus.on('alarm.event', (e) => events.push(e));
  engine.start();
  const set = (
    name: string,
    value: number | boolean | null,
    quality: 'good' | 'bad' | 'stale' = 'good',
  ) => registry.update(name, { value, quality });
  return { engine, set, events, journal, registry, bus };
}

describe('alarm state machine', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('goes normal → active_unack → active_ack → normal', () => {
    const { engine, set, events } = setup([
      alarm({
        name: 'High',
        type: 'limit',
        tag: 'L',
        condition: 'high',
        limit: 80,
        priority: 'high',
      }),
    ]);
    set('L', 50);
    expect(engine.list()).toEqual([]);
    set('L', 85);
    expect(engine.list()[0]).toMatchObject({
      name: 'High',
      state: 'active_unack',
      value: 85,
      limit: 80,
      count: 1,
    });
    expect(engine.ack('High', 'alice', 'seen')).toEqual({ ok: true });
    expect(engine.get('High')).toMatchObject({ state: 'active_ack', ackedBy: 'alice' });
    set('L', 70);
    expect(engine.get('High')!.state).toBe('normal');
    expect(events.map((e) => e.event)).toEqual(['activate', 'ack', 'rtn']);
    expect(events[1]).toMatchObject({ user: 'alice', comment: 'seen' });
  });

  it('keeps an unacknowledged alarm as rtn_unack after the value returns, until acknowledged', () => {
    const { engine, set, events } = setup([
      alarm({ name: 'High', type: 'limit', tag: 'L', condition: 'high', limit: 80 }),
    ]);
    set('L', 90);
    set('L', 10);
    expect(engine.get('High')!.state).toBe('rtn_unack');
    expect(engine.list()).toHaveLength(1);
    engine.ack('High', 'bob');
    expect(engine.get('High')!.state).toBe('normal');
    expect(events.map((e) => e.event)).toEqual(['activate', 'rtn', 'rtn_ack']);
  });

  it('re-activates from rtn_unack and counts activations', () => {
    const { engine, set } = setup([
      alarm({ name: 'High', type: 'limit', tag: 'L', condition: 'high', limit: 80 }),
    ]);
    set('L', 90);
    set('L', 10);
    set('L', 95);
    expect(engine.get('High')).toMatchObject({ state: 'active_unack', count: 2 });
  });

  it('refuses to acknowledge unknown or idle alarms', () => {
    const { engine } = setup([
      alarm({ name: 'High', type: 'limit', tag: 'L', condition: 'high', limit: 80 }),
    ]);
    expect(engine.ack('Nope', 'u').ok).toBe(false);
    expect(engine.ack('High', 'u').ok).toBe(false);
  });

  it('with ackRequired=false is acknowledged on activation and clears itself', () => {
    const { engine, set } = setup([
      alarm({
        name: 'Info',
        type: 'state',
        tag: 'B',
        when: true,
        priority: 'advisory',
        ackRequired: false,
      }),
    ]);
    set('B', true);
    expect(engine.get('Info')!.state).toBe('active_ack');
    set('B', false);
    expect(engine.get('Info')!.state).toBe('normal');
  });

  it('acknowledges everything at once', () => {
    const { engine, set } = setup([
      alarm({ name: 'A1', type: 'limit', tag: 'L', condition: 'high', limit: 10 }),
      alarm({ name: 'A2', type: 'limit', tag: 'X', condition: 'high', limit: 10 }),
    ]);
    set('L', 20);
    set('X', 20);
    expect(engine.ackAll('carol')).toBe(2);
    expect(engine.list().every((a) => a.state === 'active_ack')).toBe(true);
  });
});

describe('alarm conditions', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('applies hysteresis on high and low limits', () => {
    const { engine, set } = setup([
      alarm({
        name: 'High',
        type: 'limit',
        tag: 'L',
        condition: 'high',
        limit: 80,
        hysteresis: 5,
        ackRequired: false,
      }),
      alarm({
        name: 'Low',
        type: 'limit',
        tag: 'X',
        condition: 'low',
        limit: 20,
        hysteresis: 5,
        ackRequired: false,
      }),
    ]);
    set('L', 81);
    set('L', 77); // still within hysteresis band
    expect(engine.get('High')!.state).toBe('active_ack');
    set('L', 74.9);
    expect(engine.get('High')!.state).toBe('normal');
    set('X', 19);
    set('X', 24);
    expect(engine.get('Low')!.state).toBe('active_ack');
    set('X', 25.1);
    expect(engine.get('Low')!.state).toBe('normal');
  });

  it('honours on-delay and off-delay, cancelling when the condition flips back', () => {
    const { engine, set } = setup([
      alarm({
        name: 'High',
        type: 'limit',
        tag: 'L',
        condition: 'high',
        limit: 80,
        onDelayMs: 2000,
        offDelayMs: 3000,
        ackRequired: false,
      }),
    ]);
    set('L', 90);
    vi.advanceTimersByTime(1500);
    set('L', 10); // gone before the on-delay elapsed: no alarm
    vi.advanceTimersByTime(5000);
    expect(engine.get('High')!.count).toBe(0);
    set('L', 90);
    vi.advanceTimersByTime(2000);
    expect(engine.get('High')!.state).toBe('active_ack');
    set('L', 10);
    vi.advanceTimersByTime(2000);
    set('L', 90); // came back before the off-delay elapsed: stays active, same occurrence
    vi.advanceTimersByTime(5000);
    expect(engine.get('High')).toMatchObject({ state: 'active_ack', count: 1 });
    set('L', 10);
    vi.advanceTimersByTime(3000);
    expect(engine.get('High')!.state).toBe('normal');
  });

  it('holds its state on bad or stale data for limit alarms', () => {
    const { engine, set } = setup([
      alarm({
        name: 'High',
        type: 'limit',
        tag: 'L',
        condition: 'high',
        limit: 80,
        ackRequired: false,
      }),
    ]);
    set('L', 90);
    set('L', null, 'bad');
    expect(engine.get('High')!.state).toBe('active_ack');
    set('L', 10);
    expect(engine.get('High')!.state).toBe('normal');
    set('L', 90);
    set('L', 10, 'stale');
    expect(engine.get('High')!.state).toBe('active_ack'); // stale 10 is not trusted
  });

  it('raises quality alarms on bad or stale data', () => {
    const { engine, set } = setup([
      alarm({ name: 'Comm', type: 'quality', tag: 'L', ackRequired: false }),
    ]);
    set('L', null, 'bad');
    expect(engine.get('Comm')!.state).toBe('active_ack');
    set('L', 5);
    expect(engine.get('Comm')!.state).toBe('normal');
  });

  it('supports state alarms', () => {
    const { engine, set } = setup([
      alarm({ name: 'Run', type: 'state', tag: 'B', when: false, ackRequired: false }),
    ]);
    set('B', true);
    expect(engine.get('Run')!.state).toBe('normal');
    set('B', false);
    expect(engine.get('Run')!.state).toBe('active_ack');
  });

  it('supports deviation alarms against a constant and a tag setpoint', () => {
    const { engine, set } = setup([
      alarm({
        name: 'DevConst',
        type: 'deviation',
        tag: 'L',
        setpoint: 50,
        condition: 'either',
        limit: 10,
        ackRequired: false,
      }),
      alarm({
        name: 'DevTag',
        type: 'deviation',
        tag: 'L',
        setpoint: 'SP',
        condition: 'above',
        limit: 5,
        ackRequired: false,
      }),
    ]);
    set('SP', 60);
    set('L', 62);
    expect(engine.get('DevConst')!.state).toBe('active_ack'); // |62-50| > 10
    expect(engine.get('DevTag')!.state).toBe('normal'); // 2 above, limit 5
    set('L', 66);
    expect(engine.get('DevTag')!.state).toBe('active_ack');
    set('L', 40); // below setpoint is not "above"
    expect(engine.get('DevTag')!.state).toBe('normal');
  });

  it('supports rate-of-change alarms, clearing when the signal settles', () => {
    const { engine, set } = setup([
      alarm({
        name: 'Rise',
        type: 'rate',
        tag: 'L',
        condition: 'rising',
        limit: 5,
        perMs: 1000,
        windowMs: 4000,
        ackRequired: false,
      }),
    ]);
    set('L', 10);
    vi.advanceTimersByTime(1000);
    set('L', 30); // +20 over 1 s
    expect(engine.get('Rise')!.state).toBe('active_ack');
    vi.advanceTimersByTime(10_000); // no changes: the rate falls to 0 within the window
    expect(engine.get('Rise')!.state).toBe('normal');
  });

  it('supports expression alarms', () => {
    const { engine, set } = setup([
      alarm({
        name: 'Combo',
        type: 'expression',
        expression: '{L} > 50 and {B}',
        ackRequired: false,
      }),
    ]);
    set('L', 60);
    expect(engine.get('Combo')!.state).toBe('normal');
    set('B', true);
    expect(engine.get('Combo')!.state).toBe('active_ack');
  });

  it('ignores disabled alarms', () => {
    const { engine, set } = setup([
      alarm({ name: 'Off', type: 'limit', tag: 'L', condition: 'high', limit: 1, enabled: false }),
    ]);
    set('L', 100);
    expect(engine.list(true)[0]).toMatchObject({ name: 'Off', state: 'normal' });
  });
});

describe('first-out, ordering, escalation, journal', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const grp = (name: string, tagName: string, group: string) =>
    alarm({ name, type: 'limit', tag: tagName, condition: 'high', limit: 10, group });

  it('flags only the first alarm that activates in a group', () => {
    const { engine, set } = setup([
      grp('A', 'L', 'G'),
      grp('B', 'X', 'G'),
      alarm({ name: 'Solo', type: 'limit', tag: 'SP', condition: 'high', limit: 10 }),
    ]);
    set('X', 20);
    set('L', 20);
    set('SP', 20);
    expect(engine.get('B')).toMatchObject({ firstOut: true, seq: 1 });
    expect(engine.get('A')).toMatchObject({ firstOut: false, seq: 2 });
    expect(engine.get('Solo')!.firstOut).toBe(false); // no group → no first-out
  });

  it('starts a new first-out once the group has cleared', () => {
    const { engine, set } = setup([grp('A', 'L', 'G'), grp('B', 'X', 'G')]);
    set('L', 20);
    set('X', 20);
    set('L', 0);
    set('X', 0);
    engine.ackAll('u');
    expect(engine.list()).toEqual([]);
    set('X', 20);
    expect(engine.get('B')!.firstOut).toBe(true);
    set('L', 20);
    expect(engine.get('A')!.firstOut).toBe(false);
  });

  it('lists unacknowledged alarms first, then by priority and activation order', () => {
    const { engine, set } = setup([
      alarm({
        name: 'Low1',
        type: 'limit',
        tag: 'L',
        condition: 'high',
        limit: 1,
        priority: 'low',
      }),
      alarm({
        name: 'Crit',
        type: 'limit',
        tag: 'X',
        condition: 'high',
        limit: 1,
        priority: 'critical',
      }),
      alarm({
        name: 'High1',
        type: 'limit',
        tag: 'SP',
        condition: 'high',
        limit: 1,
        priority: 'high',
      }),
    ]);
    set('L', 5);
    set('SP', 5);
    set('X', 5);
    engine.ack('Crit', 'u');
    expect(engine.list().map((a) => a.name)).toEqual(['High1', 'Low1', 'Crit']);
  });

  it('escalates unacknowledged alarms, but not acknowledged ones', () => {
    const { set, events, engine } = setup([
      alarm({
        name: 'E',
        type: 'limit',
        tag: 'L',
        condition: 'high',
        limit: 1,
        escalate: [
          { afterMs: 5000, target: 'supervisor' },
          { afterMs: 10_000, target: 'manager' },
        ],
      }),
      alarm({
        name: 'F',
        type: 'limit',
        tag: 'X',
        condition: 'high',
        limit: 1,
        escalate: [{ afterMs: 5000, target: 'supervisor' }],
      }),
    ]);
    set('L', 5);
    set('X', 5);
    engine.ack('F', 'u');
    vi.advanceTimersByTime(6000);
    expect(events.filter((e) => e.event === 'escalate').map((e) => [e.alarm, e.target])).toEqual([
      ['E', 'supervisor'],
    ]);
    vi.advanceTimersByTime(5000);
    expect(events.filter((e) => e.event === 'escalate').map((e) => e.target)).toEqual([
      'supervisor',
      'manager',
    ]);
  });

  it('stops escalation when the alarm is acknowledged in time', () => {
    const { set, events, engine } = setup([
      alarm({
        name: 'E',
        type: 'limit',
        tag: 'L',
        condition: 'high',
        limit: 1,
        escalate: [{ afterMs: 5000, target: 'supervisor' }],
      }),
    ]);
    set('L', 5);
    vi.advanceTimersByTime(2000);
    engine.ack('E', 'u');
    vi.advanceTimersByTime(10_000);
    expect(events.some((e) => e.event === 'escalate')).toBe(false);
  });

  it('records events in the journal and exports them as safe CSV', async () => {
    const { set, engine, journal } = setup([
      alarm({
        name: '=EVIL',
        type: 'limit',
        tag: 'L',
        condition: 'high',
        limit: 1,
        description: 'Level, high',
        group: 'G',
      }),
    ]);
    set('L', 5);
    engine.ack('=EVIL', 'alice', 'ok "fine"');
    const events = await journal.query({});
    expect(events.map((e) => e.event)).toEqual(['ack', 'activate']); // newest first
    expect(await journal.query({ alarm: 'nope' })).toEqual([]);
    expect(await journal.query({ limit: 1 })).toHaveLength(1);
    const csv = journalToCsv(events);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe(
      'time,alarm,event,priority,group,state,value,user,comment,target,description',
    );
    expect(lines[1]).toMatch(
      /^\d{4}-\d\d-\d\dT.*,'=EVIL,activate,medium,G,active_unack,5,,,,"Level, high"$/,
    );
    expect(lines[2]).toContain('"ok ""fine"""');
  });

  it('keeps the journal bounded', async () => {
    const j = new MemoryJournal(3);
    for (let i = 1; i <= 5; i++) {
      j.append({
        id: i,
        time: i,
        alarm: 'a',
        event: 'activate',
        priority: 'low',
        state: 'active_unack',
      });
    }
    expect((await j.query({})).map((e) => e.id)).toEqual([5, 4, 3]);
    expect((await j.query({ from: 4 })).map((e) => e.id)).toEqual([5, 4]);
    expect((await j.query({ to: 5 })).map((e) => e.id)).toEqual([4, 3]);
  });
});
