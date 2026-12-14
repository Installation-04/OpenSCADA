import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  definePlugin,
  type Driver,
  type DriverFactory,
  type ItemRef,
  type TagValue,
} from '@openscada/plugin-api';
import { Runtime } from '../src/index.js';
import { makeProject } from './helpers.js';

/** Scriptable fake driver. */
class FakeDriver implements Driver {
  info = { id: 'fake', protocol: 'fake' };
  failConnect = false;
  failRead = false;
  connects = 0;
  values: Record<string, TagValue> = { a: 1, b: true };
  written: Array<[string, TagValue]> = [];
  async connect() {
    this.connects++;
    if (this.failConnect) throw new Error('refused');
  }
  async disconnect() {}
  async read(items: ItemRef[]) {
    if (this.failRead) throw new Error('timeout');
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
const plugin = definePlugin({ register: (h) => h.registerDriver(factory) });

const project = () =>
  makeProject({
    'openscada.yaml': 'schema: openscada/project/v1\nname: T\n',
    'connections/c.yaml': 'schema: openscada/connection/v1\nname: c\ndriver: fake\n',
    'tags/t.yaml': `schema: openscada/tags/v1
tags:
  - { name: A, type: float32, connection: c, address: a, scan: 100ms, access: readwrite, range: { min: 0, max: 10 } }
  - { name: B, type: bool, connection: c, address: b, scan: 100ms }
  - { name: Local, type: int16, access: readwrite, initial: 3 }
`,
  });

async function make() {
  const rt = await Runtime.create({
    projectDir: project(),
    plugins: [plugin],
    connection: { backoffBaseMs: 100, backoffMaxMs: 400 },
    staleCheckMs: 50,
  });
  return rt;
}

describe('Runtime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(driver, { failConnect: false, failRead: false, connects: 0, written: [] });
    driver.values = { a: 1, b: true };
  });
  afterEach(() => vi.useRealTimers());

  it('starts with bad/not_connected, then good values after the first poll', async () => {
    const rt = await make();
    expect(rt.registry.get('A')).toMatchObject({ quality: 'bad', subQuality: 'not_connected' });
    expect(rt.registry.get('Local')).toMatchObject({ value: 3, quality: 'good' });
    rt.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(rt.registry.get('A')).toMatchObject({ value: 1, quality: 'good' });
    expect(rt.registry.get('B')).toMatchObject({ value: true, quality: 'good' });
    await rt.stop();
  });

  it('emits tag.changed only on change', async () => {
    const rt = await make();
    const seen: string[] = [];
    rt.bus.on('tag.changed', (s) => seen.push(`${s.name}=${String(s.value)}`));
    rt.start();
    await vi.advanceTimersByTimeAsync(350); // several polls, value constant
    expect(seen.filter((s) => s.startsWith('A='))).toEqual(['A=1']);
    driver.values.a = 2;
    await vi.advanceTimersByTimeAsync(150);
    expect(seen).toContain('A=2');
    await rt.stop();
  });

  it('marks tags bad on read failure and recovers with automatic reconnection', async () => {
    const rt = await make();
    rt.start();
    await vi.advanceTimersByTimeAsync(10);
    driver.failRead = true;
    await vi.advanceTimersByTimeAsync(150);
    expect(rt.registry.get('A')).toMatchObject({ quality: 'bad', subQuality: 'comm_failure' });
    expect(rt.connections()[0]).toMatchObject({ state: 'disconnected', lastError: 'timeout' });
    driver.failRead = false;
    await vi.advanceTimersByTimeAsync(600);
    expect(rt.connections()[0]).toMatchObject({ state: 'connected' });
    expect(rt.registry.get('A')).toMatchObject({ quality: 'good' });
    expect(rt.connections()[0]!.reconnects).toBeGreaterThan(0);
    await rt.stop();
  });

  it('retries failed connects with growing delays', async () => {
    driver.failConnect = true;
    const rt = await make();
    rt.start();
    await vi.advanceTimersByTimeAsync(5000);
    // base 100 ms doubling to a 400 ms cap (±20 %): well under 5000/100 attempts, well over 5
    expect(driver.connects).toBeGreaterThan(5);
    expect(driver.connects).toBeLessThan(20);
    driver.failConnect = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(rt.connections()[0]!.state).toBe('connected');
    await rt.stop();
  });

  it('flags values stale when the source stops answering without error', async () => {
    const rt = await make();
    rt.start();
    await vi.advanceTimersByTimeAsync(10);
    // Simulate a hung poll: replace read with a never-resolving promise but long timeout.
    driver.read = () => new Promise(() => {});
    await vi.advanceTimersByTimeAsync(2600);
    expect(rt.registry.get('A')).toMatchObject({ quality: 'stale' });
    await rt.stop();
  });

  describe('write pipeline', () => {
    it('rejects unknown, read-only, wrongly typed and out-of-range writes', async () => {
      const rt = await make();
      rt.start();
      await vi.advanceTimersByTimeAsync(10);
      expect(await rt.write('Nope', 1, 'u')).toMatchObject({ ok: false, error: 'Unknown tag' });
      expect(await rt.write('B', true, 'u')).toMatchObject({
        ok: false,
        error: 'Tag is read-only',
      });
      expect((await rt.write('A', '5', 'u')).ok).toBe(false);
      expect((await rt.write('A', Number.NaN, 'u')).ok).toBe(false);
      expect(await rt.write('A', 11, 'u')).toMatchObject({ ok: false });
      expect((await rt.write('Local', 1.5, 'u')).ok).toBe(false);
      expect((await rt.write('Local', 70000, 'u')).ok).toBe(false);
      expect(driver.written).toEqual([]);
      await rt.stop();
    });

    it('writes through the driver and to internal tags, emitting audit events', async () => {
      const rt = await make();
      const events: Array<[string, boolean]> = [];
      rt.bus.on('write', (e) => events.push([e.tag, e.ok]));
      rt.start();
      await vi.advanceTimersByTimeAsync(10);
      expect(await rt.write('A', 5, 'alice')).toEqual({ ok: true });
      expect(driver.written).toEqual([['a', 5]]);
      expect(await rt.write('Local', 9, 'alice')).toEqual({ ok: true });
      expect(rt.registry.get('Local')!.value).toBe(9);
      expect(events).toEqual([
        ['A', true],
        ['Local', true],
      ]);
      await rt.stop();
    });

    it('refuses to write when the connection is down', async () => {
      driver.failConnect = true;
      const rt = await make();
      rt.start();
      await vi.advanceTimersByTimeAsync(10);
      expect(await rt.write('A', 1, 'u')).toMatchObject({
        ok: false,
        error: 'Connection is not available',
      });
      await rt.stop();
    });
  });
});
