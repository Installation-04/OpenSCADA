import type { TagType, TagValue } from '@openscada/plugin-api';
import type { Screen } from '@openscada/protocol';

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
}

export interface ConnectionDef {
  name: string;
  driver: string;
  enabled: boolean;
  description?: string;
  options: Record<string, unknown>;
}

export interface ProjectDef {
  name: string;
  description?: string;
  server: { host: string; port: number };
  plugins: string[];
}

export interface LoadedProject {
  dir: string;
  project: ProjectDef;
  connections: ConnectionDef[];
  tags: TagDef[];
  screens: Screen[];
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
