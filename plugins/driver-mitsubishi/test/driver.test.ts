import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DriverContext } from '@openscada/plugin-api';
import {
  McDriver,
  parseAddress,
  packBits,
  unpackBits,
  readRequest,
  DEFAULT_ROUTE,
} from '../src/index.js';
import { McSim } from './sim.js';

const ctx: DriverContext = {
  connectionName: 'mc',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: Date.now,
};

describe('MC addresses and frames', () => {
  it('parses devices, hex numbering, bit and string suffixes', () => {
    expect(parseAddress('D100')).toMatchObject({ device: 'D', number: 100 });
    expect(parseAddress('x1f')).toMatchObject({ device: 'X', number: 0x1f });
    expect(parseAddress('W1A0')).toMatchObject({ device: 'W', number: 0x1a0 });
    expect(parseAddress('D100.B')).toMatchObject({ bit: 11 });
    expect(parseAddress('D200:s20')).toMatchObject({ strLen: 20 });
    expect(() => parseAddress('Q100')).toThrow(/unknown device/);
    expect(() => parseAddress('M1F')).toThrow(/decimal/);
    expect(() => parseAddress('M10.1')).toThrow(/bit device/);
    expect(() => parseAddress('')).toThrow();
  });
  it('packs bits two per byte, first point in the high nibble', () => {
    const p = packBits(Buffer.from([1, 0, 1]));
    expect([...p]).toEqual([0x10, 0x10]);
    expect([...unpackBits(Buffer.from([0x10, 0x11]), 4)]).toEqual([1, 0, 1, 1]);
  });
  it('builds the documented read-D100 frame (Q) and the iQ-R variant', () => {
    expect(readRequest(DEFAULT_ROUTE, 'q', 'D', 100, 2).toString('hex')).toBe(
      '500000ffff0300' + '0c00' + '0400' + '0104' + '0000' + '640000a8' + '0200',
    );
    expect(readRequest(DEFAULT_ROUTE, 'iqr', 'M', 10, 1).toString('hex')).toBe(
      '500000ffff0300' + '0e00' + '0400' + '0104' + '0300' + '0a000000' + '9000' + '0100',
    );
  });
});

