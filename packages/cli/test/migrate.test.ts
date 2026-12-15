import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MssqlDatabase, MysqlDatabase, openSqliteStorage } from '@openscada/storage';

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/bin.js');
const PG_URL = process.env['OPENSCADA_TEST_PG_URL'];
const MY_URL = process.env['OPENSCADA_TEST_MYSQL_URL'];
const MS_URL = process.env['OPENSCADA_TEST_MSSQL_URL'];
let root: string;

function write(dir: string, storage: string) {
  writeFileSync(
    path.join(dir, 'openscada.yaml'),
    `schema: openscada/project/v1\nname: M\nstorage:\n${storage}\n`,
  );
}

function run(args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const p = spawn(process.execPath, [bin, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code: code ?? -1, out, err }));
  });
}

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'openscada-migrate-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function seed(dir: string) {
  const s = await openSqliteStorage(path.join(dir, 'data', 'openscada.db'));
  await s.historian.append(
    Array.from({ length: 300 }, (_, i) => ({
      tag: 'T',
      time: 1000 + i,
      value: i,
      quality: 'good' as const,
    })),
  );
  await s.journal.append({
    id: 1,
    time: 5,
    alarm: 'A',
    event: 'activate',
    priority: 'high',
    state: 'active_unack',
  });
  await s.audit.append({ time: 6, user: 'u', action: 'login', ok: true });
  await s.close();
}

