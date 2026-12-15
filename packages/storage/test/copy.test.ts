import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import {
  MIGRATIONS,
  PostgresDatabase,
  MssqlDatabase,
  MysqlDatabase,
  SqliteDatabase,
  copyData,
  migrate,
  type SqlDatabase,
} from '../src/index.js';

const PG_URL = process.env['OPENSCADA_TEST_PG_URL'];

async function sqlite(): Promise<SqlDatabase> {
  const db = await SqliteDatabase.open({ file: ':memory:' });
  await migrate(db, MIGRATIONS);
  return db;
}

async function fill(db: SqlDatabase, opts: { history: number; sameTime?: boolean }) {
  await db.transaction(async (tx) => {
    for (let i = 1; i <= 120; i++)
      await tx.run(
        `INSERT INTO alarm_journal (id, time, alarm, event, priority, state, value) VALUES (?, ?, 'A', 'activate', 'high', 'active_unack', ?)`,
        [i, 1000 + i, JSON.stringify(i)],
      );
    for (let i = 1; i <= 50; i++)
      await tx.run(
        `INSERT INTO audit (time, user_name, ip, action, target, ok, detail) VALUES (?, 'u', '1.1.1.1', 'write', 'T', 1, ?)`,
        [2000 + i, `d${i}`],
      );
    await tx.run(`INSERT INTO alarm_state (name, data, updated) VALUES ('A', '{"x":1}', 5)`);
    for (let i = 0; i < opts.history; i++)
      // with sameTime: 30 tags share every timestamp, so batches must not split a timestamp
      await tx.run('INSERT INTO history (tag, time, value, quality) VALUES (?, ?, ?, ?)', [
        `Tag${opts.sameTime ? i % 30 : 0}`,
        10_000 + (opts.sameTime ? Math.floor(i / 30) : i),
        i % 7 === 0 ? null : i * 0.5,
        i % 7 === 0 ? 2 : 0,
      ]);
  });
}

async function dump(db: SqlDatabase) {
  return {
    history: await db.all(
      'SELECT tag, time, value, quality FROM history ORDER BY time, tag, value',
    ),
    journal: await db.all('SELECT * FROM alarm_journal ORDER BY id'),
    audit: await db.all('SELECT * FROM audit ORDER BY id'),
    state: await db.all('SELECT * FROM alarm_state ORDER BY name'),
  };
}

function suite(label: string, makeDst: () => Promise<SqlDatabase>, makeSrc = sqlite) {
  describe(`copyData ${label}`, () => {
    it('copies everything and verifies, in batches that never split a timestamp', async () => {
      const src = await makeSrc();
      const dst = await makeDst();
      await fill(src, { history: 900, sameTime: true });
      const progress: number[] = [];
      const rep = await copyData(src, dst, {
        batchSize: 100,
        onProgress: (_t, n) => progress.push(n),
      });
      expect(rep.every((r) => r.verified)).toBe(true);
      expect(rep.find((r) => r.table === 'history')).toMatchObject({ source: 900, destAfter: 900 });
      expect(await dump(dst)).toEqual(await dump(src));
      expect(progress.length).toBeGreaterThan(5);
      await src.close();
      await dst.close();
    });

    it('a second run changes nothing, and an interrupted copy resumes', async () => {
      const src = await makeSrc();
      const dst = await makeDst();
      await fill(src, { history: 500 });
      // simulate an interrupted run: part of the journal and history is already there
      await dst.run(
        `INSERT INTO alarm_journal (id, time, alarm, event, priority, state) VALUES (1, 1001, 'A', 'activate', 'high', 'active_unack')`,
      );
      await dst.run(
        `INSERT INTO history (tag, time, value, quality) VALUES ('Tag0', 10000, 0, 0), ('Tag0', 10001, 0.5, 0)`,
      );
      const rep = await copyData(src, dst, { batchSize: 64 });
      expect(rep.every((r) => r.verified)).toBe(true);
      const again = await copyData(src, dst, { batchSize: 64 });
      expect(again.every((r) => r.verified)).toBe(true);
      // only the newest timestamp of the history (and the tiny state table) is re-copied
      expect(again.map((r) => r.copied)).toEqual([1, 0, 0, 1]);
      expect((await dump(dst)).history).toHaveLength(500);
      await src.close();
      await dst.close();
    });

    it('dry run writes nothing', async () => {
      const src = await makeSrc();
      const dst = await makeDst();
      await fill(src, { history: 10 });
      const rep = await copyData(src, dst, { dryRun: true });
      expect(rep.map((r) => [r.table, r.source, r.copied, r.destAfter])).toEqual([
        ['alarm_state', 1, 0, 0],
        ['alarm_journal', 120, 0, 0],
        ['audit', 50, 0, 0],
        ['history', 10, 0, 0],
      ]);
      await src.close();
      await dst.close();
    });

    it('new audit rows continue after the copied ids', async () => {
      const src = await makeSrc();
      const dst = await makeDst();
      await fill(src, { history: 1 });
      await copyData(src, dst);
      await dst.run(
        `INSERT INTO audit (time, user_name, action, ok) VALUES (9999, 'new', 'login', 1)`,
      );
      const last = await dst.get<{ id: number }>('SELECT MAX(id) AS id FROM audit');
      expect(Number(last?.id)).toBe(51);
      await src.close();
      await dst.close();
    });
  });
}

