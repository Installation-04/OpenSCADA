import type { Quality, SubQuality, TagType, TagValue } from '@openscada/plugin-api';

/** Version of the REST (`/api/v1`) and WebSocket (`/ws/v1`) protocol. */
export const PROTOCOL_VERSION = 1;

export interface TagSnapshot {
  name: string;
  value: TagValue;
  quality: Quality;
  subQuality?: SubQuality;
  /** ms since epoch */
  timestamp: number;
}

export interface TagInfo {
  name: string;
  type: TagType;
  unit?: string;
  description?: string;
  access: 'read' | 'readwrite';
  min?: number;
  max?: number;
  groups: string[];
  connection?: string;
  /** True for tags computed from an expression. */
  calculated?: boolean;
  /** True when the tag is recorded in the historian. */
  history?: boolean;
  /** Minimum role needed to write (absent = operator). */
  writeRole?: 'operator' | 'engineer' | 'admin';
  /** True when writes need a second confirmation. */
  confirm?: boolean;
}

/** One point of a history response. Aggregated points carry the bucket's min/max. */
export interface HistoryPoint {
  /** ms since epoch (bucket start when aggregated) */
  t: number;
  /** null when the data was bad/stale at that time */
  v: number | null;
  q: Quality;
  min?: number;
  max?: number;
}

export interface HistoryResponse {
  tag: string;
  from: number;
  to: number;
  /** Bucket width in ms when points are averages, 0 for raw samples. */
  bucketMs: number;
  points: HistoryPoint[];
}

export interface StorageStatus {
  /** `memory` when the project has no storage section. */
  driver: string;
  location?: string;
  sizeBytes?: number;
  historyRows?: number;
  journalRows?: number;
  /** Samples waiting to be written (history recorder queue). */
  queued: number;
  /** Samples dropped because the queue overflowed while the database was unavailable. */
  dropped: number;
  lastError?: string;
}

export interface ServerInfo {
  name: string;
  version: string;
  protocolVersion: number;
  projectName: string;
  /**
   * False when the server refuses every write regardless of who asks (authentication is off and
   * the server is not on a loopback address). With `auth.mode: local` it is true and the
   * permissions of the current user are in `/api/v1/auth/me`.
   */
  writesEnabled: boolean;
  auth: { mode: 'none' | 'local'; allowAnonymousRead: boolean };
}

export type Role = 'viewer' | 'operator' | 'engineer' | 'admin';

/** `GET /api/v1/auth/me` */
export interface AuthMe {
  authenticated: boolean;
  /** Present when authenticated (or in `none` mode, where the local user is an administrator). */
  user?: { name: string; role: Role };
  /** False for anonymous read-only visitors and for `none` mode on a non-loopback address. */
  canWrite: boolean;
}

export interface UserInfo {
  name: string;
  role: Role;
  disabled: boolean;
  created: number;
  passwordChanged: number;
}

export interface AuditEntry {
  id?: number;
  time: number;
  user: string;
  ip?: string;
  action: string;
  target?: string;
  ok: boolean;
  detail?: string;
}

export interface ConnectionStatus {
  name: string;
  protocol: string;
  state: 'idle' | 'connecting' | 'connected' | 'disconnected';
  lastError?: string;
  lastLatencyMs?: number;
  reads: number;
  errors: number;
  reconnects: number;
  details?: Record<string, string | number | boolean>;
}

export type AlarmPriority = 'critical' | 'high' | 'medium' | 'low' | 'advisory';
export type AlarmState = 'normal' | 'active_unack' | 'active_ack' | 'rtn_unack';

export interface AlarmSnapshot {
  name: string;
  description?: string;
  tag?: string;
  priority: AlarmPriority;
  group?: string;
  state: AlarmState;
  /** Value of the monitored tag when the alarm activated. */
  value?: TagValue;
  /** Limit that was crossed, when the alarm type has one. */
  limit?: number;
  activatedAt?: number;
  ackedAt?: number;
  ackedBy?: string;
  returnedAt?: number;
  /** True for the first alarm to activate in its group (and until the group is clear). */
  firstOut: boolean;
  /** Activation order, increasing across all alarms. */
  seq: number;
  /** Number of activations since startup. */
  count: number;
  ackRequired: boolean;
}

export type AlarmEventType = 'activate' | 'ack' | 'rtn' | 'rtn_ack' | 'escalate';

export interface AlarmEvent {
  id: number;
  time: number;
  alarm: string;
  event: AlarmEventType;
  priority: AlarmPriority;
  group?: string;
  description?: string;
  state: AlarmState;
  value?: TagValue;
  user?: string;
  comment?: string;
  /** Escalation target for `escalate` events. */
  target?: string;
}

/** Client → server */
export type ClientMessage =
  | { type: 'hello'; clientVersion?: string; protocolVersion: number }
  | { type: 'subscribe'; tags: string[] | '*' }
  | { type: 'unsubscribe'; tags: string[] }
  | { type: 'write'; id: string; tag: string; value: TagValue; confirmToken?: string }
  | { type: 'subscribeAlarms' }
  | { type: 'ackAlarm'; id: string; alarm: string; comment?: string };

/** Server → client */
export type ServerMessage =
  | { type: 'hello'; protocolVersion: number; serverVersion: string }
  | { type: 'snapshot'; tags: TagSnapshot[] }
  | { type: 'update'; tags: TagSnapshot[] }
  | ({ type: 'writeResult'; id: string } & WriteResponse)
  | { type: 'alarmSnapshot'; alarms: AlarmSnapshot[] }
  | { type: 'alarmUpdate'; alarm: AlarmSnapshot }
  | { type: 'ackResult'; id: string; ok: boolean; error?: string }
  | { type: 'error'; message: string };

export interface WriteRequest {
  tag: string;
  value: TagValue;
  /** Token from a previous `confirmRequired` answer. */
  confirmToken?: string;
}
export interface WriteResponse {
  ok: boolean;
  error?: string;
  /** The tag is a critical command: repeat the same request with `confirmToken` to execute it. */
  confirmRequired?: boolean;
  confirmToken?: string;
  expiresInSec?: number;
}

/** Screen files (`screens/*.json`). */
export interface ScreenWidget {
  id: string;
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
  props: Record<string, unknown>;
}
export interface Screen {
  schema: 'openscada/screen/v1';
  name: string;
  title?: string;
  width: number;
  height: number;
  widgets: ScreenWidget[];
}
