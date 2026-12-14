import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DriverContext } from '@openscada/plugin-api';
import {
  FinsDriver,
  fromWire,
  parseAddress,
  readRequest,
  toWire,
  writeRequest,
} from '../src/index.js';
import { FinsSim } from './sim.js';

const ctx: DriverContext = {
  connectionName: 'fins',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: Date.now,
};
const route = { dna: 0, da1: 10, da2: 0, sna: 0, sa1: 20, sa2: 0 };

describe('FINS addresses and frames', () => {
  it('parses areas, banks, bits and strings', () => {
    expect(parseAddress('D100')).toMatchObject({ area: 'D', wordCode: 0x82, word: 100 });
    expect(parseAddress('cio10.05')).toMatchObject({
      wordCode: 0xb0,
      bitCode: 0x30,
      word: 10,
      bit: 5,
    });
    expect(parseAddress('E1_5')).toMatchObject({ wordCode: 0xa1, word: 5 });
    expect(parseAddress('C3')).toMatchObject({ wordCode: 0x89, word: 0x8003 });
    expect(parseAddress('D200:s20')).toMatchObject({ strLen: 20 });
    expect(() => parseAddress('X5')).toThrow(/invalid FINS/);
    expect(() => parseAddress('D100.16')).toThrow(/bit/);
    expect(() => parseAddress('D99999')).toThrow(/range/);
  });
  it('builds the documented DM read frame', () => {
    expect(readRequest(route, 7, 0x82, 100, 0, 3).toString('hex')).toBe(
      '800002' + '000a00' + '001400' + '07' + '0101' + '82' + '0064' + '00' + '0003',
    );
    expect(writeRequest(route, 7, 0x82, 100, 0, 1, Buffer.from([0x12, 0x34])).toString('hex')).toBe(
      '800002' + '000a00' + '001400' + '07' + '0102' + '82' + '0064' + '00' + '0001' + '1234',
    );
  });
  it('orders the words of 32-bit values', () => {
    const v = Buffer.alloc(4);
    v.writeUInt32LE(0x11223344);
    expect(toWire(v, 'low-first').toString('hex')).toBe('33441122');
    expect(toWire(v, 'high-first').toString('hex')).toBe('11223344');
    expect(fromWire(toWire(v, 'low-first'), 'low-first')).toEqual(v);
  });
});

