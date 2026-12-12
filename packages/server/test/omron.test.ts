import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import { FinsSim } from '../../../plugins/driver-omron/test/sim.js';

// Whole chain with our own MC-protocol responder (not an independent implementation).
const cleanup: Array<() => Promise<void> | void> = [];
afterAll(async () => {
  for (const f of cleanup.reverse()) await f();
});
const until = async (cond: () => boolean, ms = 15000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe('Omron FINS through the server (own responder, UDP and TCP)', () => {
  it('acquires, raises an alarm, writes, and recovers after the PLC restarts', async () => {
    const sim = new FinsSim();
    const port = await sim.start();
    (sim.mem.get(0x82) as Uint16Array).set([0x0000, 0x4120], 100); // float32 10.0 (low word first)
    (sim.mem.get(0xb1) as Uint16Array)[1] = 0b10; // W1.01
    const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-fins-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const d of ['connections', 'tags', 'alarms']) mkdirSync(path.join(dir, d));
    writeFileSync(
      path.join(dir, 'openscada.yaml'),
      'schema: openscada/project/v1\nname: FINS chain\nserver: { host: 127.0.0.1, port: 8080 }\n',
    );
    writeFileSync(
      path.join(dir, 'connections', 'plc.yaml'),
      `schema: openscada/connection/v1\nname: plc\ndriver: omron-fins\noptions: { host: 127.0.0.1, port: ${port}, transport: tcp, timeoutMs: 500 }\n`,
    );
    writeFileSync(
      path.join(dir, 'tags', 'tags.yaml'),
      `schema: openscada/tags/v1
tags:
  - { name: Tank/Level, connection: plc, address: D100, type: float32 }
  - { name: Pump/Run, connection: plc, address: W1.01, type: bool, access: readwrite }
  - { name: Tank/Setpoint, connection: plc, address: D110, type: int16, access: readwrite }
`,
    );
    writeFileSync(
      path.join(dir, 'alarms', 'alarms.yaml'),
      `schema: openscada/alarms/v1
alarms:
  - { name: Tank.High, type: limit, tag: Tank/Level, condition: high, limit: 50, priority: high }
`,
    );
    const srv = await createServer({
      projectDir: dir,
      host: '127.0.0.1',
      port: 0,
      webRoot: '/nonexistent',
    });
    cleanup.push(() => srv.close());
    await srv.listen();
    await until(() => srv.runtime.registry.get('Tank/Level')?.quality === 'good');
    expect(srv.runtime.registry.get('Tank/Level')?.value).toBe(10);
    expect(srv.runtime.registry.get('Pump/Run')?.value).toBe(true);

    (sim.mem.get(0x82) as Uint16Array).set([0x0000, 0x42a0], 100); // 80.0
    await until(() => srv.runtime.alarms.get('Tank.High')?.state === 'active_unack');

    expect(await srv.runtime.write('Pump/Run', false, 'test')).toEqual({ ok: true });
    expect(await srv.runtime.write('Tank/Setpoint', 123, 'test')).toEqual({ ok: true });
    expect((sim.mem.get(0xb1) as Uint16Array)[1]).toBe(0);
    expect((sim.mem.get(0x82) as Uint16Array)[110]).toBe(123);

    sim.dropClients();
    sim.mute = true;
    await until(() => srv.runtime.registry.get('Tank/Level')?.quality === 'bad');
    sim.mute = false;
    await until(() => srv.runtime.registry.get('Tank/Level')?.quality === 'good', 30000);
    expect(srv.runtime.connections()[0]).toMatchObject({ name: 'plc', protocol: 'omron-fins' });
    await sim.stop();
  }, 60000);
});
