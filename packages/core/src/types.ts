import type { TagType, TagValue } from '@openscada/plugin-api';
import type { AlarmPriority, Screen } from '@openscada/protocol';

export interface TagDef {
  name: string;
  type: TagType;
  connection?: string;
  address?: string;
  unit?: string;
  description?: string;
  access: 'read' | 'readwrite';
  /** Poll period in ms (connection tags only). */
  scanMs: number;
  min?: number;
  max?: number;
  groups: string[];
  initial?: TagValue;
  /** Raw → engineering linear scaling; `type` is then the raw wire type. */
  scaling?: Scaling;
  deadbandAbs?: number;
  /** Percentage of the range span (requires min and max). */
  deadbandPct?: number;
  /** Makes the tag calculated (see expression.ts). */
  expression?: string;
  /** Historization (see history.ts). Absent = not recorded. */
  history?: HistoryConfig;
}

export interface HistoryConfig {
  /** `change`: every published change; `interval`: a sample every `everyMs` (plus quality changes). */
  mode: 'change' | 'interval';
  everyMs: number;
}

export interface Scaling {
  rawMin: number;
  rawMax: number;
  engMin: number;
  engMax: number;
  clamp: boolean;
}

export type AlarmKind = 'limit' | 'state' | 'deviation' | 'rate' | 'quality' | 'expression';

export interface AlarmDef {
  name: string;
  description?: string;
  type: AlarmKind;
  tag?: string;
  priority: AlarmPriority;
  group?: string;
  enabled: boolean;
  onDelayMs: number;
  offDelayMs: number;
  ackRequired: boolean;
  /** limit: high|low · deviation: above|below|either · rate: rising|falling|either */
  condition?: string;
  limit?: number;
  hysteresis: number;
  when?: TagValue;
  /** deviation: constant or tag name */
  setpoint?: number | string;
  /** rate: change of `limit` per `perMs` over a sliding `windowMs` */
  perMs: number;
  windowMs: number;
  expression?: string;
  escalate: Array<{ afterMs: number; target: string }>;
}

export interface ConnectionDef {
  name: string;
  driver: string;
  enabled: boolean;
  description?: string;
  /** `worker` isolates the driver in a worker thread; absent = the driver's default. */
  isolation?: 'worker' | 'inline';
  options: Record<string, unknown>;
}

export interface ProjectDef {
  name: string;
  description?: string;
  server: { host: string; port: number };
  plugins: string[];
  /** Persistence; absent = everything in memory (nothing survives a restart). */
  storage?: StorageConfig;
}

export interface StorageConfig {
  driver: 'sqlite';
  /** Database file, relative to the project directory unless absolute. */
  path: string;
  retention: {
    /** ms; 0 = keep forever */
    historyMs: number;
    journalMs: number;
  };
}

export interface LoadedProject {
  dir: string;
  project: ProjectDef;
  connections: ConnectionDef[];
  tags: TagDef[];
  alarms: AlarmDef[];
  screens: Screen[];
  /** Absolute path of the file each screen was loaded from, by screen name. */
  screenFiles: Record<string, string>;
}

export interface ConfigIssue {
  file: string;
  /** 1-based line when it can be determined. */
  line?: number;
  /** JSON-pointer-like path inside the file. */
  path: string;
  message: string;
}

export class ConfigError extends Error {
  constructor(public readonly issues: ConfigIssue[]) {
    super(
      `Invalid configuration (${issues.length} issue${issues.length > 1 ? 's' : ''}):\n` +
        issues.map(formatIssue).join('\n'),
    );
    this.name = 'ConfigError';
  }
}

export function formatIssue(i: ConfigIssue): string {
  return `  ${i.file}${i.line ? ':' + i.line : ''} ${i.path || '/'}: ${i.message}`;
}