describe.skipIf(!existsSync(bin))('openscada migrate-data (needs `pnpm build`)', () => {
  it('copies between two SQLite projects, verifies and is repeatable', async () => {
    const a = path.join(root, 'a');
    const b = path.join(root, 'b');
    for (const d of [a, b])
      await import('node:fs').then((fs) => fs.mkdirSync(d, { recursive: true }));
    write(a, '  driver: sqlite\n  path: data/openscada.db');
    write(b, '  driver: sqlite\n  path: data/new.db');
    await seed(a);
    const dry = await run(['migrate-data', a, b, '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain('Counting');
    const r = await run(['migrate-data', a, b, '--batch', '50']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/history\s+source\s+300/);
    expect(r.out).toContain('OK');
    const again = await run(['migrate-data', a, b]);
    expect(again.code).toBe(0);
    const info = await run(['db', 'info', b]);
    expect(info.out).toContain('history samples: 300');
  });

  it('refuses the same database and missing storage sections', async () => {
    const a = path.join(root, 'a');
    expect((await run(['migrate-data', a, a])).code).toBe(1);
    const n = path.join(root, 'nostorage');
    await import('node:fs').then((fs) => fs.mkdirSync(n, { recursive: true }));
    writeFileSync(path.join(n, 'openscada.yaml'), 'schema: openscada/project/v1\nname: N\n');
    expect((await run(['migrate-data', a, n])).code).toBe(1);
  });

  it.skipIf(!PG_URL)(
    'SQLite → PostgreSQL with the password taken from the environment',
    async () => {
      const u = new URL(PG_URL!);
      const a = path.join(root, 'a');
      const p = path.join(root, 'pg');
      await import('node:fs').then((fs) => fs.mkdirSync(p, { recursive: true }));
      const schema = `cli_${Date.now()}`;
      write(
        p,
        `  driver: postgres\n  postgres:\n    host: ${u.hostname}\n    port: ${u.port}\n    database: ${u.pathname.slice(1)}\n    user: ${u.username}\n    passwordEnv: TEST_PG_PASSWORD\n    schema: ${schema}`,
      );
      const env = { TEST_PG_PASSWORD: decodeURIComponent(u.password) };
      const missing = await run(['migrate-data', a, p]);
      expect(missing.code).not.toBe(0);
      expect(missing.err).toContain('TEST_PG_PASSWORD');
      const r = await run(['migrate-data', a, p], env);
      expect(r.out + r.err).toContain('OK');
      expect(r.code).toBe(0);
      const info = await run(['db', 'info', p], env);
      expect(info.out).toContain('history samples: 300');
      // and back to a fresh SQLite
      const c = path.join(root, 'c');
      await import('node:fs').then((fs) => fs.mkdirSync(c, { recursive: true }));
      write(c, '  driver: sqlite\n  path: data/back.db');
      const back = await run(['migrate-data', p, c], env);
      expect(back.code).toBe(0);
      expect((await run(['db', 'info', c])).out).toContain('history samples: 300');
    },
  );

  it.skipIf(!MY_URL)(
    'SQLite → MariaDB (password from the environment) and back',
    async () => {
      const u = new URL(MY_URL!);
      const a = path.join(root, 'a');
      const m = path.join(root, 'my');
      await import('node:fs').then((fs) => fs.mkdirSync(m, { recursive: true }));
      const dbName = `cli_${Date.now()}`;
      const admin = await MysqlDatabase.open({ url: MY_URL! });
      await admin.run(`CREATE DATABASE ${dbName} CHARACTER SET utf8mb4`);
      try {
        write(
          m,
          `  driver: mysql\n  mysql:\n    host: ${u.hostname}\n    port: ${u.port}\n    database: ${dbName}\n    user: ${u.username}\n    passwordEnv: TEST_MY_PASSWORD`,
        );
        const env = { TEST_MY_PASSWORD: decodeURIComponent(u.password) };
        const missing = await run(['migrate-data', a, m]);
        expect(missing.code).not.toBe(0);
        expect(missing.err).toContain('TEST_MY_PASSWORD');
        const r = await run(['migrate-data', a, m], env);
        expect(r.out + r.err).toContain('OK');
        expect(r.code).toBe(0);
        const info = await run(['db', 'info', m], env);
        expect(info.out).toContain('history samples: 300');
        const c = path.join(root, 'c2');
        await import('node:fs').then((fs) => fs.mkdirSync(c, { recursive: true }));
        write(c, '  driver: sqlite\n  path: data/back2.db');
        const back = await run(['migrate-data', m, c], env);
        expect(back.code).toBe(0);
        expect((await run(['db', 'info', c])).out).toContain('history samples: 300');
      } finally {
        await admin.run(`DROP DATABASE IF EXISTS ${dbName}`);
        await admin.close();
      }
    },
    60000,
  );
  it.skipIf(!MS_URL)(
    'SQLite → SQL Server (password from the environment) and back',
    async () => {
      const u = new URL(MS_URL!);
      const a = path.join(root, 'a');
      const m = path.join(root, 'ms');
      await import('node:fs').then((fs) => fs.mkdirSync(m, { recursive: true }));
      const dbName = `cli_${Date.now()}`;
      const admin = await MssqlDatabase.open({ url: MS_URL! });
      await admin.run(`CREATE DATABASE ${dbName}`);
      try {
        write(
          m,
          `  driver: mssql\n  mssql:\n    host: ${u.hostname}\n    port: ${u.port}\n    database: ${dbName}\n    user: ${u.username}\n    passwordEnv: TEST_MS_PASSWORD`,
        );
        const env = { TEST_MS_PASSWORD: decodeURIComponent(u.password) };
        const missing = await run(['migrate-data', a, m]);
        expect(missing.code).not.toBe(0);
        expect(missing.err).toContain('TEST_MS_PASSWORD');
        const r = await run(['migrate-data', a, m], env);
        expect(r.out + r.err).toContain('OK');
        expect(r.code).toBe(0);
        const info = await run(['db', 'info', m], env);
        expect(info.out).toContain('history samples: 300');
        const c = path.join(root, 'c3');
        await import('node:fs').then((fs) => fs.mkdirSync(c, { recursive: true }));
        write(c, '  driver: sqlite\n  path: data/back3.db');
        const back = await run(['migrate-data', m, c], env);
        expect(back.code).toBe(0);
        expect((await run(['db', 'info', c])).out).toContain('history samples: 300');
      } finally {
        await admin
          .run(`ALTER DATABASE ${dbName} SET SINGLE_USER WITH ROLLBACK IMMEDIATE`)
          .catch(() => 0);
        await admin.run(`DROP DATABASE IF EXISTS ${dbName}`);
        await admin.close();
      }
    },
    90000,
  );
});
