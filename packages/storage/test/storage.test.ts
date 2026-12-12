import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Storage } from '@openscada/core';
import type { AlarmEvent, AlarmSnapshot } from '@openscada/protocol';
import {
  MIGRATIONS,
  SqliteDatabase,
  migrate,
  openMysqlStorage,
  openPostgresStorage,
  MysqlDatabase,
  openSqliteStorage,
  PostgresDatabase,
} from '../src/index.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-storage-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ev = (id: number, over: Partial<AlarmEvent> = {}): AlarmEvent => ({
  id,
  time: 1_000 + id,
  alarm: 'A',
  event: 'activate',
  priority: 'high',
  state: 'active_unack',
  ...over,
});

describe('SQLite adapter and migrations', () => {
  it('uses WAL on a file database', async () => {
    const db = await SqliteDatabase.open({ file: path.join(dir, 'a.db') });
    expect((await db.get<{ journal_mode: string }>('PRAGMA journal_mode'))?.journal_mode).toBe(
      'wal',
    );
    await db.close();
  });

  it('applies migrations once and is idempotent', async () => {
    const db = await SqliteDatabase.open({ file: ':memory:' });
    expect(await migrate(db, MIGRATIONS)).toEqual(MIGRATIONS.map((m) => m.id));
    expect(await migrate(db, MIGRATIONS)).toEqual([]);
    await db.close();
  });

  it('refuses a database created by a newer version', async () => {
    const db = await SqliteDatabase.open({ file: ':memory:' });
    await migrate(db, [...MIGRATIONS, { id: 99, name: 'future', up: async () => {} }]);
    await expect(migrate(db, MIGRATIONS)).rejects.toThrow(/newer OpenSCADA/);
    await db.close();
  });

  it('rolls a failed migration back completely', async () => {
    const db = await SqliteDatabase.open({ file: ':memory:' });
    const bad = {
      id: 1,
      name: 'bad',
      async up(tx: Parameters<(typeof MIGRATIONS)[0]['up']>[0]) {
        await tx.run('CREATE TABLE t (x INTEGER)');
        throw new Error('boom');
      },
    };
    await expect(migrate(db, [bad])).rejects.toThrow('boom');
    expect(
      await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='t'"),
    ).toBeUndefined();
    await db.close();
  });

  it('serialises transactions with concurrent statements', async () => {
    const db = await SqliteDatabase.open({ file: ':memory:' });
    await db.run('CREATE TABLE t (x INTEGER)');
    const tx = db.transaction(async (t) => {
      await t.run('INSERT INTO t VALUES (1)');
      await new Promise((r) => setTimeout(r, 20));
      throw new Error('abort');
    });
    const other = db.run('INSERT INTO t VALUES (2)');
    await expect(tx).rejects.toThrow('abort');
    await other;
    expect((await db.all<{ x: number }>('SELECT x FROM t')).map((r) => r.x)).toEqual([2]);
    await db.close();
  });
});

