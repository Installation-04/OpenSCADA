import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/bin.js');
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-cli-user-'));
  writeFileSync(
    path.join(dir, 'openscada.yaml'),
    'schema: openscada/project/v1\nname: Users\nauth: { mode: local }\n',
  );
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[], stdin?: string) {
  return new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const p = spawn(process.execPath, [bin, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code: code ?? -1, out, err }));
    p.stdin.end(stdin ?? '');
  });
}

describe.skipIf(!existsSync(bin))('openscada user (needs `pnpm build`)', () => {
  const PW = 'a long enough pass';

  it('creates users with a password read from stdin, never from arguments', async () => {
    const r = await run(
      ['user', 'add', dir, 'root', '--role', 'admin', '--password-stdin'],
      PW + '\n',
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain('created with role admin');
    const file = readFileSync(path.join(dir, 'data', 'users.json'), 'utf8');
    expect(file).toContain('scrypt$');
    expect(file).not.toContain(PW);
    expect(r.out + r.err).not.toContain(PW);
  });

  it('refuses weak passwords, unknown roles, duplicates and a missing terminal', async () => {
    expect((await run(['user', 'add', dir, 'bob', '--password-stdin'], 'short\n')).code).toBe(1);
    expect(
      (await run(['user', 'add', dir, 'bob', '--role', 'god', '--password-stdin'], PW)).code,
    ).toBe(1);
    expect((await run(['user', 'add', dir, 'root', '--password-stdin'], PW)).err).toMatch(
      /already exists/,
    );
    // no TTY and no --password-stdin: must not hang or read the password silently
    const r = await run(['user', 'add', dir, 'bob']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--password-stdin/);
  });

  it('lists, changes role, disables, resets the password and removes', async () => {
    expect(
      (await run(['user', 'add', dir, 'olga', '--role', 'operator', '--password-stdin'], PW)).code,
    ).toBe(0);
    const list = await run(['user', 'list', dir]);
    expect(list.out).toMatch(/root\s+admin/);
    expect(list.out).toMatch(/olga\s+operator/);
    expect(list.out).not.toMatch(/scrypt/);
    expect((await run(['user', 'role', dir, 'olga', '--role', 'engineer'])).out).toContain(
      'engineer',
    );
    expect((await run(['user', 'disable', dir, 'olga'])).code).toBe(0);
    expect((await run(['user', 'list', dir])).out).toMatch(/olga\s+engineer\s+disabled/);
    expect((await run(['user', 'enable', dir, 'olga'])).code).toBe(0);
    expect(
      (await run(['user', 'passwd', dir, 'olga', '--password-stdin'], 'another long pass')).code,
    ).toBe(0);
    expect((await run(['user', 'remove', dir, 'olga'])).code).toBe(0);
    expect((await run(['user', 'remove', dir, 'olga'])).err).toMatch(/Unknown user/);
  }, 60_000);

  it('protects the last administrator', async () => {
    expect((await run(['user', 'remove', dir, 'root'])).err).toMatch(/last enabled administrator/);
    expect((await run(['user', 'disable', dir, 'root'])).code).toBe(1);
    expect((await run(['user', 'role', dir, 'root', '--role', 'viewer'])).code).toBe(1);
  });

  it('validate reports the auth setup and rejects local auth over plain HTTP off-loopback', async () => {
    const ok = await run(['validate', dir]);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('auth: local');
    const bad = mkdtempSync(path.join(os.tmpdir(), 'openscada-cli-bad-'));
    writeFileSync(
      path.join(bad, 'openscada.yaml'),
      'schema: openscada/project/v1\nname: Bad\nserver: { host: 0.0.0.0 }\nauth: { mode: local }\n',
    );
    const r = await run(['validate', bad]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/needs server.tls/);
    rmSync(bad, { recursive: true, force: true });
  });
});