describe.each([['udp'], ['tcp']] as const)(
  'FinsDriver over %s against the in-process simulator',
  (transport) => {
    let sim: FinsSim;
    beforeAll(async () => {
      sim = new FinsSim();
      await sim.start();
      const d = sim.mem.get(0x82) as Uint16Array;
      d[100] = 0xfffe; // -2
      d.set([0x0000, 0x3fc0], 102); // float 1.5 low word first => wire words 0x0000? see below
      d.set([0x4240, 0x000f], 104); // uint32 1000000 low word first
      d.set([0x4865, 0x6c6c, 0x6f00], 200); // "Hello"
      sim.mem.get(0xb0)![10] = 0b100000; // CIO10.05
    });
    afterAll(() => sim.stop());

    const open = async (extra: Record<string, unknown> = {}) => {
      const d = new FinsDriver(ctx, {
        host: '127.0.0.1',
        port: sim.port,
        transport,
        destNode: sim.plcNode,
        sourceNode: 20,
        timeoutMs: 400,
        ...extra,
      });
      await d.connect();
      return d;
    };

    it('reads typed values, merging neighbours', async () => {
      const d = await open();
      sim.requests.length = 0;
      const r = await d.read([
        { address: 'D100', type: 'int16' },
        { address: 'D102', type: 'float32' },
        { address: 'D104', type: 'uint32' },
        { address: 'D200:s5', type: 'string' },
      ]);
      expect(r.map((x) => x.value)).toEqual([-2, 1.5, 1000000, 'Hello']);
      expect(sim.requests.length).toBe(2);
      await d.disconnect();
    });
    it('reads bits of words and honours the high-first word order', async () => {
      const d = await open({ wordOrder: 'high-first' });
      const r = await d.read([
        { address: 'CIO10.05', type: 'bool' },
        { address: 'CIO10.04', type: 'bool' },
        { address: 'D104', type: 'uint32' },
      ]);
      expect(r[0]?.value).toBe(true);
      expect(r[1]?.value).toBe(false);
      expect(r[2]?.value).toBe(0x4240000f);
      await d.disconnect();
    });
    it('writes words, floats, bits, strings and reads them back', async () => {
      const d = await open();
      expect((await d.write({ address: 'D300', type: 'int16' }, -5)).ok).toBe(true);
      expect((await d.write({ address: 'D302', type: 'float32' }, 2.25)).ok).toBe(true);
      expect((await d.write({ address: 'W5.3', type: 'bool' }, true)).ok).toBe(true);
      expect((await d.write({ address: 'W5.4', type: 'bool' }, true)).ok).toBe(true);
      expect((await d.write({ address: 'W5.4', type: 'bool' }, false)).ok).toBe(true);
      expect((await d.write({ address: 'D310:s6', type: 'string' }, 'abc')).ok).toBe(true);
      const r = await d.read([
        { address: 'D300', type: 'int16' },
        { address: 'D302', type: 'float32' },
        { address: 'W5.3', type: 'bool' },
        { address: 'W5.4', type: 'bool' },
        { address: 'D310:s6', type: 'string' },
      ]);
      expect(r.map((x) => x.value)).toEqual([-5, 2.25, true, false, 'abc']);
      expect(sim.mem.get(0xb1)![5]).toBe(0b1000);
      await d.disconnect();
    });
    it('refuses bad values before sending anything', async () => {
      const d = await open();
      sim.requests.length = 0;
      expect((await d.write({ address: 'D1', type: 'int16' }, 70000)).ok).toBe(false);
      expect((await d.write({ address: 'D1', type: 'uint16' }, -1)).ok).toBe(false);
      expect((await d.write({ address: 'D1:s2', type: 'string' }, 'toolong')).ok).toBe(false);
      expect((await d.write({ address: 'D1.2', type: 'bool' }, 5)).ok).toBe(false);
      expect(sim.requests.length).toBe(0);
      await d.disconnect();
    });
    it('flags a wrong address config_error and isolates it in a merged read', async () => {
      const d = await open({ maxGap: 40000 });
      const r = await d.read([
        { address: 'D100', type: 'int16' },
        { address: 'D32767', type: 'int32' },
        { address: 'C3', type: 'int16' },
      ]);
      expect(r[0]).toMatchObject({ value: -2, quality: 'good' });
      expect(r[1]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
      expect(r[2]?.quality).toBe('good');
      expect((await d.write({ address: 'D32767', type: 'int32' }, 1)).ok).toBe(false);
      await d.disconnect();
    });
    it('splits requests above the word limit', async () => {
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
    it('rejects when the PLC is mute, and works again after reconnecting', async () => {
      const d = await open({ retries: 1 });
      sim.mute = true;
      await expect(d.read([{ address: 'D100', type: 'int16' }])).rejects.toThrow(/no reply/);
      sim.mute = false;
      await d.disconnect();
      if (transport === 'tcp') {
        const d2 = await open();
        sim.dropClients();
        await new Promise((r) => setTimeout(r, 50));
        await expect(d2.read([{ address: 'D100', type: 'int16' }])).rejects.toThrow();
        await d2.disconnect();
      }
      const d3 = await open();
      expect((await d3.read([{ address: 'D100', type: 'int16' }]))[0]?.value).toBe(-2);
      await d3.disconnect();
    });
    it('connect fails when nothing answers', async () => {
      const d = new FinsDriver(ctx, {
        host: '127.0.0.1',
        port: 1,
        transport,
        timeoutMs: 200,
        retries: 0,
      });
      await expect(d.connect()).rejects.toThrow();
    });
  },
);
