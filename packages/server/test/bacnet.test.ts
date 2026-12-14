import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import {
  findBacnetPython,
  startBacnetDevice,
  type BacnetDevice,
} from '../../../plugins/driver-bacnet/test/bacpypes.js';

// The whole chain, from a bacpypes3 BACnet/IP device (independent stack) to the tag registry and alarms.
const python = findBacnetPython();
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

describe.skipIf(!python)('BACnet through the server (real bacpypes3 device)', () => {
  it('acquires, raises an alarm, writes, and survives the device restarting', async () => {
    let dev: BacnetDevice = await startBacnetDevice(python!);
    cleanup.push(() => dev.stop());
    const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-bacnet-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const d of ['connections', 'tags', 'alarms']) mkdirSync(path.join(dir, d));
    writeFileSync(
      path.join(dir, 'openscada.yaml'),
      'schema: openscada/project/v1\nname: BACnet chain\nserver: { host: 127.0.0.1, port: 8080 }\n',
    );
    writeFileSync(
      path.join(dir, 'connections', 'bms.yaml'),
      `schema: openscada/connection/v1\nname: bms\ndriver: bacnet-ip\noptions: { host: 127.0.0.1, port: ${dev.port}, deviceInstance: 1234, timeoutMs: 800, retries: 0 }\n`,
    );
    writeFileSync(
      path.join(dir, 'tags', 'tags.yaml'),
      `schema: openscada/tags/v1
tags:
  - { name: Room/Temp, connection: bms, address: AI1, type: float32 }
  - { name: Room/Setpoint, connection: bms, address: AV2, type: float32, access: readwrite }
  - { name: Fan/Run, connection: bms, address: BV3, type: bool, access: readwrite }
`,
    );
    writeFileSync(
      path.join(dir, 'alarms', 'alarms.yaml'),
      `schema: openscada/alarms/v1
alarms:
  - { name: Room.High, type: limit, tag: Room/Temp, condition: high, limit: 50, priority: high }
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
    await until(() => srv.runtime.registry.get('Room/Temp')?.quality === 'good');
    expect(srv.runtime.registry.get('Room/Temp')?.value).toBe(12.5);
    expect(srv.runtime.registry.get('Fan/Run')?.value).toBe(false);

    dev.set('analog-input,1', 80.5);
    await until(() => srv.runtime.registry.get('Room/Temp')?.value === 80.5);
    await until(() => srv.runtime.alarms.get('Room.High')?.state === 'active_unack');

    expect(await srv.runtime.write('Fan/Run', true, 'test')).toEqual({ ok: true });
    expect(await srv.runtime.write('Room/Setpoint', 21.5, 'test')).toEqual({ ok: true });
    await until(() => srv.runtime.registry.get('Fan/Run')?.value === true);
    await until(() => srv.runtime.registry.get('Room/Setpoint')?.value === 21.5);

    const port = dev.port;
    await dev.stop();
    await until(() => srv.runtime.registry.get('Room/Temp')?.quality === 'bad', 20000);
    expect(srv.runtime.connections()[0]).toMatchObject({ name: 'bms', protocol: 'bacnet-ip' });
    dev = await startBacnetDevice(python!, port);
    cleanup.push(() => dev.stop());
    await until(() => srv.runtime.registry.get('Room/Temp')?.quality === 'good', 40000);
    expect(srv.runtime.registry.get('Room/Temp')?.value).toBe(12.5);
  }, 120000);
});
