import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  definePlugin,
  type Driver,
  type DriverFactory,
  type ItemRef,
  type TagValue,
} from '@openscada/plugin-api';
import type { ConfigError } from '../src/index.js';
import { Runtime, loadProject } from '../src/index.js';
import { makeProject } from './helpers.js';

class FakeDriver implements Driver {
  info = { id: 'fake', protocol: 'fake' };
  values: Record<string, TagValue> = {};
  written: Array<[string, TagValue]> = [];
  async connect() {}
  async disconnect() {}
  async read(items: ItemRef[]) {
    return items.map((i) => ({
      address: i.address,
      value: this.values[i.address] ?? null,
      quality: 'good' as const,
    }));
  }
  async write(item: ItemRef, value: TagValue) {
    this.written.push([item.address, value]);
    this.values[item.address] = value;
    return { ok: true };
  }
  diagnostics() {
    return {};
  }
}
const driver = new FakeDriver();
const factory: DriverFactory = { protocol: 'fake', optionsSchema: {}, create: () => driver };
const plugin = definePlugin({
  register(h) {
    h.registerDriver(factory);
    h.registerFunction('double', (x) => (x as number) * 2);
  },
});

const FILES = {
  'openscada.yaml': 'schema: openscada/project/v1\nname: T\n',
  'connections/c.yaml': 'schema: openscada/connection/v1\nname: c\ndriver: fake\n',
  'tags/t.yaml': `schema: openscada/tags/v1
tags:
  - name: Raw/Level
    connection: c
    address: lvl
    type: uint16
    scan: 100ms
    access: readwrite
    scaling: { rawMin: 0, rawMax: 1000, engMin: 0, engMax: 100, clamp: true }
    range: { min: 0, max: 100 }
  - name: Noisy
    connection: c
    address: noisy
    type: float32
    scan: 100ms
    deadband: { abs: 0.5 }
  - name: Pct
    connection: c
    address: pct
    type: float32
    scan: 100ms
    range: { min: 0, max: 200 }
    deadband: { pct: 10 }
  - name: Calc/Volume
    type: float64
    expression: "{Raw/Level} * 2"
  - name: Calc/Doubled
    type: float64
    expression: "double({Calc/Volume})"
  - name: Calc/Delta
    type: float64
    expression: "{Noisy} - prev({Noisy})"
`,
  'alarms/a.yaml': `schema: openscada/alarms/v1
alarms:
  - { name: Level.High, type: limit, tag: Raw/Level, condition: high, limit: 80, priority: high, group: G }
`,
};

async function make(files = FILES) {
  const rt = await Runtime.create({
    projectDir: makeProject(files),
    plugins: [plugin],
    staleCheckMs: 50,
  });
  rt.start();
  await vi.advanceTimersByTimeAsync(10);
  return rt;
}

describe('scaling, deadband, calculated tags, alarms (runtime)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    driver.values = { lvl: 500, noisy: 10, pct: 100 };
    driver.written = [];
  });
  afterEach(() => vi.useRealTimers());

  it('scales raw values to engineering units and clamps', async () => {
    const rt = await make();
    expect(rt.registry.get('Raw/Level')).toMatchObject({ value: 50, quality: 'good' });
    driver.values.lvl = 1200; // beyond rawMax
    await vi.advanceTimersByTimeAsync(150);
    expect(rt.registry.get('Raw/Level')!.value).toBe(100); // clamped
    await rt.stop();
  });

  it('inverse-scales writes, rounds raw integers and rejects values outside the raw range', async () => {
    const rt = await make();
    expect(await rt.write('Raw/Level', 25.04, 'u')).toEqual({ ok: true });
    expect(driver.written).toEqual([['lvl', 250]]);
    expect((await rt.write('Raw/Level', 100.5, 'u')).ok).toBe(false); // above range
    expect((await rt.write('Raw/Level', 'x', 'u')).ok).toBe(false);
    await rt.stop();
  });

  it('suppresses changes below the deadband (absolute and percentage of range)', async () => {
    const rt = await make();
    const seen: number[] = [];
    rt.bus.on('tag.changed', (s) => s.name === 'Noisy' && seen.push(s.value as number));
    driver.values.noisy = 10.3;
    await vi.advanceTimersByTimeAsync(150);
    driver.values.noisy = 10.7;
    await vi.advanceTimersByTimeAsync(150);
    expect(seen).toEqual([10.7]); // 10.3 is within ±0.5 of 10
    const pct: number[] = [];
    rt.bus.on('tag.changed', (s) => s.name === 'Pct' && pct.push(s.value as number));
    driver.values.pct = 115; // 10 % of 200 = 20
    await vi.advanceTimersByTimeAsync(150);
    driver.values.pct = 125;
    await vi.advanceTimersByTimeAsync(150);
    expect(pct).toEqual([125]);
    await rt.stop();
  });

  it('computes calculated tags (also from other calculated tags and plugin functions) and updates them', async () => {
    const rt = await make();
    expect(rt.registry.get('Calc/Volume')).toMatchObject({ value: 100, quality: 'good' });
    expect(rt.registry.get('Calc/Doubled')!.value).toBe(200);
    driver.values.lvl = 250;
    await vi.advanceTimersByTimeAsync(150);
    expect(rt.registry.get('Calc/Volume')!.value).toBe(50);
    expect(rt.registry.get('Calc/Doubled')!.value).toBe(100);
    driver.values.noisy = 14;
    await vi.advanceTimersByTimeAsync(150);
    expect(rt.registry.get('Calc/Delta')!.value).toBe(4); // prev()
    await rt.stop();
  });

  it('propagates bad quality to calculated tags and refuses writes to them', async () => {
    const rt = await make();
    driver.read = async () => {
      throw new Error('down');
    };
    await vi.advanceTimersByTimeAsync(150);
    expect(rt.registry.get('Calc/Volume')).toMatchObject({ quality: 'bad' });
    expect((await rt.write('Calc/Volume', 1, 'u')).ok).toBe(false);
    await rt.stop();
    delete (driver as Partial<FakeDriver>).read;
  });

  it('runs alarms on scaled values end to end', async () => {
    const rt = await make();
    driver.values.lvl = 900;
    await vi.advanceTimersByTimeAsync(150);
    expect(rt.alarms.list()[0]).toMatchObject({
      name: 'Level.High',
      state: 'active_unack',
      firstOut: true,
      value: 90,
    });
    expect(rt.alarms.ack('Level.High', 'u').ok).toBe(true);
    const events = await rt.journal.query({});
    expect(events.map((e) => e.event)).toEqual(['ack', 'activate']);
    await rt.stop();
  });
});