/** The behaviour every SQL backend must have: run against SQLite always, PostgreSQL when available. */
function contract(label: string, open: () => Promise<Storage>) {
  describe(`${label}: alarm journal and alarm state`, () => {
    let s: Storage;
    beforeEach(async () => {
      s = await open();
    });
    afterEach(() => s.close());

    it('stores and filters events, newest first, with typed values', async () => {
      await s.journal.append(ev(1, { value: 12.5 }));
      await s.journal.append(
        ev(2, { alarm: 'B', value: true, group: 'G', user: 'op1', comment: 'c' }),
      );
      await s.journal.append(ev(3, { alarm: 'A', event: 'ack', value: 'text', target: 'sup' }));
      const all = await s.journal.query({});
      expect(all.map((e) => e.id)).toEqual([3, 2, 1]);
      expect(all[2]?.value).toBe(12.5);
      expect(all[1]).toMatchObject({ value: true, group: 'G', user: 'op1', comment: 'c' });
      expect(all[0]).toMatchObject({ value: 'text', target: 'sup' });
      expect((await s.journal.query({ alarm: 'A' })).map((e) => e.id)).toEqual([3, 1]);
      expect((await s.journal.query({ from: 1_002, to: 1_003 })).map((e) => e.id)).toEqual([2]);
      expect(await s.journal.query({ limit: 1 })).toHaveLength(1);
      expect(await s.journal.lastId?.()).toBe(3);
    });

    it('prunes by age', async () => {
      await s.journal.append(ev(1, { time: 100 }));
      await s.journal.append(ev(2, { time: Date.now() }));
      const r = await s.prune({ historyMs: 0, journalMs: 60_000, auditMs: 0 });
      expect(r).toEqual({ history: 0, journal: 1, audit: 0 });
      expect((await s.journal.query({})).map((e) => e.id)).toEqual([2]);
    });

    it('stores and queries the audit trail, newest first, and prunes it', async () => {
      const t = Date.now();
      await s.audit.append({
        time: t - 3000,
        user: 'alice',
        ip: '10.0.0.1',
        action: 'login',
        ok: true,
      });
      await s.audit.append({
        time: t - 2000,
        user: 'alice',
        action: 'write',
        target: 'Pump/Run',
        ok: false,
        detail: 'Tag is read-only',
      });
      await s.audit.append({ time: t - 1000, user: 'bob', action: 'login_failed', ok: false });
      const all = await s.audit.query({});
      expect(all.map((e) => e.user)).toEqual(['bob', 'alice', 'alice']);
      expect(all[1]).toMatchObject({ target: 'Pump/Run', ok: false, detail: 'Tag is read-only' });
      expect(all[2]).toMatchObject({ ip: '10.0.0.1', ok: true });
      expect(await s.audit.query({ user: 'alice', action: 'write' })).toHaveLength(1);
      expect(await s.audit.query({ limit: 1 })).toHaveLength(1);
      expect(await s.audit.query({ from: t - 2500, to: t - 1500 })).toHaveLength(1);
      // user-supplied text is stored as data, never interpreted as SQL
      await s.audit.append({
        time: t,
        user: "x'); DROP TABLE audit;--",
        action: 'login_failed',
        ok: false,
      });
      expect(await s.audit.query({})).toHaveLength(4);
      expect(await s.audit.prune(t - 1500)).toBe(2);
      expect(await s.audit.query({})).toHaveLength(2);
    });

    it('saves, updates and loads alarm state', async () => {
      const snap: AlarmSnapshot = {
        name: 'A',
        priority: 'high',
        state: 'active_unack',
        firstOut: true,
        seq: 3,
        count: 2,
        ackRequired: true,
        activatedAt: 5,
      };
      await s.alarmState.save(snap);
      await s.alarmState.save({ ...snap, state: 'active_ack', ackedBy: 'op' });
      await s.alarmState.save({ ...snap, name: 'B' });
      const loaded = await s.alarmState.load();
      expect(loaded).toHaveLength(2);
      expect(loaded.find((a) => a.name === 'A')).toMatchObject({
        state: 'active_ack',
        ackedBy: 'op',
      });
    });
  });

  describe(`${label}: historian`, () => {
    let s: Storage;
    beforeEach(async () => {
      s = await open();
    });
    afterEach(() => s.close());

    const sample = (
      time: number,
      value: number | boolean | string | null,
      quality = 'good' as const,
    ) => ({
      tag: 'T',
      time,
      value,
      quality,
    });

    it('returns raw samples plus the level in force before the window', async () => {
      await s.historian.append([sample(100, 1), sample(200, 2), sample(300, 3)]);
      const r = await s.historian.query({ tag: 'T', from: 250, to: 400 });
      expect(r.bucketMs).toBe(0);
      expect(r.points.map((p) => [p.t, p.v])).toEqual([
        [200, 2],
        [300, 3],
      ]);
    });

    it('stores booleans as 0/1 and bad quality as null', async () => {
      await s.historian.append([
        sample(1, true),
        sample(2, false),
        sample(3, 5, 'bad' as never),
        sample(4, 7, 'stale' as never),
      ]);
      const r = await s.historian.query({ tag: 'T', from: 0, to: 10 });
      expect(r.points.map((p) => [p.v, p.q])).toEqual([
        [1, 'good'],
        [0, 'good'],
        [null, 'bad'],
        [null, 'stale'],
      ]);
    });

    it('averages into buckets with min/max when there are too many points', async () => {
      const rows = Array.from({ length: 1000 }, (_, i) => sample(i, i % 100));
      await s.historian.append(rows);
      const r = await s.historian.query({ tag: 'T', from: 0, to: 1000, maxPoints: 10 });
      expect(r.bucketMs).toBe(100);
      expect(r.points).toHaveLength(10);
      expect(r.points[0]).toMatchObject({ t: 0, min: 0, max: 99 });
      expect(r.points[0]?.v).toBeCloseTo(49.5);
    });

    it('isolates tags and prunes by age', async () => {
      await s.historian.append([sample(10, 1), { ...sample(10, 9), tag: 'U' }]);
      expect((await s.historian.query({ tag: 'U', from: 0, to: 100 })).points).toHaveLength(1);
      expect(await s.historian.prune(50)).toBe(2);
      expect((await s.historian.query({ tag: 'T', from: 0, to: 100 })).points).toHaveLength(0);
    });

    it('reports status', async () => {
      await s.historian.append([sample(10, 1)]);
      expect(await s.status()).toMatchObject({ historyRows: 1, journalRows: 0 });
    });
  });
}

