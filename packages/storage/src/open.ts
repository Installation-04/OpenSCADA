import { resolveProjectPath } from '@openscada/core';
import type { Storage, StorageFactory } from '@openscada/core';
import { SqliteDatabase } from './sqlite.js';
import { MIGRATIONS } from './schema.js';
import { migrate } from './sql.js';
import { SqlAlarmJournal, SqlAlarmStateStore, SqlAudit, SqlHistorian } from './stores.js';

export interface OpenedSqlite extends Storage {
  readonly db: SqliteDatabase;
  backup(dest: string): Promise<void>;
}

/** Opens (and migrates) a SQLite storage at `file`. */
export async function openSqliteStorage(
  file: string,
  opts: { synchronous?: 'normal' | 'full' } = {},
): Promise<OpenedSqlite> {
  const db = await SqliteDatabase.open({ file, ...opts });
  try {
    await migrate(db, MIGRATIONS);
  } catch (err) {
    await db.close();
    throw err;
  }
  const journal = new SqlAlarmJournal(db);
  const historian = new SqlHistorian(db);
  const alarmState = new SqlAlarmStateStore(db);
  const audit = new SqlAudit(db);
  return {
    db,
    driver: 'sqlite',
    location: file,
    journal,
    historian,
    alarmState,
    audit,
    backup: (dest) => db.backup(dest),
    async status() {
      return {
        sizeBytes: db.sizeBytes(),
        historyRows: await historian.count(),
        journalRows: await journal.count(),
      };
    },
    async prune(retention) {
      const now = Date.now();
      return {
        history: retention.historyMs > 0 ? await historian.prune(now - retention.historyMs) : 0,
        journal: retention.journalMs > 0 ? await journal.prune(now - retention.journalMs) : 0,
        audit: retention.auditMs > 0 ? await audit.prune(now - retention.auditMs) : 0,
      };
    },
    close: () => db.close(),
  };
}

/** The factory the server and CLI give to `Runtime.create`. */
export const openStorage: StorageFactory = async (config, ctx) => {
  const file =
    config.path === ':memory:' ? ':memory:' : resolveProjectPath(ctx.projectDir, config.path);
  const s = await openSqliteStorage(file);
  ctx.logger.info('storage opened', { driver: 'sqlite', file });
  return s;
};
