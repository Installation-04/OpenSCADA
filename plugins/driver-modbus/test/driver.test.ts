import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import ModbusRTU from 'modbus-serial';
import type { Driver, DriverContext } from '@openscada/plugin-api';
import { crc16, modbusRtuFactory, modbusTcpFactory } from '../src/index.js';

/** An independent Modbus implementation (modbus-serial) acts as the device. */
const { ServerTCP } = ModbusRTU as unknown as {
  ServerTCP: new (
    vector: object,
    opts: object,
  ) => { close(cb: () => void): void; on(e: string, f: (e: Error) => void): void };
};

const ctx: DriverContext = {
  connectionName: 'plc',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: Date.now,
};

const holding = new Uint16Array(300);
const input = new Uint16Array(300);
const coils = new Array<boolean>(100).fill(false);
const discrete = new Array<boolean>(100).fill(false);
const seen: string[] = [];

const modbusError = (code: number) => Object.assign(new Error('modbus'), { modbusErrorCode: code });

const vector = {
  getHoldingRegister: (a: number, _u: number, cb: (e: Error | null, v?: number) => void) => {
    seen.push(`holding ${a}+1`);
    if (a >= 250) return cb(modbusError(2));
    cb(null, holding[a]);
  },
  getMultipleHoldingRegisters: (
    a: number,
    n: number,
    _u: number,
    cb: (e: Error | null, v?: number[]) => void,
  ) => {
    seen.push(`holding ${a}+${n}`);
    if (a + n > 250) return cb(modbusError(2));
    cb(null, Array.from(holding.slice(a, a + n)));
  },
  getInputRegister: (a: number, _u: number, cb: (e: Error | null, v?: number) => void) =>
    cb(null, input[a]),
  getMultipleInputRegisters: (
    a: number,
    n: number,
    _u: number,
    cb: (e: Error | null, v?: number[]) => void,
  ) => cb(null, Array.from(input.slice(a, a + n))),
  getCoil: (a: number, _u: number, cb: (e: Error | null, v?: boolean) => void) =>
    cb(null, coils[a]),
  getDiscreteInput: (a: number, _u: number, cb: (e: Error | null, v?: boolean) => void) =>
    cb(null, discrete[a]),
  setRegister: (a: number, v: number, _u: number, cb: (e: Error | null) => void) => {
    if (a >= 250) return cb(modbusError(2));
    holding[a] = v;
    cb(null);
  },
  setCoil: (a: number, v: boolean, _u: number, cb: (e: Error | null) => void) => {
    coils[a] = v;
    cb(null);
  },
};

let server: { close(cb: () => void): void };
let port: number;
let driver: Driver;

async function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => res(p));
    });
  });
}

beforeEach(async () => {
  holding.fill(0);
  input.fill(0);
  coils.fill(false);
  discrete.fill(false);
  seen.length = 0;
  port = await freePort();
  server = new ServerTCP(vector, { host: '127.0.0.1', port, debug: false, unitID: 1 });
  await new Promise((r) => setTimeout(r, 100));
  driver = modbusTcpFactory.create(ctx, { host: '127.0.0.1', port, timeoutMs: 500 });
  await driver.connect();
});
afterEach(async () => {
  await driver.disconnect();
  await new Promise<void>((r) => server.close(() => r()));
});

