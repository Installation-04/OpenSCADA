import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '@openscada/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/bin.js');
let dir: string;
let dataDir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-cli-docker-'));
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'openscada-cli-docker-data-'));
  writeFileSync(
    path.join(dir, 'openscada.yaml'),
    'schema: openscada/project/v1\nname: Docker\nauth: { mode: local }\nstorage: { driver: sqlite }\n',
  );
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(dataDir, { recursive: true, force: true });
});

function run(args: string[], env: Record<string, string> = {}, stdin = '') {
  return new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const p = spawn(process.execPath, [bin, ...args], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code: code ?? -1, out, err }));
    p.stdin.end(stdin);
  });
}

describe.skipIf(!existsSync(bin))('container support (needs `pnpm build`)', () => {
  it('healthcheck succeeds against a running server and fails when nothing listens', async () => {
    const s = await createServer({ projectDir: dir, port: 0, webRoot: '/nonexistent' });
    const { port } = await s.listen();
    try {
      const ok = await run(['healthcheck', '--port', String(port)]);
      expect(ok.code).toBe(0);
    } finally {
      await s.close();
    }
    const down = await run(['healthcheck', '--port', String(port)]);
    expect(down.code).toBe(1);
    expect(down.err).toMatch(/No healthy OpenSCADA server/);
  });

  it('healthcheck reads OPENSCADA_PORT', async () => {
    const s = await createServer({ projectDir: dir, port: 0, webRoot: '/nonexistent' });
    const { port } = await s.listen();
    try {
      const r = await run(['healthcheck'], { OPENSCADA_PORT: String(port) });
      expect(r.code).toBe(0);
    } finally {
      await s.close();
    }
  });

  it('user commands keep the users file in OPENSCADA_DATA_DIR', async () => {
    const r = await run(
      ['user', 'add', dir, 'root', '--role', 'admin', '--password-stdin'],
      { OPENSCADA_DATA_DIR: dataDir },
      'a long enough pass\n',
    );
    expect(r.code).toBe(0);
    expect(readdirSync(dataDir)).toContain('users.json');
    expect(existsSync(path.join(dir, 'data', 'users.json'))).toBe(false);
    expect(readFileSync(path.join(dataDir, 'users.json'), 'utf8')).toContain('root');
  });

  it('start rejects an invalid OPENSCADA_PORT', async () => {
    const r = await run(['start', dir], { OPENSCADA_PORT: 'eighty' });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Invalid port/);
  });
});