describe('McDriver against the in-process simulator', () => {
  let sim: McSim;
  beforeAll(async () => {
    sim = new McSim('q');
    await sim.start();
    const d = sim.words.get('D') as Uint16Array;
    d[100] = 0xfffe; // -2 as int16
    d.set([0x0000, 0x3fc0], 102); // float32 1.5, low word first
    d.set([0x4240, 0x000f], 104); // uint32 1000000
    sim.words.get('W')![0x10] = 0b1000; // bit 3
    (sim.bits.get('M') as Uint8Array)[5] = 1;
    (sim.bits.get('X') as Uint8Array)[0x1f] = 1;
    d.set([0x6548, 0x6c6c, 0x006f], 200); // "Hello"
  });
  afterAll(() => sim.stop());

  const open = async (extra: Record<string, unknown> = {}) => {
    const d = new McDriver(ctx, { host: '127.0.0.1', port: sim.port, timeoutMs: 500, ...extra });
    await d.connect();
    return d;
  };

  it('reads typed values and merges neighbours into one request', async () => {
    const d = await open();
    sim.requests.length = 0;
    const r = await d.read([
      { address: 'D100', type: 'int16' },
      { address: 'D102', type: 'float32' },
      { address: 'D104', type: 'uint32' },
      { address: 'D200:s5', type: 'string' },
    ]);
    expect(r.map((x) => x.value)).toEqual([-2, 1.5, 1000000, 'Hello']);
    expect(r.every((x) => x.quality === 'good')).toBe(true);
    expect(sim.requests.length).toBe(2); // D100..D105 merged; D200 is farther than maxGap
    await d.disconnect();
  });
  it('reads bit devices, hex-numbered devices and a bit of a word', async () => {
    const d = await open();
    const r = await d.read([
      { address: 'M5', type: 'bool' },
      { address: 'M6', type: 'bool' },
      { address: 'X1F', type: 'bool' },
      { address: 'W10.3', type: 'bool' },
      { address: 'W10.4', type: 'bool' },
    ]);
    expect(r.map((x) => x.value)).toEqual([true, false, true, true, false]);
    await d.disconnect();
  });
  it('writes words, floats, bits and strings and reads them back', async () => {
    const d = await open();
    expect((await d.write({ address: 'D300', type: 'int16' }, -5)).ok).toBe(true);
    expect((await d.write({ address: 'D302', type: 'float32' }, 2.25)).ok).toBe(true);
    expect((await d.write({ address: 'M20', type: 'bool' }, true)).ok).toBe(true);
    expect((await d.write({ address: 'M21', type: 'bool' }, true)).ok).toBe(true);
    expect((await d.write({ address: 'M21', type: 'bool' }, false)).ok).toBe(true);
    expect((await d.write({ address: 'D310:s6', type: 'string' }, 'abc')).ok).toBe(true);
    const r = await d.read([
      { address: 'D300', type: 'int16' },
      { address: 'D302', type: 'float32' },
      { address: 'M20', type: 'bool' },
      { address: 'M21', type: 'bool' },
      { address: 'D310:s6', type: 'string' },
    ]);
    expect(r.map((x) => x.value)).toEqual([-5, 2.25, true, false, 'abc']);
    await d.disconnect();
  });
  it('refuses bad values and unsupported writes before sending anything', async () => {
    const d = await open();
    sim.requests.length = 0;
    expect((await d.write({ address: 'D1', type: 'int16' }, 70000)).ok).toBe(false);
    expect((await d.write({ address: 'D1', type: 'int16' }, 1.5)).ok).toBe(false);
    expect((await d.write({ address: 'D1.2', type: 'bool' }, true)).ok).toBe(false);
    expect((await d.write({ address: 'D1:s2', type: 'string' }, 'toolong')).ok).toBe(false);
    expect(sim.requests.length).toBe(0);
    await d.disconnect();
  });
  it('marks a bad address config_error without hurting its neighbours', async () => {
    const d = await open({ maxGap: 20000 });
    const r = await d.read([
      { address: 'D100', type: 'int16' },
      { address: 'D99999', type: 'int16' },
      { address: 'Z5', type: 'int16' },
    ]);
    expect(r[0]).toMatchObject({ value: -2, quality: 'good' });
    expect(r[1]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
    expect(r[2]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
    expect((await d.write({ address: 'D99999', type: 'int16' }, 1)).ok).toBe(false);
    expect(d.diagnostics().details?.lastError).toBeTruthy();
    await d.disconnect();
  });
  it('splits requests above the 960-word limit', async () => {
    const d = await open();
    sim.requests.length = 0;
    const items = Array.from({ length: 1100 }, (_, i) => ({
      address: `D${2000 + i}`,
      type: 'uint16' as const,
    }));
    const r = await d.read(items);
    expect(r.every((x) => x.quality === 'good')).toBe(true);
    expect(sim.requests.length).toBe(2);
    await d.disconnect();
  });
  it('rejects when the PLC goes away, times out when it is mute, and recovers on reconnect', async () => {
    const d = await open();
    sim.mute = true;
    await expect(d.read([{ address: 'D100', type: 'int16' }])).rejects.toThrow(/no reply/);
    sim.mute = false;
    await expect(d.read([{ address: 'D100', type: 'int16' }])).rejects.toThrow();
    await d.disconnect();
    const d2 = await open();
    sim.dropClients();
    await new Promise((r) => setTimeout(r, 50));
    await expect(d2.read([{ address: 'D100', type: 'int16' }])).rejects.toThrow();
    await d2.disconnect();
    const d3 = await open();
    expect((await d3.read([{ address: 'D100', type: 'int16' }]))[0]?.value).toBe(-2);
    await d3.disconnect();
  });
  it('connect fails on a closed port', async () => {
    const d = new McDriver(ctx, { host: '127.0.0.1', port: 1, timeoutMs: 300 });
    await expect(d.connect()).rejects.toThrow();
  });
});

describe('McDriver, iQ-R addressing', () => {
  it('talks to an iQ-R style responder and a Q-only responder rejects it', async () => {
    const sim = new McSim('iqr');
    await sim.start();
    (sim.words.get('D') as Uint16Array)[7] = 42;
    const d = new McDriver(ctx, { host: '127.0.0.1', port: sim.port, series: 'iqr' });
    await d.connect();
    expect((await d.read([{ address: 'D7', type: 'uint16' }]))[0]?.value).toBe(42);
    await d.disconnect();
    const q = new McDriver(ctx, { host: '127.0.0.1', port: sim.port, series: 'q' });
    await q.connect();
    expect((await q.read([{ address: 'D7', type: 'uint16' }]))[0]).toMatchObject({
      quality: 'bad',
    });
    await q.disconnect();
    await sim.stop();
  });
});
