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
}

export interface ServerInfo {
  name: string;
  version: string;
  protocolVersion: number;
  projectName: string;
  /** False when the server refuses writes (e.g. no authentication yet on a non-loopback bind). */
  writesEnabled: boolean;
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

/** Client → server */
export type ClientMessage =
  | { type: 'hello'; clientVersion?: string; protocolVersion: number }
  | { type: 'subscribe'; tags: string[] | '*' }
  | { type: 'unsubscribe'; tags: string[] }
  | { type: 'write'; id: string; tag: string; value: TagValue };

/** Server → client */
export type ServerMessage =
  | { type: 'hello'; protocolVersion: number; serverVersion: string }
  | { type: 'snapshot'; tags: TagSnapshot[] }
  | { type: 'update'; tags: TagSnapshot[] }
  | { type: 'writeResult'; id: string; ok: boolean; error?: string }
  | { type: 'error'; message: string };

export interface WriteRequest {
  tag: string;
  value: TagValue;
}
export interface WriteResponse {
  ok: boolean;
  error?: string;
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