describe('configuration checks for the new features', () => {
  const issues = (files: Record<string, string>, opts = {}): string => {
    try {
      loadProject(
        makeProject({
          'openscada.yaml': FILES['openscada.yaml'],
          'connections/c.yaml': FILES['connections/c.yaml'],
          ...files,
        }),
        opts,
      );
      return '';
    } catch (e) {
      return (e as ConfigError).issues
        .map((i) => `${i.file}:${i.line ?? '?'} ${i.message}`)
        .join('\n');
    }
  };
  const tags = (body: string) => ({ 'tags/t.yaml': `schema: openscada/tags/v1\ntags:\n${body}` });

  it('rejects bad expressions, unknown references and cycles', () => {
    const out = issues(
      tags(
        [
          '  - { name: A, type: float64, expression: "{B} +" }',
          '  - { name: B, type: float64, expression: "{Nope} * 2" }',
          '  - { name: C, type: float64, expression: "{D}" }',
          '  - { name: D, type: float64, expression: "{C}" }',
          '  - { name: E, type: float64, expression: "unknown_fn(1)" }',
        ].join('\n'),
      ),
    );
    expect(out).toMatch(/tags\/t\.yaml:3 Unexpected end/);
    expect(out).toMatch(/unknown tag "Nope" in expression/);
    expect(out).toMatch(/circular reference: C → D → C/);
    expect(out).toMatch(/Unknown function "unknown_fn"/);
  });

  it('rejects calculated tags with connection/initial/readwrite and invalid scaling/deadband', () => {
    const out = issues(
      tags(
        [
          '  - { name: A, type: float64, expression: "1", connection: c, address: x }',
          '  - { name: B, type: float64, expression: "1", access: readwrite }',
          '  - { name: C, type: float32, connection: c, address: c, scaling: { rawMin: 1, rawMax: 1, engMin: 0, engMax: 1 } }',
          '  - { name: D, type: bool, connection: c, address: d, scaling: { rawMin: 0, rawMax: 1, engMin: 0, engMax: 1 } }',
          '  - { name: E, type: float32, connection: c, address: e, deadband: { pct: 5 } }',
          '  - { name: F, type: float32, scaling: { rawMin: 0, rawMax: 1, engMin: 0, engMax: 2 } }',
        ].join('\n'),
      ),
    );
    expect(out).toMatch(/cannot have connection, address or initial/);
    expect(out).toMatch(/read-only/);
    expect(out).toMatch(/rawMin and rawMax must differ/);
    expect(out).toMatch(/not applicable to type bool/);
    expect(out).toMatch(/deadband\.pct requires range/);
    expect(out).toMatch(/scaling requires a connection/);
  });

  it('validates alarm definitions', () => {
    const base = tags('  - { name: T1, type: float32, initial: 0 }\n');
    const out = issues({
      ...base,
      'alarms/a.yaml': `schema: openscada/alarms/v1
alarms:
  - { name: A, type: limit, tag: T1 }
  - { name: B, type: limit, tag: Nope, condition: high, limit: 1 }
  - { name: A, type: state, tag: T1, when: true }
  - { name: C, type: deviation, tag: T1, condition: above, limit: 1, setpoint: Ghost }
  - { name: D, type: expression, expression: "{Ghost} > 1" }
  - { name: E, type: state }
  - { name: F, type: rate, tag: T1, condition: rising, limit: 1 }
  - { name: G, type: expression, expression: "1 +" }
`,
    });
    expect(out).toMatch(/requires "condition"/);
    expect(out).toMatch(/requires "limit"/);
    expect(out).toMatch(/unknown tag "Nope"/);
    expect(out).toMatch(/duplicate alarm "A"/);
    expect(out).toMatch(/unknown tag "Ghost"/);
    expect(out).toMatch(/alarm type "state" requires "tag"/);
    expect(out).toMatch(/alarm type "rate" requires "per"/);
    expect(out).toMatch(/Unexpected end/);
  });

  it('checks tags used by trend widgets in screens', () => {
    const out = issues({
      ...tags('  - { name: T1, type: float32, initial: 0 }\n'),
      'screens/s.json': JSON.stringify({
        schema: 'openscada/screen/v1',
        name: 's',
        width: 400,
        height: 300,
        widgets: [
          { id: 't', type: 'trend', x: 0, y: 0, w: 100, h: 100, props: { tags: ['T1', 'Ghost'] } },
        ],
      }),
    });
    expect(out).toMatch(/unknown tag "Ghost"/);
  });
});
