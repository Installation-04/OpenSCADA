import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from '../../../plugins/driver-opcua/test/server.js';

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/bin.js');
let dir: string;
let opc: TestServer;

beforeAll(async () => {
  opc = await startServer();
  dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-cli-'));
  mkdirSync(path.join(dir, 'connections'));
  writeFileSync(path.join(dir, 'openscada.yaml'), 'schema: openscada/project/v1\nname: Browse\n');
  writeFileSync(
    path.join(dir, 'connections', 'ua.yaml'),
    `schema: openscada/connection/v1\nname: ua\ndriver: opcua\noptions: { endpoint: '${opc.url}' }\n`,
  );
  writeFileSync(
    path.join(dir, 'connections', 'sim.yaml'),
    'schema: openscada/connection/v1\nname: sim\ndriver: simulator\n',
  );
}, 60_000);
afterAll(async () => {
  await opc?.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!existsSync(bin))('openscada browse (needs `pnpm build`)', () => {
  const run = async (...args: string[]) =>
    (await promisify(execFile)(process.execPath, [bin, ...args], { encoding: 'utf8' })).stdout;

  it('lists the address space and the node ids usable as tag addresses', async () => {
    const root = await run('browse', dir, 'ua');
    const plant = root.split('\n').find((l) => l.includes('Plant'));
    expect(plant).toBeDefined();
    const nodeId = plant?.split('\t')[1] as string;
    const kids = await run('browse', dir, 'ua', nodeId);
    expect(kids).toContain('ns=1;s=Level');
    expect(kids).toMatch(/Run\tns=1;s=Run/);
  }, 60_000);

  it('refuses unknown connections and drivers without browsing', async () => {
    await expect(run('browse', dir, 'nope')).rejects.toThrow(/Unknown connection/);
    await expect(run('browse', dir, 'sim')).rejects.toThrow(/does not support browsing/);
  });
});
