import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DriverContext, ItemRef, ItemUpdate } from '@openscada/plugin-api';
import { Iec104Driver, type Iec104Options } from '../src/index.js';
import { findC104Python, startC104, type C104Server } from './c104.js';

const python = findC104Python();
const ctx: DriverContext = {
  connectionName: 'iec',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: Date.now,
};
const it_ = (address: string, type?: ItemRef['type']): ItemRef => ({
  address,
  ...(type ? { type } : {}),
});
async function until(f: () => boolean, ms = 4000) {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error('condition not reached');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(!python)('IEC 104 driver against lib60870-C (independent implementation)', () => {
  let srv: C104Server;
  beforeAll(async () => {
    srv = await startC104(python!);
  });
  afterAll(() => srv.stop());

  const opts = (extra: Partial<Iec104Options> = {}): Iec104Options => ({
    host: '127.0.0.1',
    port: srv.port,
    commonAddresses: [1, 2],
    t1Ms: 3000,
    t2Ms: 1000,
    t3Ms: 5000,
    interrogationTimeoutMs: 5000,
    commandTimeoutMs: 3000,
    ...extra,
  });
  async function open(extra: Partial<Iec104Options> = {}) {
    const d = new Iec104Driver(ctx, opts(extra));
    await d.connect();
    return d;
  }

  it('interrogates on connect and reads every information type, with quality and time tags', async () => {
    const d = await open();
    const r = await d.read([
      it_('100', 'bool'), // M_SP_NA_1
      it_('101', 'bool'), // M_DP_NA_1 ON
      it_('101', 'int16'),
      it_('103', 'bool'), // M_SP_TB_1 (time tagged)
      it_('200', 'float64'), // M_ME_NA_1 normalized
      it_('201', 'int16'), // M_ME_NB_1 scaled
      it_('202', 'float32'), // M_ME_NC_1 short float
      it_('203', 'int16'), // M_ST_NA_1 step position
      it_('204', 'float32'), // M_ME_TF_1 with CP56Time2a
      it_('205', 'uint32'), // M_BO_NA_1 bitstring
      it_('100@2', 'int16'), // second station
    ]);
    expect(r.map((x) => x.value)).toEqual([
      true,
      true,
      2,
      false,
      0.5,
      1234,
      12.5,
      -5,
      3.25,
      0xdeadbeef,
      77,
    ]);
    expect(r.every((x) => x.quality === 'good')).toBe(true);
    expect(r[8]?.timestamp).toBe(Date.UTC(2026, 2, 4, 5, 6, 7, 123));
    expect(typeof r[3]?.timestamp).toBe('number');
    expect(d.diagnostics().details).toMatchObject({
      connected: true,
      points: 10,
      interrogations: 2,
    });
    await d.disconnect();
  });

  it('an address the outstation does not report is bad/no_data, a malformed one config_error', async () => {
    const d = await open();
    const r = await d.read([it_('999', 'int16'), it_('100@9', 'int16'), it_('nope', 'int16')]);
    expect(r).toMatchObject([
      { quality: 'bad', subQuality: 'no_data' },
      { quality: 'bad', subQuality: 'no_data' },
      { quality: 'bad', subQuality: 'config_error' },
    ]);
    await d.disconnect();
  });

  it('pushes spontaneous changes to a subscription, after the initial values', async () => {
    const d = await open();
    const got: ItemUpdate[] = [];
    const sub = await d.subscribe([it_('202', 'float32'), it_('201', 'int16')], (u) =>
      got.push(...u),
    );
    await until(() => got.length >= 2);
    expect(got.map((u) => [u.address, u.value])).toEqual([
      ['202', 12.5],
      ['201', 1234],
    ]);
    got.length = 0;
    srv.set(202, 99.5);
    await until(() => got.some((u) => u.address === '202' && u.value === 99.5));
    await sub.unsubscribe();
    got.length = 0;
    srv.set(202, 1.5);
    await new Promise((r) => setTimeout(r, 300));
    expect(got).toEqual([]);
    await d.disconnect();
  });

  it('commands: single, scaled and float set-point reach the outstation and come back as values', async () => {
    const d = await open();
    expect(await d.write(it_('400', 'bool'), false)).toEqual({ ok: true });
    expect(await d.write(it_('402', 'float32'), 7.5)).toEqual({ ok: true });
    expect(await d.write(it_('401', 'int16'), -321)).toEqual({ ok: true });
    await until(() => srv.commands().length >= 3);
    expect(srv.commands()).toEqual(
      expect.arrayContaining([
        'Type.C_SC_NA_1 400 False',
        'Type.C_SE_NC_1 402 7.5',
        'Type.C_SE_NB_1 401 -321',
      ]),
    );
    await new Promise((r) => setTimeout(r, 300));
    const r = await d.read([it_('100', 'bool'), it_('202', 'float32'), it_('201', 'int16')]);
    expect(r.map((x) => x.value)).toEqual([false, 7.5, -321]);
    // read one point, command another: the address says both
    expect(await d.write(it_('100>400:sc', 'bool'), true)).toEqual({ ok: true });
    await until(() => srv.commands().includes('Type.C_SC_NA_1 400 True'));
    await d.disconnect();
  });

  it('refused commands and wrong values are reported, not thrown', async () => {
    const d = await open();
    expect(await d.write(it_('405', 'bool'), true)).toMatchObject({
      ok: false,
      error: /negative confirmation/,
    });
    expect(await d.write(it_('999', 'bool'), true)).toMatchObject({ ok: false });
    expect(await d.write(it_('400', 'bool'), 5)).toMatchObject({ ok: false, error: /boolean/ });
    expect(await d.write(it_('401', 'int16'), 99999)).toMatchObject({
      ok: false,
      error: /out of range/,
    });
    expect(await d.write(it_('402', 'float32'), Number.NaN)).toMatchObject({
      ok: false,
      error: /finite/,
    });
    expect(await d.write(it_('x', 'bool'), true)).toMatchObject({
      ok: false,
      error: /invalid IEC 104 address/,
    });
    await d.disconnect();
  });

  it('select-before-operate: a select-and-execute command only works when selected first', async () => {
    const direct = await open();
    expect(await direct.write(it_('406', 'bool'), true)).toMatchObject({ ok: false });
    await direct.disconnect();
    const sbo = await open({ selectBeforeOperate: true });
    expect(await sbo.write(it_('406', 'bool'), true)).toEqual({ ok: true });
    await sbo.disconnect();
  });

  it('periodic interrogation repeats; interrogation can be switched off', async () => {
    const d = await open({ interrogationPeriodS: 1 });
    await until(
      () => (d.diagnostics().details as { interrogations: number }).interrogations >= 4,
      5000,
    );
    await d.disconnect();
    const off = await open({ interrogation: false });
    expect(await off.read([it_('202', 'float32')])).toMatchObject([
      { quality: 'bad', subQuality: 'no_data' },
    ]);
    await off.disconnect();
  });

  it('a lost link fails reads and tells the subscriptions; a new connection works again', async () => {
    const own = await startC104(python!);
    const d = new Iec104Driver(ctx, { ...opts(), port: own.port });
    await d.connect();
    let error: Error | undefined;
    await d.subscribe([it_('202', 'float32')], () => {}, { onError: (e) => (error = e) });
    await own.stop();
    await until(() => !!error);
    await expect(d.read([it_('202', 'float32')])).rejects.toThrow(/link is down/);
    expect(await d.write(it_('400', 'bool'), true)).toMatchObject({ ok: false });
    await d.disconnect();
    const again = await startC104(python!, own.port);
    const d2 = new Iec104Driver(ctx, { ...opts(), port: own.port });
    await d2.connect();
    expect((await d2.read([it_('202', 'float32')]))[0]?.value).toBe(12.5);
    await d2.disconnect();
    await again.stop();
  });
});

describe('IEC 104 driver against misbehaving peers', () => {
  function fake(onConnection: (s: net.Socket) => void): Promise<{ port: number; close(): void }> {
    return new Promise((resolve) => {
      const sockets = new Set<net.Socket>();
      const server = net.createServer((s) => {
        sockets.add(s);
        onConnection(s);
      });
      server.listen(0, '127.0.0.1', () =>
        resolve({
          port: (server.address() as net.AddressInfo).port,
          close: () => {
            for (const s of sockets) s.destroy();
            server.close();
          },
        }),
      );
    });
  }
  const make = (port: number, extra: Partial<Iec104Options> = {}) =>
    new Iec104Driver(ctx, { host: '127.0.0.1', port, t0Ms: 500, t1Ms: 500, ...extra });

  it('nothing is listening: connect fails', async () => {
    const f = await fake(() => {});
    f.close();
    await expect(make(f.port).connect()).rejects.toThrow();
  });

  it('a peer that never confirms STARTDT times out (t0)', async () => {
    const f = await fake(() => {});
    await expect(make(f.port).connect()).rejects.toThrow(/timed out \(t0\)/);
    f.close();
  });

  it('a peer that sends garbage is dropped', async () => {
    const f = await fake((s) => s.write(Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n')));
    await expect(make(f.port).connect()).rejects.toThrow(/start byte/);
    f.close();
  });

  it('a peer that confirms STARTDT but never answers the interrogation times out', async () => {
    const f = await fake((s) => {
      s.on('data', (d) => {
        if (d[2] === 0x07) s.write(Buffer.from('68040b000000', 'hex'));
      });
    });
    await expect(
      make(f.port, { interrogationTimeoutMs: 1000, t1Ms: 5000 }).connect(),
    ).rejects.toThrow(/termination/);
    f.close();
  });

  it('answers the peer’s test frames', async () => {
    const seen: number[] = [];
    const f = await fake((s) => {
      s.on('data', (d) => {
        seen.push(d[2] as number);
        if (d[2] === 0x07) {
          s.write(Buffer.from('68040b000000', 'hex')); // STARTDT con
          s.write(Buffer.from('680443000000', 'hex')); // TESTFR act
        }
      });
    });
    const d = make(f.port, { interrogation: false });
    await d.connect();
    await until(() => seen.includes(0x83)); // TESTFR con
    await d.disconnect();
    f.close();
  });
});
