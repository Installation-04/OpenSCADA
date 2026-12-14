import type {
  BrowseNode,
  ItemRef,
  ItemResult,
  ItemUpdate,
  TagValue,
  WriteOptions,
  WriteResult,
} from '@openscada/plugin-api';

/** What the main thread tells the worker to create. Everything here must be structured-cloneable. */
export interface WorkerInit {
  entry: string;
  protocol: string;
  connectionName: string;
  options: Record<string, unknown>;
}

export type Request =
  | { op: 'connect' }
  | { op: 'disconnect' }
  | { op: 'read'; items: ItemRef[] }
  | { op: 'write'; item: ItemRef; value: TagValue; options?: WriteOptions }
  | { op: 'subscribe'; sub: number; items: ItemRef[]; samplingMs?: number }
  | { op: 'unsubscribe'; sub: number }
  | { op: 'browse'; path?: string };

export type ToWorker = { t: 'req'; id: number; req: Request };

export type ToMain =
  | { t: 'ready'; caps: { subscribe: boolean; browse: boolean } }
  | { t: 'initError'; message: string }
  | { t: 'res'; id: number; ok: true; result?: ItemResult[] | WriteResult | BrowseNode[] }
  | { t: 'res'; id: number; ok: false; error: string }
  | { t: 'update'; sub: number; updates: ItemUpdate[] }
  | { t: 'subError'; sub: number; message: string }
  | { t: 'diag'; details?: Record<string, string | number | boolean> }
  | {
      t: 'log';
      level: 'debug' | 'info' | 'warn' | 'error';
      msg: string;
      data?: Record<string, unknown>;
    };