describe('Modbus TCP against an independent server', () => {
  it('reads registers of every type and bits, in one merged request when close together', async () => {
    holding[10] = 0xffff; // int16 -1
    holding[11] = 0x4120; // float32 10.0 (ABCD) in 11..12
    holding[12] = 0x0000;
    holding[13] = 0b1000; // bit 3
    holding[14] = 7; // uint16
    input[0] = 123;
    coils[4] = true;
    discrete[2] = true;
    const res = await driver.read([
      { address: 'holding:10', type: 'int16' },
      { address: 'holding:11', type: 'float32' },
      { address: 'holding:13.3', type: 'bool' },
      { address: 'holding:13.2', type: 'bool' },
      { address: 'holding:14', type: 'uint16' },
      { address: 'input:0', type: 'uint16' },
      { address: 'coil:4', type: 'bool' },
      { address: 'discrete:2', type: 'bool' },
      { address: '40001', type: 'uint16' },
    ]);
    expect(res.map((r) => r.value)).toEqual([-1, 10, true, false, 7, 123, true, true, 0]);
    expect(res.every((r) => r.quality === 'good')).toBe(true);
    // offsets 10..14 are one request; offset 0 is too far away (gap > 4) for a merge
    expect(seen.filter((s) => s.startsWith('holding')).sort()).toEqual([
      'holding 0+1',
      'holding 10+5',
    ]);
  });

  it('honours the byte order, per connection and per address', async () => {
    holding[20] = 0x0000;
    holding[21] = 0x4120; // CDAB
    const d2 = modbusTcpFactory.create(ctx, { host: '127.0.0.1', port, byteOrder: 'CDAB' });
    await d2.connect();
    expect((await d2.read([{ address: 'holding:20', type: 'float32' }]))[0]?.value).toBe(10);
    expect((await driver.read([{ address: 'holding:20:CDAB', type: 'float32' }]))[0]?.value).toBe(
      10,
    );
    await d2.disconnect();
  });

  it('splits requests that exceed the configured block size', async () => {
    const d2 = modbusTcpFactory.create(ctx, {
      host: '127.0.0.1',
      port,
      maxRegistersPerRead: 10,
      maxGap: 100,
    });
    await d2.connect();
    await d2.read([
      { address: 'holding:0', type: 'uint16' },
      { address: 'holding:30', type: 'uint16' },
    ]);
    expect(seen).toEqual(['holding 0+1', 'holding 30+1']);
    await d2.disconnect();
  });

  it('turns an exception into bad quality for that block only', async () => {
    holding[5] = 9;
    const res = await driver.read([
      { address: 'holding:5', type: 'uint16' },
      { address: 'holding:260', type: 'uint16' },
    ]);
    expect(res[0]).toMatchObject({ value: 9, quality: 'good' });
    expect(res[1]).toMatchObject({ value: null, quality: 'bad', subQuality: 'config_error' });
    expect(driver.diagnostics().details).toMatchObject({ exceptions: 1 });
  });

  it('flags invalid addresses and unsupported types as configuration errors without failing the read', async () => {
    const res = await driver.read([
      { address: 'bogus', type: 'uint16' },
      { address: 'holding:1', type: 'string' },
      { address: 'holding:2', type: 'uint16' },
    ]);
    expect(res.map((r) => r.subQuality)).toEqual(['config_error', 'config_error', undefined]);
    expect(res[2]?.quality).toBe('good');
    expect(String(driver.diagnostics().details?.configWarnings)).toContain('bogus');
  });

  it('writes coils, registers, multi-register floats and register bits', async () => {
    expect(await driver.write({ address: 'coil:3', type: 'bool' }, true)).toEqual({ ok: true });
    expect(coils[3]).toBe(true);
    expect(await driver.write({ address: 'holding:40', type: 'uint16' }, 1234)).toEqual({
      ok: true,
    });
    expect(holding[40]).toBe(1234);
    expect(await driver.write({ address: 'holding:50', type: 'float32' }, 10)).toEqual({
      ok: true,
    });
    expect([holding[50], holding[51]]).toEqual([0x4120, 0]);
    holding[60] = 0b0001;
    expect(await driver.write({ address: 'holding:60.2', type: 'bool' }, true)).toEqual({
      ok: true,
    });
    expect(holding[60]).toBe(0b0101);
    expect(await driver.write({ address: 'holding:60.0', type: 'bool' }, false)).toEqual({
      ok: true,
    });
    expect(holding[60]).toBe(0b0100);
  });

  it('reports refused writes without throwing', async () => {
    expect(await driver.write({ address: 'holding:260', type: 'uint16' }, 1)).toMatchObject({
      ok: false,
      error: expect.stringContaining('illegal data address'),
    });
    expect(await driver.write({ address: 'input:1', type: 'uint16' }, 1)).toMatchObject({
      ok: false,
    });
    expect(await driver.write({ address: 'holding:1', type: 'int16' }, 70000)).toMatchObject({
      ok: false,
      error: expect.stringContaining('does not fit'),
    });
  });

  it('detects a lost link: reads fail, then reconnecting works', async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await expect(driver.read([{ address: 'holding:1', type: 'uint16' }])).rejects.toThrow();
    await driver.disconnect();
    server = new ServerTCP(vector, { host: '127.0.0.1', port, debug: false, unitID: 1 });
    await new Promise((r) => setTimeout(r, 100));
    await driver.connect();
    holding[1] = 42;
    expect((await driver.read([{ address: 'holding:1', type: 'uint16' }]))[0]?.value).toBe(42);
  });

  it('times out on a device that never answers', async () => {
    const silent = net.createServer((s) => s.on('data', () => {}));
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', () => r()));
    const p = (silent.address() as net.AddressInfo).port;
    const d = modbusTcpFactory.create(ctx, { host: '127.0.0.1', port: p, timeoutMs: 150 });
    await d.connect();
    await expect(d.read([{ address: 'holding:1', type: 'uint16' }])).rejects.toThrow(
      /No response within 150 ms/,
    );
    expect(d.diagnostics().details).toMatchObject({ timeouts: 1 });
    await d.disconnect();
    await new Promise<void>((r) => silent.close(() => r()));
  });

  it('fails cleanly when nothing listens', async () => {
    const dead = await freePort();
    const d = modbusTcpFactory.create(ctx, { host: '127.0.0.1', port: dead });
    await expect(d.connect()).rejects.toThrow(/Cannot connect/);
  });
});

