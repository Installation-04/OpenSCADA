import { describe, expect, it } from 'vitest';
import type { IntegrationAlarmEvent } from '@openscada/plugin-api';
import {
  Dispatcher,
  PermanentError,
  formatEvent,
  type Message,
  type RouteOptions,
} from '../src/index.js';

const logger = { debug() {}, info() {}, warn() {}, error() {} };

function harness(opts: RouteOptions, send: (m: Message) => Promise<void>) {
  let now = 1_000_000;
  const timers: Array<{ at: number; fn: () => void }> = [];
  const d = new Dispatcher(opts, {
    name: 'n',
    logger,
    now: () => now,
    send,
    setTimer: (fn, ms) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      const i = timers.indexOf(t as never);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  d.start();
  return {
    d,
    advance: async (ms: number) => {
      now += ms;
      for (const t of timers.filter((x) => x.at <= now)) {
        timers.splice(timers.indexOf(t), 1);
        t.fn();
      }
      await tick();
    },
    timers,
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

let id = 0;
const ev = (o: Partial<IntegrationAlarmEvent> = {}): IntegrationAlarmEvent => ({
  id: ++id,
  time: 1_700_000_000_000,
  alarm: 'Tank/High',
  event: 'activate',
  priority: 'high',
  ...o,
});

describe('routing', () => {
  const none = async () => undefined;
  it('sends activation and escalation of medium priority and above by default', () => {
    const { d } = harness({}, none);
    expect(d.accepts(ev())).toBe(true);
    expect(d.accepts(ev({ event: 'escalate', target: 'oncall' }))).toBe(true);
    expect(d.accepts(ev({ event: 'ack' }))).toBe(false);
    expect(d.accepts(ev({ event: 'rtn' }))).toBe(false);
    expect(d.accepts(ev({ priority: 'low' }))).toBe(false);
    expect(d.accepts(ev({ priority: 'medium' }))).toBe(true);
  });
  it('filters by event, priority, group and escalation target', () => {
    const { d } = harness(
      { events: ['escalate', 'rtn'], minPriority: 'high', groups: ['Tank'], targets: ['oncall'] },
      none,
    );
    expect(d.accepts(ev({ event: 'activate', group: 'Tank' }))).toBe(false);
    expect(d.accepts(ev({ event: 'rtn', group: 'Tank' }))).toBe(true);
    expect(d.accepts(ev({ event: 'rtn', group: 'Pump' }))).toBe(false);
    expect(d.accepts(ev({ event: 'rtn' }))).toBe(false); // no group
    expect(d.accepts(ev({ event: 'escalate', group: 'Tank', target: 'oncall' }))).toBe(true);
    expect(d.accepts(ev({ event: 'escalate', group: 'Tank', target: 'manager' }))).toBe(false);
    expect(d.accepts(ev({ event: 'escalate', group: 'Tank' }))).toBe(false);
    expect(
      d.accepts(ev({ event: 'escalate', group: 'Tank', target: 'oncall', priority: 'medium' })),
    ).toBe(false);
  });
  it('a target list does not restrict plain activations', () => {
    const { d } = harness({ events: ['activate', 'escalate'], targets: ['oncall'] }, none);
    expect(d.accepts(ev())).toBe(true);
  });
});

describe('formatting', () => {
  it('writes English and French messages with the key facts', () => {
    const e = ev({
      description: 'Tank high level',
      value: 92.5,
      group: 'Tank',
      event: 'escalate',
      target: 'oncall',
    });
    const en = formatEvent(e, 'plant', 'en');
    expect(en.subject).toBe('[HIGH] Tank high level: NOT ACKNOWLEDGED — ESCALATION');
    expect(en.text).toContain('Value: 92.5');
    expect(en.text).toContain('Escalated to: oncall');
    expect(en.data).toMatchObject({
      alarm: 'Tank/High',
      priority: 'high',
      target: 'oncall',
      source: 'plant',
    });
    expect(formatEvent(e, 'plant', 'fr').subject).toContain('NON ACQUITTÉE');
  });
  it('keeps free text on one line', () => {
    const m = formatEvent(ev({ description: 'a\nb\r\nc', comment: 'x\ny' }), 's', 'en');
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.text.split('\n').filter((l) => l.startsWith('Comment')).length).toBe(1);
  });
});

describe('delivery', () => {
  it('sends in order', async () => {
    const got: string[] = [];
    const { d } = harness({}, async (m) => void got.push(m.data.alarm));
    for (const n of ['A', 'B', 'C']) d.onEvent(ev({ alarm: n }));
    await tick();
    expect(got).toEqual(['A', 'B', 'C']);
    expect(d.sent).toBe(3);
  });

  it('retries a transient failure with a growing delay and keeps the order', async () => {
    const got: string[] = [];
    let fail = 2;
    const h = harness({}, async (m) => {
      if (m.data.alarm === 'A' && fail-- > 0) throw new Error('HTTP 503');
      got.push(m.data.alarm);
    });
    h.d.onEvent(ev({ alarm: 'A' }));
    h.d.onEvent(ev({ alarm: 'B' }));
    await tick();
    expect(got).toEqual([]);
    expect(h.d.lastError).toBe('HTTP 503');
    await h.advance(4_000);
    expect(got).toEqual([]); // first delay is 5 s
    await h.advance(1_500);
    expect(got).toEqual([]); // failed again: next delay is 10 s
    await h.advance(10_000);
    expect(got).toEqual(['A', 'B']);
    expect(h.d.lastError).toBeUndefined();
  });

  it('drops a message after maxAttempts and goes on with the next one', async () => {
    const got: string[] = [];
    const h = harness({ maxAttempts: 2 }, async (m) => {
      if (m.data.alarm === 'A') throw new Error('down');
      got.push(m.data.alarm);
    });
    h.d.onEvent(ev({ alarm: 'A' }));
    h.d.onEvent(ev({ alarm: 'B' }));
    await tick();
    await h.advance(6_000);
    expect(h.d.failed).toBe(1);
    expect(got).toEqual(['B']);
  });

  it('does not retry a permanent failure', async () => {
    let calls = 0;
    const h = harness({}, async () => {
      calls++;
      throw new PermanentError('HTTP 401');
    });
    h.d.onEvent(ev());
    await tick();
    await h.advance(60_000);
    expect(calls).toBe(1);
    expect(h.d.failed).toBe(1);
    expect(h.d.queued).toBe(0);
  });

  it('bounds the queue: the oldest message goes first', async () => {
    const h = harness({ maxQueue: 3, maxPerMinute: 100 }, async () => {
      throw new Error('down');
    });
    for (let i = 0; i < 6; i++) h.d.onEvent(ev({ alarm: `A${i}` }));
    await tick();
    expect(h.d.queued).toBe(3);
    expect(h.d.dropped).toBe(3);
  });

  it('turns a flood into one summary line', async () => {
    const got: Message[] = [];
    const h = harness({ maxPerMinute: 3 }, async (m) => void got.push(m));
    for (let i = 0; i < 10; i++) h.d.onEvent(ev({ alarm: `A${i}` }));
    await tick();
    expect(got.map((m) => m.data.alarm)).toEqual(['A0', 'A1', 'A2']);
    await h.advance(61_000);
    expect(got).toHaveLength(4);
    expect(got[3]?.subject).toBe('7 further notifications suppressed (rate limit)');
  });

  it('sends a test message at start when asked, and nothing after stop', async () => {
    const got: string[] = [];
    const h = harness({ sendTestOnStart: true }, async (m) => void got.push(m.subject));
    await tick();
    expect(got).toEqual(['Test notification (n)']);
    h.d.stop();
    h.d.onEvent(ev());
    await tick();
    expect(got).toHaveLength(1);
  });
});
