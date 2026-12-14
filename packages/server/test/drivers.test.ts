import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ModbusRTU from 'modbus-serial';
import type { ConnectionStatus, TagSnapshot } from '@openscada/protocol';
import { createServer, type OpenScadaServer } from '../src/index.js';
import {
  freePort,
  startServer as startOpcServer,
  type TestServer,
} from '../../../plugins/driver-opcua/test/server.js';

const { ServerTCP } = ModbusRTU as unknown as {
  ServerTCP: new (v: object, o: object) => { close(cb: () => void): void };
};

const holding = new Uint16Array(100);
const vector = {
  getHoldingRegister: (a: number, _u: number, cb: (e: null, v: number) => void) =>
    cb(null, holding[a] as number),
  getMultipleHoldingRegisters: (
    a: number,
    n: number,
    _u: number,
    cb: (e: null, v: number[]) => void,
  ) => cb(null, Array.from(holding.slice(a, a + n))),
  setRegister: (a: number, v: number, _u: number, cb: (e: null) => void) => {
    holding[a] = v;
    cb(null);
  },
};

let dir: string;
let srv: OpenScadaServer;
let base: string;
let mb: { close(cb: () => void): void } | undefined;
let mbPort: number;
let opc: TestServer;

const startModbus = async () => {
  mb = new ServerTCP(vector, { host: '127.0.0.1', port: mbPort, debug: false, unitID: 1 });
  await new Promise((r) => setTimeout(r, 150));
};
const stopModbus = () => new Promise<void>((r) => (mb ? mb.close(() => r()) : r()));
const tag = async (name: string) =>
  (await (await fetch(`${base}/api/v1/values/${name}`)).json()) as TagSnapshot;
const conns = async () =>
  (await (await fetch(`${base}/api/v1/connections`)).json()) as ConnectionStatus[];
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
const write = (tagName: string, value: unknown) =>
  fetch(`${base}/api/v1/write`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tag: tagName, value }),
  });

beforeAll(async () => {
  mbPort = await freePort();
  await startModbus();
  opc = await startOpcServer();
  holding[10] = 0x4120; // 10.0 as float32 (ABCD) in registers 10..11
  dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-drivers-'));
  for (const d of ['connections', 'tags']) mkdirSync(path.join(dir, d));
  writeFileSync(path.join(dir, 'openscada.yaml'), 'schema: openscada/project/v1\nname: Drivers\n');
  writeFileSync(
    path.join(dir, 'connections', 'mb.yaml'),
    `schema: openscada/connection/v1\nname: mb\ndriver: modbus-tcp\noptions: { host: 127.0.0.1, port: ${mbPort}, timeoutMs: 400 }\n`,
  );
  writeFileSync(
    path.join(dir, 'connections', 'ua.yaml'),
    `schema: openscada/connection/v1\nname: ua\ndriver: opcua\noptions: { endpoint: '${opc.url}', requestTimeoutMs: 4000 }\n`,
  );
  writeFileSync(
    path.join(dir, 'tags', 'tags.yaml'),
    `schema: openscada/tags/v1
tags:
  - { name: Mb/Temp, connection: mb, address: 'holding:10', type: float32, scan: 200ms }
  - { name: Mb/Setpoint, connection: mb, address: 'holding:20', type: uint16, scan: 200ms, access: readwrite }
  - { name: Ua/Level, connection: ua, address: 'ns=1;s=Level', type: float64, scan: 200ms }
  - { name: Ua/Run, connection: ua, address: 'ns=1;s=Run', type: bool, scan: 200ms, access: readwrite }
`,
  );
  srv = await createServer({
    projectDir: dir,
    host: '127.0.0.1',
    port: 0,
    webRoot: '/nonexistent',
    runtime: { connection: { backoffBaseMs: 200, backoffMaxMs: 500, timeoutMs: 4000 } },
  });
  const { host, port } = await srv.listen();
  base = `http://${host}:${port}`;
}, 90_000);

afterAll(async () => {
  await srv?.close();
  await stopModbus();
  await opc?.stop();
  rmSync(dir, { recursive: true, force: true });
}, 60_000);

describe('real drivers through the server (each in its own worker thread)', () => {
  it('connects both drivers in workers and publishes good values', async () => {
    await expect
      .poll(async () => (await conns()).every((c) => c.state === 'connected'), { timeout: 20_000 })
      .toBe(true);
    for (const c of await conns()) expect(c.details).toMatchObject({ isolation: 'worker' });
    await expect.poll(async () => (await tag('Mb/Temp')).value, { timeout: 5000 }).toBe(10);
    await expect
      .poll(async () => await tag('Ua/Level'), { timeout: 10_000 })
      .toMatchObject({ value: 12.5, quality: 'good' });
  }, 40_000);

  it('writes through to the devices', async () => {
    expect((await write('Mb/Setpoint', 321)).status).toBe(200);
    expect(holding[20]).toBe(321);
    expect((await write('Ua/Run', true)).status).toBe(200);
    expect(opc.vars.run).toBe(true);
    await expect.poll(async () => (await tag('Ua/Run')).value, { timeout: 5000 }).toBe(true);
  });

  it('keeps unchanged subscribed values good (no false "stale")', async () => {
    await settle(3500); // longer than the stale limit; OPC UA sends nothing while values do not change
    expect(await tag('Ua/Level')).toMatchObject({ quality: 'good' });
  }, 15_000);

  it('turns data bad when a device disappears and recovers by itself', async () => {
    await stopModbus();
    await expect.poll(async () => (await tag('Mb/Temp')).quality, { timeout: 15_000 }).toBe('bad');
    expect((await conns()).find((c) => c.name === 'mb')?.state).not.toBe('connected');
    expect((await tag('Ua/Level')).quality).toBe('good'); // the other connection is unaffected
    await startModbus();
    await expect.poll(async () => (await tag('Mb/Temp')).quality, { timeout: 20_000 }).toBe('good');
  }, 60_000);

  it('OPC UA: server stops (abruptly) and comes back; the worker contains library errors', async () => {
    const port = opc.port;
    await opc.stop();
    await expect.poll(async () => (await tag('Ua/Level')).quality, { timeout: 40_000 }).toBe('bad');
    expect((await tag('Mb/Temp')).quality).toBe('good'); // unaffected
    opc = await startOpcServer({ port });
    await expect
      .poll(async () => await tag('Ua/Level'), { timeout: 40_000 })
      .toMatchObject({ quality: 'good', value: 12.5 });
  }, 120_000);
});
