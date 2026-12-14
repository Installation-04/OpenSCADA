import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DriverContext, ItemRef } from '@openscada/plugin-api';
import { S7Driver, readRequest, writeRequest } from '../src/index.js';
import { findSnap7Python, pyClient, startSnap7, type Snap7Server } from './snap7.js';

const python = findSnap7Python();
const ctx: DriverContext = {
  connectionName: 's7',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: Date.now,
};

describe.skipIf(!python)('S7 driver against the Snap7 server (independent implementation)', () => {
  let srv: Snap7Server;
  beforeAll(async () => {
    srv = await startSnap7(python!);
  });
  afterAll(() => srv.stop());

  async function open(extra: Record<string, unknown> = {}) {
    const d = new S7Driver(ctx, { host: '127.0.0.1', port: srv.port, timeoutMs: 1500, ...extra });
    await d.connect();
    return d;
  }
  const it_ = (address: string, type: ItemRef['type']): ItemRef => ({ address, type });

  it('writes every type and reads it back; the independent client sees the same bytes', async () => {
    const d = await open();
    const w = async (a: string, t: ItemRef['type'], v: number | boolean | string) =>
      expect(await d.write(it_(a, t), v)).toEqual({ ok: true });
    await w('DB1.DBW0', 'int16', -1234);
    await w('DB1.DBW2', 'uint16', 54321);
    await w('DB1.DBD4', 'int32', -70000);
    await w('DB1.DBD8', 'uint32', 4_000_000_000);
    await w('DB1.DBD12', 'float32', 12.5);
    await w('DB1.DBD16', 'float64', -0.015625);
    await w('DB1.DBD24', 'int64', -123456789012);
    await w('DB1.DBX32.0', 'bool', true);
    await w('DB1.DBB40:string[10]', 'string', 'Pump 1');
    const items = [
      it_('DB1.DBW0', 'int16'),
      it_('DB1.DBW2', 'uint16'),
      it_('DB1.DBD4', 'int32'),
      it_('DB1.DBD8', 'uint32'),
      it_('DB1.DBD12', 'float32'),
      it_('DB1.DBD16', 'float64'),
      it_('DB1.DBD24', 'int64'),
      it_('DB1.DBX32.0', 'bool'),
      it_('DB1.DBX32.1', 'bool'),
      it_('DB1.DBB40:string[10]', 'string'),
    ];
    const r = await d.read(items);
    expect(r.map((x) => x.value)).toEqual([
      -1234,
      54321,
      -70000,
      4_000_000_000,
      12.5,
      -0.015625,
      -123456789012,
      true,
      false,
      'Pump 1',
    ]);
    expect(r.every((x) => x.quality === 'good')).toBe(true);
    // the Snap7 client reads what we wrote (word 0 = -1234 = 0xFB2E, float32 12.5 = 0x41480000)
    const raw = pyClient(python!, srv.port, 'print(bytes(c.db_read(1, 0, 16)).hex())');
    expect(raw.startsWith('fb2ed431')).toBe(true);
    expect(raw.slice(24)).toBe('41480000');
    await d.disconnect();
  });

  it('reads values the independent client wrote', async () => {
    pyClient(
      python!,
      srv.port,
      `import struct\nc.db_write(2, 0, bytearray(struct.pack('>hfdH', -7, 3.25, 2.5, 513)))\nc.mb_write(10, 2, bytearray([0x80, 0x01]))\nc.eb_write(0, 1, bytearray([0x04]))`,
    );
    const d = await open();
    const r = await d.read(
      [
        it_('DB2.DBW0', 'int16'),
        it_('DB2.DBD2', 'float32'),
        it_('DB2.DBD6', 'float64'),
        it_('DB2.DBW14', 'uint16'),
        it_('MB10', 'int16'),
        it_('M10.7', 'bool'),
        it_('M11.0', 'bool'),
        it_('I0.2', 'bool'),
      ].map((x) => (x.address === 'MB10' ? it_('MW10', 'uint16') : x)),
    );
    expect(r.map((x) => x.value)).toEqual([-7, 3.25, 2.5, 513, 0x8001, true, true, true]);
    await d.disconnect();
  });

  it('acknowledged bit writes in flags and outputs, word writes, and mismatched types refused', async () => {
    const d = await open();
    expect(await d.write(it_('M20.3', 'bool'), true)).toEqual({ ok: true });
    expect(await d.write(it_('Q0.0', 'bool'), true)).toEqual({ ok: true });
    expect(await d.write(it_('MW22', 'uint16'), 7)).toEqual({ ok: true });
    // The Snap7 test server ignores the bit index of a BIT write (it sets the byte to 1), so only the
    // acknowledgement and the byte-level effect can be checked here; the frame itself is compared
    // with python-snap7's own request builder below.
    expect(pyClient(python!, srv.port, 'print(c.mb_read(20, 1)[0], c.ab_read(0, 1)[0])')).toBe(
      '1 1',
    );
    expect(pyClient(python!, srv.port, 'print(bytes(c.mb_read(22, 2)).hex())')).toBe('0007');
    expect((await d.write(it_('MW22', 'float32'), 1)).ok).toBe(false);
    expect((await d.write(it_('MW22', 'int16'), 70000)).ok).toBe(false);
    await d.disconnect();
  });

  it('marks only the bad items: unknown DB, offset past the end; neighbours stay good', async () => {
    const d = await open();
    const r = await d.read([
      it_('DB1.DBW0', 'int16'),
      it_('DB9.DBW0', 'int16'),
      it_('DB1.DBW600', 'int16'),
      it_('DB1.DBW2', 'uint16'),
      it_('DB1.DBD4', 'int16'), // address does not fit the type
    ]);
    expect(r[0]?.quality).toBe('good');
    expect(r[3]?.quality).toBe('good');
    expect(r[1]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
    expect(r[2]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
    expect(r[4]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
    expect(d.diagnostics().details).toMatchObject({ itemErrors: 2 });
    await d.disconnect();
  });

  it('merges neighbouring items and splits large reads over several requests', async () => {
    const d = await open({ pduSize: 240 });
    const items: ItemRef[] = [];
    for (let i = 0; i < 100; i++) items.push(it_(`DB1.DBW${i * 4}`, 'uint16'));
    pyClient(python!, srv.port, 'c.db_write(1, 0, bytearray(range(256)) + bytearray(range(144)))');
    const before = (d.diagnostics().details as { requests: number }).requests;
    const r = await d.read(items);
    const used = (d.diagnostics().details as { requests: number }).requests - before;
    expect(r.every((x) => x.quality === 'good')).toBe(true);
    expect(r[1]?.value).toBe((4 << 8) | 5);
    expect(used).toBeGreaterThanOrEqual(2); // 400 bytes do not fit one 240-byte PDU
    expect(used).toBeLessThanOrEqual(4);
    expect((d.diagnostics().details as { pdu: number }).pdu).toBeLessThanOrEqual(480);
    await d.disconnect();
  });

  it('rejects bad addresses without touching the network', async () => {
    const d = await open();
    const r = await d.read([it_('DB1.DBW', 'int16'), { address: 'MW0' }]);
    expect(r.every((x) => x.quality === 'bad' && x.subQuality === 'config_error')).toBe(true);
    await d.disconnect();
  });

  it('fails the read when the PLC goes away, so the core reconnects', async () => {
    const own = await startSnap7(python!);
    const d = new S7Driver(ctx, { host: '127.0.0.1', port: own.port, timeoutMs: 800 });
    await d.connect();
    await d.read([it_('DB1.DBW0', 'int16')]);
    await own.stop();
    await expect(d.read([it_('DB1.DBW0', 'int16')])).rejects.toThrow();
    await d.disconnect();
    await expect(d.connect()).rejects.toThrow();
  });

  it('writes the same value from two drivers without corrupting neighbours', async () => {
    const a = await open();
    const b = await open();
    await Promise.all([
      a.write(it_('DB1.DBW100', 'uint16'), 111),
      b.write(it_('DB1.DBW102', 'uint16'), 222),
    ]);
    const r = await a.read([it_('DB1.DBW100', 'uint16'), it_('DB1.DBW102', 'uint16')]);
    expect(r.map((x) => x.value)).toEqual([111, 222]);
    await a.disconnect();
    await b.disconnect();
  });
});

describe.skipIf(!python)('request frames equal those built by python-snap7', () => {
  const py = (code: string): string => {
    const r = spawnSync(
      python!,
      [
        '-c',
        `from snap7.s7protocol import S7Protocol\nfrom snap7.datatypes import S7Area, S7WordLen\np = S7Protocol()\n${code}`,
      ],
      { encoding: 'utf8' },
    );
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  /** S7 PDU as built by python-snap7 with the sequence number zeroed. */
  const ref = (hex: string) => hex.slice(0, 8) + '0000' + hex.slice(12);
  const mine = (params: Buffer, body: Buffer) => {
    const head = Buffer.from([
      0x32,
      0x01,
      0,
      0,
      0,
      0,
      params.length >> 8,
      params.length & 0xff,
      body.length >> 8,
      body.length & 0xff,
    ]);
    return Buffer.concat([head, params, body]).toString('hex');
  };

  it('byte read of a DB', () => {
    const theirs = py('print(p.build_read_request(S7Area.DB, 3, 10, S7WordLen.BYTE, 4).hex())');
    expect(mine(readRequest([{ area: 'DB', db: 3, byte: 10, length: 4 }]), Buffer.alloc(0))).toBe(
      ref(theirs),
    );
  });
  it('byte read of flags', () => {
    const theirs = py('print(p.build_read_request(S7Area.MK, 0, 100, S7WordLen.BYTE, 16).hex())');
    expect(mine(readRequest([{ area: 'M', db: 0, byte: 100, length: 16 }]), Buffer.alloc(0))).toBe(
      ref(theirs),
    );
  });
  it('byte write', () => {
    const theirs = py(
      'print(p.build_write_request(S7Area.DB, 1, 6, S7WordLen.BYTE, bytes([1,2,3,4])).hex())',
    );
    const w = writeRequest({ area: 'DB', db: 1, byte: 6 }, Uint8Array.of(1, 2, 3, 4));
    expect(mine(w.params, w.body)).toBe(ref(theirs));
  });
  it('bit write (the bit address is byte*8+bit)', () => {
    const theirs = py(
      'print(p.build_write_request(S7Area.MK, 0, 20*8+3, S7WordLen.BIT, bytes([1])).hex())',
    );
    const w = writeRequest({ area: 'M', db: 0, byte: 20, bit: 3 }, Uint8Array.of(1));
    expect(mine(w.params, w.body)).toBe(ref(theirs));
  });
});
