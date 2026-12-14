import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import { Dnp3Sim } from '../../../plugins/driver-dnp3/test/sim.js';

// Whole chain with our own DNP3 outstation (not an independent implementation).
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

describe('DNP3 through the server (own outstation)', () => {
  it('acquires, raises an alarm from an event, writes, and recovers after a link drop', async () => {
    const sim = new Dnp3Sim();
    await sim.start();
    const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-dnp3-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const d of ['connections', 'tags', 'alarms']) mkdirSync(path.join(dir, d));
    writeFileSync(
      path.join(dir, 'openscada.yaml'),
      'schema: openscada/project/v1\nname: DNP3 chain\nserver: { host: 127.0.0.1, port: 8080 }\n',
    );
    writeFileSync(
      path.join(dir, 'connections', 'rtu.yaml'),
      `schema: openscada/connection/v1\nname: rtu\ndriver: dnp3\noptions: { host: 127.0.0.1, port: ${sim.port}, timeoutMs: 500, eventPollMs: 100 }\n`,
    );
    writeFileSync(
      path.join(dir, 'tags', 'tags.yaml'),
      `schema: openscada/tags/v1
tags:
  - { name: Tank/Level, connection: rtu, address: AI1, type: float32 }
  - { name: Pump/Run, connection: rtu, address: BO1, type: bool, access: readwrite }
  - { name: Tank/Setpoint, connection: rtu, address: AO0, type: float32, access: readwrite }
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
    expect(srv.runtime.registry.get('Tank/Level')?.value).toBe(12.5);
    expect(srv.runtime.registry.get('Pump/Run')?.value).toBe(true);

    sim.setAnalog(1, 80);
    await until(() => srv.runtime.alarms.get('Tank.High')?.state === 'active_unack');

    expect(await srv.runtime.write('Pump/Run', false, 'test')).toEqual({ ok: true });
    expect(await srv.runtime.write('Tank/Setpoint', 42.5, 'test')).toEqual({ ok: true });
    expect(sim.bo[1]).toBe(0);
    expect(sim.ao[0]).toBe(42.5);

    sim.dropAll();
    await until(() => srv.runtime.registry.get('Tank/Level')?.quality === 'bad');
    await until(() => srv.runtime.registry.get('Tank/Level')?.quality === 'good', 30000);
    expect(srv.runtime.connections()[0]).toMatchObject({ name: 'rtu', protocol: 'dnp3' });
    await sim.stop();
  }, 60000);
});
