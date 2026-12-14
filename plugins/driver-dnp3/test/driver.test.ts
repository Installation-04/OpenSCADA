import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DriverContext, ItemUpdate } from '@openscada/plugin-api';
import { Dnp3Driver, parseAddress } from '../src/index.js';
import { Dnp3Sim } from './sim.js';

const ctx: DriverContext = {
  connectionName: 'dnp3',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: Date.now,
};

const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('DNP3 addresses', () => {
  it('parses point types', () => {
    expect(parseAddress('AI5')).toEqual({ kind: 'ai', index: 5 });
    expect(parseAddress('bo12')).toEqual({ kind: 'bo', index: 12 });
    expect(parseAddress('DBI2')).toEqual({ kind: 'dbi', index: 2 });
    expect(() => parseAddress('X1')).toThrow(/invalid DNP3/);
    expect(() => parseAddress('AI70000')).toThrow(/range/);
  });
});

describe('Dnp3Driver against the in-process outstation simulator', () => {
  let sim: Dnp3Sim;
  beforeAll(async () => {
    sim = new Dnp3Sim();
    await sim.start();
  });
  afterAll(() => sim.stop());

  const open = async (extra: Record<string, unknown> = {}) => {
    const d = new Dnp3Driver(ctx, {
      host: '127.0.0.1',
      port: sim.port,
      timeoutMs: 500,
      eventPollMs: 50,
      ...extra,
    });
    await d.connect();
    return d;
  };

  it('does an integrity poll at connect and reads every point type', async () => {
    const d = await open();
    const r = await d.read([
      { address: 'BI0', type: 'bool' },
      { address: 'BI1', type: 'bool' },
      { address: 'DBI0', type: 'bool' },
      { address: 'DBI1', type: 'bool' },
      { address: 'BO1', type: 'bool' },
      { address: 'AI1', type: 'float64' },
      { address: 'AI2', type: 'float64' },
      { address: 'CT0', type: 'uint32' },
      { address: 'FCT0', type: 'uint32' },
      { address: 'AO0', type: 'float32' },
    ]);
    expect(r.map((x) => x.value)).toEqual([
      true,
      false,
      true,
      false,
      true,
      12.5,
      -7,
      1000,
      900,
      50,
    ]);
    expect(r.every((x) => x.quality === 'good')).toBe(true);
    await d.disconnect();
  });
  it('maps point flags to quality (AI4 has no ONLINE flag)', async () => {
    const d = await open();
    const r = await d.read([
      { address: 'AI3', type: 'float64' }, // 0x21 = online + over-range
      { address: 'AI4', type: 'float64' }, // flags 0: offline
      { address: 'AI9', type: 'float64' }, // not in the outstation
      { address: 'BI3', type: 'bool' },
    ]);
    expect(r[0]).toMatchObject({ value: 3, quality: 'uncertain', subQuality: 'out_of_range' });
    expect(r[1]).toMatchObject({ quality: 'bad', subQuality: 'sensor_fail' });
    expect(r[2]).toMatchObject({ quality: 'bad', subQuality: 'no_data' });
    expect(r[3]?.quality).toBe('good');
    await d.disconnect();
  });
  it('clears DEVICE_RESTART and polls events, delivering timestamped changes', async () => {
    const d = await open();
    expect(sim.restart).toBe(false);
    const got: ItemUpdate[] = [];
    const sub = await d.subscribe(
      [
        { address: 'AI1', type: 'float64' },
        { address: 'BI2', type: 'bool' },
      ],
      (u) => got.push(...u),
    );
    await until(() => got.length >= 2);
    got.length = 0;
    sim.setAnalog(1, 99.25);
    sim.setBinary(2, 1);
    await until(() => got.some((u) => u.address === 'AI1') && got.some((u) => u.address === 'BI2'));
    const ai = got.find((u) => u.address === 'AI1');
    expect(ai?.value).toBe(99.25);
    expect(typeof ai?.timestamp).toBe('number');
    expect(got.find((u) => u.address === 'BI2')?.value).toBe(true);
    await sub.unsubscribe();
    await d.disconnect();
  });
  it('reassembles multi-fragment responses', async () => {
    sim.maxFragment = 60;
    const d = await open();
    const r = await d.read([
      { address: 'AI1', type: 'float64' },
      { address: 'AI2', type: 'float64' },
      { address: 'AO0', type: 'float32' },
      { address: 'CT1', type: 'uint32' },
    ]);
    expect(r.map((x) => x.quality)).toEqual(['good', 'good', 'good', 'good']);
    await d.disconnect();
    sim.maxFragment = 2048;
  });
  it('handles unsolicited responses', async () => {
    const d = await open();
    const got: ItemUpdate[] = [];
    await d.subscribe([{ address: 'BI4', type: 'bool' }], (u) => got.push(...u));
    await until(() => got.length >= 1);
    got.length = 0;
    sim.sendUnsolicited(4, 1);
    await until(() => got.length >= 1);
    expect(got[0]?.value).toBe(true);
    await d.disconnect();
  });
  it('writes binary and analog outputs (direct operate)', async () => {
    const d = await open();
    expect((await d.write({ address: 'BO2', type: 'bool' }, true)).ok).toBe(true);
    expect(sim.bo[2]).toBe(1);
    expect((await d.write({ address: 'BO2', type: 'bool' }, false)).ok).toBe(true);
    expect(sim.bo[2]).toBe(0);
    expect((await d.write({ address: 'AO1', type: 'float32' }, 2.5)).ok).toBe(true);
    expect((await d.write({ address: 'AO2', type: 'int16' }, -12)).ok).toBe(true);
    expect((await d.write({ address: 'AO3', type: 'float64' }, 1.25)).ok).toBe(true);
    expect((await d.write({ address: 'AO3', type: 'int32' }, 70000)).ok).toBe(true);
    expect(sim.ao.slice(1)).toEqual([2.5, -12, 70000]);
    expect(sim.commands.at(-1)).toBe('direct ao1 3 70000');
    await d.disconnect();
  });
  it('uses select-before-operate when asked', async () => {
    const d = await open({ selectBeforeOperate: true });
    sim.commands.length = 0;
    expect((await d.write({ address: 'BO0', type: 'bool' }, true)).ok).toBe(true);
    expect(sim.commands).toEqual(['select crob 0 3', 'operate crob 0 3']);
    await d.disconnect();
  });
  it('reports the outstation command status and refuses bad writes', async () => {
    const d = await open();
    const bad = await d.write({ address: 'BO9', type: 'bool' }, true);
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/not supported/);
    sim.commands.length = 0;
    expect((await d.write({ address: 'AO1', type: 'int16' }, 40000)).ok).toBe(false);
    expect((await d.write({ address: 'AO1', type: 'int16' }, 1.5)).ok).toBe(false);
    expect((await d.write({ address: 'BO1', type: 'bool' }, 'x' as never)).ok).toBe(false);
    expect((await d.write({ address: 'AI1', type: 'float32' }, 1)).ok).toBe(false);
    expect(sim.commands).toEqual([]);
    await d.disconnect();
  });
  it('reports link loss to subscribers and rejects reads', async () => {
    const d = await open();
    let err: Error | undefined;
    await d.subscribe([{ address: 'AI1', type: 'float64' }], () => {}, {
      onError: (e) => (err = e),
    });
    sim.dropAll();
    await until(() => !!err);
    await expect(d.read([{ address: 'AI1', type: 'float64' }])).rejects.toThrow(/closed/);
    await d.disconnect();
  });
  it('fails to connect when nothing listens', async () => {
    const d = new Dnp3Driver(ctx, { host: '127.0.0.1', port: 1, timeoutMs: 300 });
    await expect(d.connect()).rejects.toThrow();
  });
  it('times out against a silent peer', async () => {
    const silent = net.createServer(() => {});
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
    const port = (silent.address() as net.AddressInfo).port;
    const d = new Dnp3Driver(ctx, { host: '127.0.0.1', port, timeoutMs: 200 });
    await expect(d.connect()).rejects.toThrow(/no response/);
    silent.close();
  });
  it('exposes diagnostics', async () => {
    const d = await open();
    const diag = d.diagnostics?.();
    expect(diag?.details).toMatchObject({ connected: true, link: '1 -> 10' });
    await d.disconnect();
  });
});
