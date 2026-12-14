import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DriverContext, ItemRef } from '@openscada/plugin-api';
import { EnipDriver } from '../src/index.js';
import {
  cpppoClient,
  findCpppoPython,
  parseClientOutput,
  startCpppo,
  type CpppoServer,
} from './cpppo.js';

const python = findCpppoPython();
const ctx: DriverContext = {
  connectionName: 'enip',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: Date.now,
};
const many = Array.from({ length: 25 }, (_, i) => `T${i}=DINT`);
const it_ = (address: string, type: ItemRef['type']): ItemRef => ({ address, type });

describe.skipIf(!python)(
  'EtherNet/IP driver against the cpppo server (independent implementation)',
  () => {
    let srv: CpppoServer;
    beforeAll(async () => {
      srv = await startCpppo(python!, [
        'Dint=DINT',
        'Real=REAL',
        'Int=INT',
        'Sint=SINT',
        'Bool=BOOL',
        'Arr=DINT[10]',
        ...many,
      ]);
    });
    afterAll(() => srv.stop());

    async function open(extra: Record<string, unknown> = {}) {
      const d = new EnipDriver(ctx, {
        host: '127.0.0.1',
        port: srv.port,
        timeoutMs: 1500,
        route: false,
        ...extra,
      });
      await d.connect();
      return d;
    }

    it('writes and reads back, and the independent client sees the same values', async () => {
      const d = await open();
      expect(await d.write(it_('Dint', 'int32'), -70000)).toEqual({ ok: true });
      expect(await d.write(it_('Real', 'float32'), 2.5)).toEqual({ ok: true });
      expect(await d.write(it_('Int', 'int16'), -300)).toEqual({ ok: true });
      expect(await d.write(it_('Sint', 'int16'), -5)).toEqual({ ok: true });
      expect(await d.write(it_('Bool', 'bool'), true)).toEqual({ ok: true });
      expect(await d.write(it_('Arr[3]', 'int32'), 77)).toEqual({ ok: true });
      const r = await d.read([
        it_('Dint', 'int32'),
        it_('Real', 'float32'),
        it_('Int', 'int16'),
        it_('Sint', 'int16'),
        it_('Bool', 'bool'),
        it_('Arr[3]', 'int32'),
      ]);
      expect(r.map((x) => x.value)).toEqual([-70000, 2.5, -300, -5, true, 77]);
      expect(r.every((x) => x.quality === 'good')).toBe(true);
      const seen = parseClientOutput(
        cpppoClient(python!, srv.port, ['Dint', 'Real', 'Int', 'Bool', 'Arr[3]']),
      );
      expect(seen['Dint']).toBe('-70000');
      expect(seen['Real']).toBe('2.5');
      expect(seen['Int']).toBe('-300');
      expect(seen['Bool']).toBe('True');
      expect(seen['Arr[3]']).toBe('77');
      await d.disconnect();
    });

    it('works through the routed Unconnected Send path', async () => {
      const d = await open({ route: true, slot: 0 });
      expect(await d.write(it_('Dint', 'int32'), 4242)).toEqual({ ok: true });
      expect((await d.read([it_('Dint', 'int32')]))[0]?.value).toBe(4242);
      await d.disconnect();
    });

    it('batches more tags than fit in one Multiple Service Packet', async () => {
      const d = await open({ maxBatch: 4 });
      for (let i = 0; i < 25; i++) await d.write(it_(`T${i}`, 'int32'), i * 10);
      const r = await d.read(Array.from({ length: 25 }, (_, i) => it_(`T${i}`, 'int32')));
      expect(r.map((x) => x.value)).toEqual(Array.from({ length: 25 }, (_, i) => i * 10));
      await d.disconnect();
    });

    it('isolates an unknown tag and a bad address from the good ones', async () => {
      const d = await open();
      const r = await d.read([
        it_('Dint', 'int32'),
        it_('Nope', 'int32'),
        it_('1bad', 'int32'),
        it_('Real', 'float32'),
      ]);
      expect(r[0]?.quality).toBe('good');
      expect(r[1]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
      expect(r[2]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
      expect(r[3]?.quality).toBe('good');
      await d.disconnect();
    });

    it('refuses values that do not fit and bit writes, without touching the PLC', async () => {
      const d = await open();
      await d.write(it_('Sint', 'int16'), 5);
      const w = await d.write(it_('Sint', 'int16'), 300);
      expect(w.ok).toBe(false);
      expect((await d.read([it_('Sint', 'int16')]))[0]?.value).toBe(5);
      expect((await d.write(it_('Dint.3', 'bool'), true)).ok).toBe(false);
      await d.disconnect();
    });

    it('reads one bit of an integer tag', async () => {
      const d = await open();
      await d.write(it_('Int', 'int16'), 0b101);
      const r = await d.read([it_('Int.0', 'bool'), it_('Int.1', 'bool'), it_('Int.2', 'bool')]);
      expect(r.map((x) => x.value)).toEqual([true, false, true]);
      await d.disconnect();
    });

    it('rejects reads once the server is gone', async () => {
      const own = await startCpppo(python!, ['X=DINT']);
      const d = new EnipDriver(ctx, {
        host: '127.0.0.1',
        port: own.port,
        timeoutMs: 800,
        route: false,
      });
      await d.connect();
      expect((await d.read([it_('X', 'int32')]))[0]?.quality).toBe('good');
      await own.stop();
      await expect(d.read([it_('X', 'int32')])).rejects.toThrow();
      expect(d.diagnostics().details).toMatchObject({ connected: false });
      await d.disconnect();
    });
  },
);