contract('sqlite', () => openSqliteStorage(':memory:'));

const PG_URL = process.env['OPENSCADA_TEST_PG_URL'];
describe.skipIf(!PG_URL)('postgres', () => {
  const schemas: string[] = [];
  afterAll(async () => {
    const db = await PostgresDatabase.open({ url: PG_URL! });
    for (const sc of schemas) await db.run(`DROP SCHEMA IF EXISTS "${sc}" CASCADE`);
    await db.close();
  });
  contract('postgres', async () => {
    const schema = `t_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    schemas.push(schema);
    const st = await openPostgresStorage({ url: PG_URL!, schema });
    return st;
  });
});

// MariaDB (OPENSCADA_TEST_MYSQL_URL = mysql://root:pw@host:port, an administrator that may CREATE DATABASE)
const MY_URL = process.env['OPENSCADA_TEST_MYSQL_URL'];
const myDatabases: string[] = [];
async function freshMysqlUrl(): Promise<string> {
  const name = `t_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = await MysqlDatabase.open({ url: MY_URL! });
  await admin.run(`CREATE DATABASE ${name} CHARACTER SET utf8mb4`);
  await admin.close();
  myDatabases.push(name);
  return `${MY_URL!.replace(/\/$/, '')}/${name}`;
}
describe.skipIf(!MY_URL)('mysql (MariaDB)', () => {
  afterAll(async () => {
    const admin = await MysqlDatabase.open({ url: MY_URL! });
    for (const n of myDatabases) await admin.run(`DROP DATABASE IF EXISTS ${n}`);
    await admin.close();
  });
  contract('mysql', async () => openMysqlStorage({ url: await freshMysqlUrl() }));

  it('serialises concurrent migrations from several servers', async () => {
    const url = await freshMysqlUrl();
    const opened = await Promise.all([1, 2, 3, 4].map(() => openMysqlStorage({ url })));
    const rows = await opened[0]!.db.all<{ id: number }>(
      'SELECT id FROM schema_migrations ORDER BY id',
    );
    expect(rows.map((r) => Number(r.id))).toEqual(MIGRATIONS.map((m) => m.id));
    await Promise.all(opened.map((o) => o.close()));
  });

  it('keeps names and text exactly, including quotes, backslashes and emoji', async () => {
    const st = await openMysqlStorage({ url: await freshMysqlUrl() });
    const names = ["O'Brien", 'back\\slash', 'Tank/é ☃ 😀', 'a', 'A'];
    for (const [i, n] of names.entries())
      await st.journal.append(ev(i + 1, { alarm: n, comment: `c ${n}` }));
    const got = await st.journal.query({});
    expect(got.map((e) => e.alarm).sort()).toEqual([...names].sort());
    expect((await st.journal.query({ alarm: 'a' })).length).toBe(1); // case-sensitive, like SQLite/PostgreSQL
    expect(got.find((e) => e.alarm === "O'Brien")?.comment).toBe("c O'Brien");
    await st.close();
  });

  it('recovers from a killed connection', async () => {
    const url = await freshMysqlUrl();
    const st = await openMysqlStorage({ url, poolSize: 1 });
    await st.journal.append(ev(1));
    const admin = await MysqlDatabase.open({ url: MY_URL! });
    const procs = await admin.all<{ ID: number; DB: string }>(
      'SELECT ID, DB FROM information_schema.processlist',
    );
    for (const p of procs)
      if (myDatabases.includes(p.DB)) await admin.run(`KILL ${p.ID}`).catch(() => 0);
    await admin.close();
    await new Promise((r) => setTimeout(r, 200));
    let ok = false;
    for (let i = 0; i < 5 && !ok; i++) {
      try {
        await st.journal.append(ev(2));
        ok = true;
      } catch {
        /* the pool drops the dead connection; the next call reconnects */
      }
    }
    expect(ok).toBe(true);
    expect((await st.journal.query({})).length).toBe(2);
    await st.close();
  });

  it('reports a clear error when the server is unreachable, without the password', async () => {
    await expect(
      MysqlDatabase.open({
        host: '127.0.0.1',
        port: 1,
        database: 'x',
        password: 'sekret-pw',
        connectTimeoutMs: 500,
      }),
    ).rejects.toThrow(/Cannot connect to MariaDB\/MySQL at 127\.0\.0\.1:1/);
    await expect(
      MysqlDatabase.open({
        host: '127.0.0.1',
        port: 1,
        database: 'x',
        password: 'sekret-pw',
        connectTimeoutMs: 500,
      }),
    ).rejects.not.toThrow(/sekret-pw/);
  });
});

describe('abrupt stop', () => {
  const distEntry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/index.js');

  it.skipIf(!existsSync(distEntry))(
    'keeps committed data after the process is killed (SIGKILL) without closing',
    async () => {
      const file = path.join(dir, 'crash.db');
      const script = path.join(dir, 'crash.mjs');
      writeFileSync(
        script,
        `import { openSqliteStorage } from ${JSON.stringify(pathToFileURL(distEntry).href)};
         const s = await openSqliteStorage(${JSON.stringify(file)});
         await s.journal.append({ id: 1, time: 1, alarm: 'A', event: 'activate', priority: 'high', state: 'active_unack' });
         await s.alarmState.save({ name: 'A', priority: 'high', state: 'active_unack', firstOut: true, seq: 1, count: 1, ackRequired: true });
         await s.historian.append([{ tag: 'T', time: 5, value: 42, quality: 'good' }]);
         process.kill(process.pid, 'SIGKILL');`,
      );
      try {
        execFileSync(process.execPath, [script], { stdio: 'pipe' });
      } catch {
        /* killed on purpose */
      }
      const s = await openSqliteStorage(file);
      expect(
        (await s.db.get<{ integrity_check: string }>('PRAGMA integrity_check'))?.integrity_check,
      ).toBe('ok');
      expect(await s.journal.query({})).toHaveLength(1);
      expect((await s.alarmState.load())[0]).toMatchObject({ name: 'A', state: 'active_unack' });
      expect((await s.historian.query({ tag: 'T', from: 0, to: 10 })).points[0]?.v).toBe(42);
      await s.close();
    },
  );

  it('backs up to a consistent copy', async () => {
    const s = await openSqliteStorage(path.join(dir, 'live.db'));
    await s.journal.append(ev(1));
    await s.backup(path.join(dir, 'backup.db'));
    await s.close();
    const b = await openSqliteStorage(path.join(dir, 'backup.db'));
    expect(await b.journal.query({})).toHaveLength(1);
    await b.close();
  });
});

const TS_URL = process.env['OPENSCADA_TEST_TIMESCALE_URL'];
describe.skipIf(!TS_URL)('timescaledb', () => {
  const schemas: string[] = [];
  afterAll(async () => {
    const db = await PostgresDatabase.open({ url: TS_URL! });
    for (const sc of schemas) await db.run(`DROP SCHEMA IF EXISTS "${sc}" CASCADE`);
    await db.close();
  });
  const open = async () => {
    const schema = `ts_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    schemas.push(schema);
    return openPostgresStorage({ url: TS_URL!, schema }, { timescale: true });
  };

  it('turns history into a hypertable and keeps the historian contract', async () => {
    const s = await open();
    expect(s.driver).toBe('postgres+timescale');
    const h = await s.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM timescaledb_information.hypertables WHERE hypertable_name = 'history'",
    );
    expect(Number(h?.n)).toBe(1);
    const base = Date.now() - 3_000_000_000; // spans several 7-day chunks
    await s.historian.append(
      Array.from({ length: 50 }, (_, i) => ({
        tag: 'T',
        time: base + i * 70_000_000,
        value: i,
        quality: 'good' as const,
      })),
    );
    expect(await s.historian.count()).toBe(50);
    const r = await s.historian.query({
      tag: 'T',
      from: base,
      to: base + 4_000_000_000,
      maxPoints: 10,
    });
    expect(r.points.length).toBeLessThanOrEqual(11);
    expect(await s.historian.prune(base + 35 * 70_000_000)).toBe(35);
    await s.close();
  });

  it('is idempotent: reopening an existing hypertable works', async () => {
    const schema = `ts_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    schemas.push(schema);
    const a = await openPostgresStorage({ url: TS_URL!, schema }, { timescale: true });
    await a.close();
    const b = await openPostgresStorage({ url: TS_URL!, schema }, { timescale: true });
    await b.close();
  });
});

describe.skipIf(!PG_URL)('postgres specifics', () => {
  it('serialises concurrent migrations from several servers', async () => {
    const schema = `m_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const opened = await Promise.all(
      [1, 2, 3, 4].map(() => openPostgresStorage({ url: PG_URL!, schema })),
    );
    const db = opened[0]!.db;
    const rows = await db.all<{ id: number }>('SELECT id FROM schema_migrations ORDER BY id');
    expect(rows.map((r) => Number(r.id))).toEqual(MIGRATIONS.map((m) => m.id));
    await Promise.all(opened.map((o) => o.close()));
    const c = await PostgresDatabase.open({ url: PG_URL! });
    await c.run(`DROP SCHEMA "${schema}" CASCADE`);
    await c.close();
  });

  it('reports a clear error when the server is unreachable', async () => {
    await expect(
      PostgresDatabase.open({ host: '127.0.0.1', port: 1, database: 'x', connectTimeoutMs: 500 }),
    ).rejects.toThrow(/Cannot connect to PostgreSQL at 127\.0\.0\.1:1/);
  });

  it('does not leak the password in errors', async () => {
    await expect(
      PostgresDatabase.open({
        host: '127.0.0.1',
        port: 1,
        database: 'x',
        password: 'sekret-pw',
        connectTimeoutMs: 500,
      }),
    ).rejects.not.toThrow(/sekret-pw/);
  });
});