suite('sqlite → sqlite', sqlite);

describe.skipIf(!PG_URL)('postgres', () => {
  const schemas: string[] = [];
  afterAll(async () => {
    const db = await PostgresDatabase.open({ url: PG_URL! });
    for (const sc of schemas) await db.run(`DROP SCHEMA IF EXISTS "${sc}" CASCADE`);
    await db.close();
  });
  const pg = async (): Promise<SqlDatabase> => {
    const schema = `c_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    schemas.push(schema);
    const db = await PostgresDatabase.open({ url: PG_URL!, schema });
    await migrate(db, MIGRATIONS);
    return db;
  };
  suite('sqlite → postgres', pg);
  suite('postgres → sqlite', sqlite, pg);
});

const MY_URL = process.env['OPENSCADA_TEST_MYSQL_URL'];
describe.skipIf(!MY_URL)('mysql (MariaDB)', () => {
  const dbs: string[] = [];
  afterAll(async () => {
    const admin = await MysqlDatabase.open({ url: MY_URL! });
    for (const n of dbs) await admin.run(`DROP DATABASE IF EXISTS ${n}`);
    await admin.close();
  });
  const my = async (): Promise<SqlDatabase> => {
    const name = `c_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const admin = await MysqlDatabase.open({ url: MY_URL! });
    await admin.run(`CREATE DATABASE ${name} CHARACTER SET utf8mb4`);
    await admin.close();
    dbs.push(name);
    const db = await MysqlDatabase.open({ url: `${MY_URL!.replace(/\/$/, '')}/${name}` });
    await migrate(db, MIGRATIONS);
    return db;
  };
  suite('sqlite → mysql', my);
  suite('mysql → sqlite', sqlite, my);
});

const MS_URL = process.env['OPENSCADA_TEST_MSSQL_URL'];
describe.skipIf(!MS_URL)('mssql (SQL Server)', () => {
  const dbs: string[] = [];
  afterAll(async () => {
    const admin = await MssqlDatabase.open({ url: MS_URL! });
    for (const n of dbs) {
      await admin.run(`ALTER DATABASE ${n} SET SINGLE_USER WITH ROLLBACK IMMEDIATE`).catch(() => 0);
      await admin.run(`DROP DATABASE IF EXISTS ${n}`);
    }
    await admin.close();
  });
  const ms = async (): Promise<SqlDatabase> => {
    const name = `c_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const admin = await MssqlDatabase.open({ url: MS_URL! });
    await admin.run(`CREATE DATABASE ${name}`);
    await admin.close();
    dbs.push(name);
    const db = await MssqlDatabase.open({ url: `${MS_URL!.replace(/\/$/, '')}/${name}` });
    await migrate(db, MIGRATIONS);
    return db;
  };
  suite('sqlite → mssql', ms);
  suite('mssql → sqlite', sqlite, ms);
});
