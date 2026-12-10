import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StatusCodes } from 'node-opcua-client';
import type { Driver, DriverContext, ItemUpdate } from '@openscada/plugin-api';
import { opcUaFactory } from '../src/index.js';
import { startServer, type TestServer } from './server.js';

const warnings: string[] = [];
const ctx: DriverContext = {
  connectionName: 'ua',
  logger: { debug() {}, info() {}, warn: (m) => void warnings.push(m), error() {} },
  now: Date.now,
};

let srv: TestServer;
let driver: Driver;
const node = (n: string) => `ns=1;s=${n}`;
const make = (extra: Record<string, unknown> = {}) =>
  opcUaFactory.create(ctx, { endpoint: srv.url, requestTimeoutMs: 3000, ...extra });

beforeEach(async () => {
  warnings.length = 0;
  srv = await startServer();
  driver = make();
  await driver.connect();
}, 60_000);
afterEach(async () => {
  await driver.disconnect();
  await srv.stop();
}, 30_000);

describe('OPC UA driver against a real OPC UA server (node-opcua)', () => {
  it('reads values of several types with quality and source timestamps', async () => {
    const res = await driver.read([
      { address: node('Level'), type: 'float64' },
      { address: node('Run'), type: 'bool' },
      { address: node('Count'), type: 'int32' },
      { address: node('Text'), type: 'string' },
      { address: node('Big'), type: 'int64' },
    ]);
    expect(res.map((r) => r.value)).toEqual([12.5, false, 7, 'hello', 4294967296]);
    expect(res.every((r) => r.quality === 'good')).toBe(true);
    expect(res[0]?.timestamp).toBeGreaterThan(Date.now() - 60_000);
  });

  it('reports unknown nodes and bad/uncertain statuses without failing the whole read', async () => {
    srv.vars.status = StatusCodes.UncertainSensorNotAccurate;
    const res = await driver.read([
      { address: node('Nope'), type: 'float64' },
      { address: node('Flaky'), type: 'float64' },
      { address: node('Level'), type: 'float64' },
    ]);
    expect(res[0]).toMatchObject({ value: null, quality: 'bad', subQuality: 'config_error' });
    expect(res[1]).toMatchObject({ value: 3.5, quality: 'uncertain', subQuality: 'sensor_fail' });
    expect(res[2]).toMatchObject({ value: 12.5, quality: 'good' });
  });

  it('delivers subscription updates on change only', async () => {
    const updates: ItemUpdate[] = [];
    const sub = await driver.subscribe!(
      [
        { address: node('Level'), type: 'float64' },
        { address: node('Run'), type: 'bool' },
      ],
      (u) => updates.push(...u),
      { samplingMs: 100 },
    );
    await expect.poll(() => updates.length, { timeout: 5000 }).toBeGreaterThanOrEqual(2); // initial values
    const before = updates.length;
    await new Promise((r) => setTimeout(r, 600));
    expect(updates.length).toBe(before); // nothing changed → nothing sent
    srv.vars.level = 99;
    await expect.poll(() => updates.some((u) => u.value === 99), { timeout: 5000 }).toBe(true);
    await sub.unsubscribe();
  });

  it('flags monitored items the server refuses', async () => {
    const updates: ItemUpdate[] = [];
    const sub = await driver.subscribe!(
      [{ address: node('DoesNotExist'), type: 'float64' }],
      (u) => updates.push(...u),
      { samplingMs: 100 },
    );
    await expect.poll(() => updates[0]?.quality, { timeout: 5000 }).toBe('bad');
    expect(updates[0]?.subQuality).toBe('config_error');
    await sub.unsubscribe();
  });

  it('writes values using the node data type, and reports refusals', async () => {
    expect(await driver.write({ address: node('Level'), type: 'float64' }, 55.5)).toEqual({
      ok: true,
    });
    expect(srv.vars.level).toBe(55.5);
    expect(await driver.write({ address: node('Run'), type: 'bool' }, true)).toEqual({ ok: true });
    expect(srv.vars.run).toBe(true);
    expect(await driver.write({ address: node('Count'), type: 'int32' }, 3)).toEqual({ ok: true });
    expect(srv.vars.count).toBe(3);
    expect(await driver.write({ address: node('Text'), type: 'string' }, 'abc')).toEqual({
      ok: true,
    });
    const ro = await driver.write({ address: node('ReadOnly'), type: 'float64' }, 2);
    expect(ro.ok).toBe(false);
    expect(ro.error).toMatch(/Bad/);
    expect(
      await driver.write({ address: node('Level'), type: 'float64' }, 'x' as never),
    ).toMatchObject({ ok: false });
  });

  it('browses the address space', async () => {
    const root = await driver.browse!();
    const plant = root.find((n) => n.name === 'Plant');
    expect(plant).toBeDefined();
    const kids = await driver.browse!(plant?.path);
    expect(kids.map((k) => k.name)).toEqual(expect.arrayContaining(['Level', 'Run', 'Count']));
    expect(kids.find((k) => k.name === 'Level')?.hasChildren).toBe(false);
  });

  it('notices a server that goes away and works again after reconnecting', async () => {
    const lost = new Promise<Error>((res) => {
      void driver.subscribe!([{ address: node('Level'), type: 'float64' }], () => {}, {
        samplingMs: 100,
        onError: res,
      });
    });
    const port = srv.port;
    await srv.stop();
    await expect(
      Promise.race([
        lost,
        new Promise<Error>((r) => setTimeout(() => r(new Error('TIMEOUT')), 25_000)),
      ]),
    ).resolves.toBeInstanceOf(Error);
    await expect(driver.read([{ address: node('Level'), type: 'float64' }])).rejects.toThrow();
    await driver.disconnect();
    srv = await startServer({ port });
    await driver.connect();
    expect((await driver.read([{ address: node('Level'), type: 'float64' }]))[0]?.value).toBe(12.5);
  }, 60_000);

  it('cannot connect to a dead endpoint', async () => {
    const d = opcUaFactory.create(ctx, {
      endpoint: 'opc.tcp://127.0.0.1:1/none',
      requestTimeoutMs: 1000,
    });
    await expect(d.connect()).rejects.toThrow();
  });

  it('exposes diagnostics', () => {
    expect(driver.diagnostics().details).toMatchObject({ session: 'open', security: 'None/None' });
  });
});

