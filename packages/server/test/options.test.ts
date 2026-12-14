import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PluginRegistry, loadProject } from '@openscada/core';
import modbus from '@openscada/driver-modbus';
import opcua from '@openscada/driver-opcua';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-opts-'));
  mkdirSync(path.join(dir, 'connections'));
  writeFileSync(path.join(dir, 'openscada.yaml'), 'schema: openscada/project/v1\nname: P\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function load(conn: string) {
  writeFileSync(
    path.join(dir, 'connections', 'c.yaml'),
    `schema: openscada/connection/v1\nname: c\n${conn}`,
  );
  const reg = new PluginRegistry();
  await reg.add(modbus);
  await reg.add(opcua);
  return loadProject(dir, { knownDrivers: reg.driverNames(), driverSchemas: reg.driverSchemas() });
}

describe('driver options are validated against the driver schema', () => {
  it('accepts valid options', async () => {
    const p = await load(
      'driver: modbus-tcp\noptions: { host: 10.0.0.1, port: 502, byteOrder: CDAB }\n',
    );
    expect(p.connections[0]?.driver).toBe('modbus-tcp');
  });

  it('points at the offending option with file and line', async () => {
    await expect(
      load('driver: modbus-tcp\noptions:\n  host: 10.0.0.1\n  port: 99999\n  byteOrdr: ABCD\n'),
    ).rejects.toThrow(
      /connections\/c\.yaml:4 \/options\/port: must be <= 65535[\s\S]*unexpected|additional/i,
    );
  });

  it('requires mandatory options and rejects bad enums', async () => {
    await expect(load('driver: modbus-tcp\noptions: { port: 502 }\n')).rejects.toThrow(/host/);
    await expect(load("driver: opcua\noptions: { endpoint: 'http://x' }\n")).rejects.toThrow(
      /endpoint/,
    );
    await expect(
      load("driver: opcua\noptions: { endpoint: 'opc.tcp://x:4840', securityMode: Maybe }\n"),
    ).rejects.toThrow(/securityMode/);
  });

  it('does not allow a password in the file', async () => {
    await expect(
      load(
        "driver: opcua\noptions: { endpoint: 'opc.tcp://x:4840', auth: { type: username, username: u, password: p } }\n",
      ),
    ).rejects.toThrow(/\/options\/auth/);
  });
});
