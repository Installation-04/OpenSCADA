import type { Logger, Quality, TagValue } from '@openscada/plugin-api';
import type { AlarmSnapshot, HistoryPoint, StorageStatus } from '@openscada/protocol';
import type { AlarmJournal } from './alarms.js';
import type { AuditStore } from './auth/audit.js';
import type { StorageConfig } from './types.js';

export interface HistorySample {
  tag: string;
  /** ms since epoch */
  time: number;
  value: TagValue;
  quality: Quality;
}

export interface HistoryQuery {
  tag: string;
  /** ms, inclusive */
  from: number;
  /** ms, exclusive */
  to: number;
  /** When more samples than this fall in the range, they are averaged into buckets. */
  maxPoints?: number;
}

export interface HistoryResult {
  bucketMs: number;
  points: HistoryPoint[];
}

export interface HistorianStore {
  append(samples: HistorySample[]): Promise<void>;
  query(q: HistoryQuery): Promise<HistoryResult>;
  /** Deletes samples older than `before` (ms). Returns the number deleted. */
  prune(before: number): Promise<number>;
}

/** Persists the current state of every alarm so that a restart does not lose it. */
export interface AlarmStateStore {
  load(): Promise<AlarmSnapshot[]>;
  save(alarm: AlarmSnapshot): Promise<void>;
}

/**
 * Everything the runtime persists. Implemented by `@openscada/storage` (SQLite today; other SQL
 * databases implement the same contract later). The core never depends on a database library.
 */
export interface Storage {
  readonly driver: string;
  readonly location: string;
  readonly journal: AlarmJournal;
  readonly historian: HistorianStore;
  readonly alarmState: AlarmStateStore;
  readonly audit: AuditStore;
  status(): Promise<Pick<StorageStatus, 'sizeBytes' | 'historyRows' | 'journalRows'>>;
  prune(retention: {
    historyMs: number;
    journalMs: number;
    auditMs: number;
  }): Promise<{ history: number; journal: number; audit: number }>;
  close(): Promise<void>;
}

export type StorageFactory = (
  config: StorageConfig,
  ctx: { projectDir: string; logger: Logger },
) => Promise<Storage>;