describe('secure channel and authentication', () => {
  let pki: string;
  beforeEach(() => {
    pki = mkdtempSync(path.join(os.tmpdir(), 'openscada-pki-'));
  });
  afterEach(() => rmSync(pki, { recursive: true, force: true }));

  const secure = (s: TestServer, extra: Record<string, unknown> = {}) =>
    opcUaFactory.create(ctx, {
      endpoint: s.url,
      securityMode: 'SignAndEncrypt',
      securityPolicy: 'Basic256Sha256',
      trustServerCertificate: true,
      pkiDir: pki,
      requestTimeoutMs: 8000,
      ...extra,
    });

  it('reads over SignAndEncrypt / Basic256Sha256 with an automatically trusted server certificate', async () => {
    const s = await startServer({ secure: true });
    const d = secure(s);
    await d.connect();
    expect(d.diagnostics().details).toMatchObject({ security: 'SignAndEncrypt/Basic256Sha256' });
    expect((await d.read([{ address: node('Level'), type: 'float64' }]))[0]?.value).toBe(12.5);
    await d.disconnect();
    await s.stop();
  }, 90_000);

  it('logs in with a user name and a password taken from the environment', async () => {
    const s = await startServer({ secure: true, users: { operator: 's3cret' } });
    const auth = { type: 'username', username: 'operator', passwordEnv: 'OPENSCADA_TEST_OPC_PW' };
    process.env.OPENSCADA_TEST_OPC_PW = 's3cret';
    const ok = secure(s, { auth });
    await ok.connect();
    expect((await ok.read([{ address: node('Level'), type: 'float64' }]))[0]?.value).toBe(12.5);
    expect(await ok.write({ address: node('Level'), type: 'float64' }, 1)).toEqual({ ok: true });
    await ok.disconnect();

    process.env.OPENSCADA_TEST_OPC_PW = 'wrong';
    await expect(secure(s, { auth }).connect()).rejects.toThrow();

    delete process.env.OPENSCADA_TEST_OPC_PW;
    await expect(secure(s, { auth }).connect()).rejects.toThrow(/OPENSCADA_TEST_OPC_PW/);

    await expect(secure(s).connect()).rejects.toThrow(); // anonymous is refused by this server
    await s.stop();
  }, 120_000);
});
