import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createServer, type OpenScadaServer } from '../src/index.js';
import {
  findC104Python,
  startC104,
  type C104Server,
} from '../../../plugins/driver-iec104/test/c104.js';

// The whole chain, from the IEC 104 outstation (lib60870-C, independent) to the tag registry and alarms.
const python = findC104Python();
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

function project(port: number): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-iec104-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const d of ['connections', 'tags', 'alarms']) mkdirSync(path.join(dir, d));
  writeFileSync(
    path.join(dir, 'openscada.yaml'),
    'schema: openscada/project/v1\nname: IEC 104 chain\nserver: { host: 127.0.0.1, port: 8080 }\n',
  );
  writeFileSync(
    path.join(dir, 'connections', 'rtu.yaml'),
    `schema: openscada/connection/v1
name: rtu
driver: iec104
options: { host: 127.0.0.1, port: ${port}, commonAddresses: [1], t1Ms: 3000, t2Ms: 1000, t3Ms: 5000, interrogationTimeoutMs: 5000 }
`,
  );
  writeFileSync(
    path.join(dir, 'tags', 'tags.yaml'),
    `schema: openscada/tags/v1
tags:
  - { name: Line/Level, connection: rtu, address: '202:nc', type: float32 }
  - { name: Line/Pump, connection: rtu, address: '100>400:sc', type: bool, access: readwrite }
  - { name: Line/Setpoint, connection: rtu, address: '202>402:nc', type: float32, access: readwrite }
`,
  );
  writeFileSync(
    path.join(dir, 'alarms', 'alarms.yaml'),
    `schema: openscada/alarms/v1
alarms:
  - { name: Line.High, type: limit, tag: Line/Level, condition: high, limit: 50, priority: high }
`,
  );
  return dir;
}

describe.skipIf(!python)('IEC 104 through the server (real lib60870-C outstation)', () => {
  let c104: C104Server;
  let srv: OpenScadaServer;

  it('acquires, raises an alarm, writes, and survives the outstation restarting', async () => {
    c104 = await startC104(python!);
    cleanup.push(() => c104.stop());
    srv = await createServer({
      projectDir: project(c104.port),
      host: '127.0.0.1',
      port: 0,
      webRoot: '/nonexistent',
    });
    cleanup.push(() => srv.close());
    const a = await srv.listen();
    const base = `http://${a.host}:${a.port}`;
    const values = async () =>
      Object.fromEntries(
        (
          (await (await fetch(`${base}/api/v1/values`)).json()) as Array<{
            name: string;
            value: unknown;
            quality: string;
          }>
        ).map((v) => [v.name, v]),
      );

    // values from the interrogation
    await until(() => srv.runtime.registry.get('Line/Level')?.quality === 'good');
    expect((await values())['Line/Level']).toMatchObject({ value: 12.5, quality: 'good' });
    expect((await values())['Line/Pump']).toMatchObject({ value: true, quality: 'good' });

    // a spontaneous change from the outstation raises the alarm
    c104.set(202, 80.5);
    await until(() => srv.runtime.registry.get('Line/Level')?.value === 80.5);
    await until(() => srv.runtime.alarms.get('Line.High')?.state === 'active_unack');

    // writes go to the command address and come back on the read address
    expect(await srv.runtime.write('Line/Pump', false, 'test')).toEqual({ ok: true });
    await until(() => srv.runtime.registry.get('Line/Pump')?.value === false);
    expect(await srv.runtime.write('Line/Setpoint', 10.25, 'test')).toEqual({ ok: true });
    await until(() => srv.runtime.registry.get('Line/Level')?.value === 10.25);
    expect(c104.commands()).toEqual(
      expect.arrayContaining(['Type.C_SC_NA_1 400 False', 'Type.C_SE_NC_1 402 10.25']),
    );

    // the outstation goes away: the tags turn bad, and recover when it is back on the same port
    const port = c104.port;
    await c104.stop();
    await until(() => srv.runtime.registry.get('Line/Level')?.quality === 'bad');
    expect(srv.runtime.connections()[0]).toMatchObject({ name: 'rtu', protocol: 'iec104' });
    c104 = await startC104(python!, port);
    cleanup.push(() => c104.stop());
    await until(() => srv.runtime.registry.get('Line/Level')?.quality === 'good', 30000);
    expect(srv.runtime.registry.get('Line/Level')?.value).toBe(12.5);
  }, 90000);
});
