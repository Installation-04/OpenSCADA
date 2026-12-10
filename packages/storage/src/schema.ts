import type { Migration } from './sql.js';

/** Released migrations are immutable: add a new one, never edit an old one. */
export const MIGRATIONS: readonly Migration[] = [
  {
    id: 1,
    name: 'initial schema: alarm journal, alarm state, history',
    async up(db) {
      await db.run(`CREATE TABLE alarm_journal (
        id INTEGER PRIMARY KEY,
        time BIGINT NOT NULL,
        alarm TEXT NOT NULL,
        event TEXT NOT NULL,
        priority TEXT NOT NULL,
        grp TEXT,
        state TEXT NOT NULL,
        value TEXT,
        user_name TEXT,
        comment TEXT,
        target TEXT,
        description TEXT
      )`);
      await db.run('CREATE INDEX idx_alarm_journal_time ON alarm_journal (time)');
      await db.run('CREATE INDEX idx_alarm_journal_alarm ON alarm_journal (alarm, time)');
      await db.run(`CREATE TABLE alarm_state (
        name TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated BIGINT NOT NULL
      )`);
      // value is NULL when the sample was bad/stale; quality: 0 good, 1 uncertain, 2 bad, 3 stale
      await db.run(`CREATE TABLE history (
        tag TEXT NOT NULL,
        time BIGINT NOT NULL,
        value DOUBLE PRECISION,
        quality SMALLINT NOT NULL
      )`);
      await db.run('CREATE INDEX idx_history_tag_time ON history (tag, time)');
      await db.run('CREATE INDEX idx_history_time ON history (time)');
    },
  },
  {
    id: 2,
    name: 'audit trail',
    async up(db) {
      await db.run(`CREATE TABLE audit (
        id INTEGER PRIMARY KEY,
        time BIGINT NOT NULL,
        user_name TEXT NOT NULL,
        ip TEXT,
        action TEXT NOT NULL,
        target TEXT,
        ok SMALLINT NOT NULL,
        detail TEXT
      )`);
      await db.run('CREATE INDEX idx_audit_time ON audit (time)');
      await db.run('CREATE INDEX idx_audit_user ON audit (user_name, time)');
    },
  },
];