describe('Modbus RTU framing over TCP (gateway style)', () => {
  /** A scripted serial gateway: answers with hand-built RTU frames checked against published examples. */
  function gateway(handler: (req: Buffer) => Buffer | undefined) {
    return new Promise<{ port: number; server: net.Server; requests: Buffer[] }>((resolve) => {
      const requests: Buffer[] = [];
      const server = net.createServer((s) => {
        s.on('data', (d) => {
          requests.push(d);
          const out = handler(d);
          if (out) s.write(out);
        });
      });
      server.listen(0, '127.0.0.1', () =>
        resolve({ port: (server.address() as net.AddressInfo).port, server, requests }),
      );
    });
  }
  const withCrc = (b: number[]) => {
    const body = Buffer.from(b);
    const out = Buffer.alloc(body.length + 2);
    body.copy(out);
    out.writeUInt16LE(crc16(body), body.length);
    return out;
  };

  it('reads registers (Wikipedia example) and writes a register', async () => {
    const gw = await gateway((req) => {
      if (req.toString('hex') === '1103006b00037687')
        return Buffer.from('110306ae41565243404 9ad'.replace(' ', ''), 'hex');
      if (req[1] === 0x06) return req; // echo
      return undefined;
    });
    const d = modbusRtuFactory.create(ctx, {
      transport: { type: 'tcp', host: '127.0.0.1', port: gw.port },
      unitId: 0x11,
      timeoutMs: 300,
    });
    await d.connect();
    const res = await d.read([
      { address: 'holding:107', type: 'uint16' },
      { address: 'holding:108', type: 'uint16' },
      { address: 'holding:109', type: 'uint16' },
    ]);
    expect(res.map((r) => r.value)).toEqual([0xae41, 0x5652, 0x4340]);
    expect(gw.requests[0]?.toString('hex')).toBe('1103006b00037687');
    expect(await d.write({ address: 'holding:5', type: 'uint16' }, 3)).toEqual({ ok: true });
    await d.disconnect();
    gw.server.close();
  });

  it('retries once after a corrupted answer, then succeeds', async () => {
    let n = 0;
    const gw = await gateway(() => {
      n++;
      const good = withCrc([1, 3, 2, 0, 5]);
      if (n === 1) {
        const bad = Buffer.from(good);
        bad[4] = 9; // payload changed, CRC now wrong
        return bad;
      }
      return good;
    });
    const d = modbusRtuFactory.create(ctx, {
      transport: { type: 'tcp', host: '127.0.0.1', port: gw.port },
      timeoutMs: 300,
    });
    await d.connect();
    expect((await d.read([{ address: 'holding:0', type: 'uint16' }]))[0]?.value).toBe(5);
    expect(d.diagnostics().details).toMatchObject({ crcErrors: 1 });
    await d.disconnect();
    gw.server.close();
  });

  it('writes a register bit atomically with Mask Write (FC 0x16) when configured', async () => {
    const gw = await gateway((req) => (req[1] === 0x16 ? req : undefined));
    const d = modbusRtuFactory.create(ctx, {
      transport: { type: 'tcp', host: '127.0.0.1', port: gw.port },
      bitWrite: 'mask',
      timeoutMs: 300,
    });
    await d.connect();
    expect(await d.write({ address: 'holding:5.2', type: 'bool' }, true)).toEqual({ ok: true });
    expect(gw.requests[0]?.subarray(0, 8).toString('hex')).toBe('0116' + '0005' + 'fffb' + '0004');
    expect(await d.write({ address: 'holding:5.2', type: 'bool' }, false)).toEqual({ ok: true });
    expect(gw.requests[1]?.subarray(0, 8).toString('hex')).toBe('0116' + '0005' + 'fffb' + '0000');
    await d.disconnect();
    gw.server.close();
  });

  it('maps an exception frame to bad quality', async () => {
    const gw = await gateway(() => withCrc([1, 0x83, 2]));
    const d = modbusRtuFactory.create(ctx, {
      transport: { type: 'tcp', host: '127.0.0.1', port: gw.port },
      timeoutMs: 300,
    });
    await d.connect();
    expect((await d.read([{ address: 'holding:0', type: 'uint16' }]))[0]).toMatchObject({
      quality: 'bad',
      subQuality: 'config_error',
    });
    await d.disconnect();
    gw.server.close();
  });

  it('says clearly when the serial add-on is missing or the port cannot be opened', async () => {
    const d = modbusRtuFactory.create(ctx, {
      transport: { type: 'serial', path: '/dev/does-not-exist', baudRate: 9600 },
    });
    await expect(d.connect()).rejects.toThrow(/Cannot open \/dev\/does-not-exist|serialport/);
  });
});
