import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type {
  BrowseNode,
  Driver,
  DriverDiagnostics,
  ItemRef,
  ItemResult,
  ItemUpdate,
  Logger,
  SubscribeOptions,
  Subscription,
  TagValue,
  WriteOptions,
  WriteResult,
} from '@openscada/plugin-api';
import type { Request, ToMain, ToWorker, WorkerInit } from './messages.js';

export interface WorkerDriverOptions extends WorkerInit {
  logger: Logger;
  /** Heap limit of the worker, MiB (default 512). A driver exceeding it is killed, not the server. */
  maxMemoryMb?: number;
  /** How long `disconnect` waits for the driver before killing the worker (default 2000 ms). */
  disconnectGraceMs?: number;
}

function workerFile(): string {
  const here = new URL('./driver-worker.js', import.meta.url);
  if (existsSync(fileURLToPath(here))) return fileURLToPath(here);
  // running from TypeScript sources (tests): use the compiled worker
  return fileURLToPath(new URL('../../dist/worker/driver-worker.js', import.meta.url));
}

interface Pending {
  resolve: (v: ToMain & { t: 'res'; ok: true }) => void;
  reject: (e: Error) => void;
}

/**
 * Runs a driver in its own worker thread and exposes it as an ordinary `Driver`.
 * One worker per connection: created on `connect`, killed on `disconnect` (and therefore after
 * every failure, since the core disconnects before reconnecting). A crash, an out-of-memory
 * condition or a driver stuck in a loop affects that connection only.
 */
export class WorkerDriver implements Driver {
  readonly info: { id: string; protocol: string };
  private worker: Worker | undefined;
  private nextId = 1;
  private nextSub = 1;
  private pending = new Map<number, Pending>();
  private callbacks = new Map<
    number,
    { cb: (u: ItemUpdate[]) => void; onError?: (e: Error) => void }
  >();
  private details: DriverDiagnostics['details'];
  private ready: Promise<void> | undefined;
  /** Present only once the worker has said the real driver supports it (see `Driver`). */
  subscribe?: Driver['subscribe'];
  browse?: Driver['browse'];

  constructor(private readonly o: WorkerDriverOptions) {
    this.info = { id: o.connectionName, protocol: o.protocol };
  }

  private spawn(): Promise<void> {
    const worker = new Worker(workerFile(), {
      workerData: {
        entry: this.o.entry,
        protocol: this.o.protocol,
        connectionName: this.o.connectionName,
        options: this.o.options,
      } satisfies WorkerInit,
      resourceLimits: { maxOldGenerationSizeMb: this.o.maxMemoryMb ?? 512 },
    });
    this.worker = worker;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      worker.on('message', (m: ToMain) => {
        switch (m.t) {
          case 'ready':
            this.subscribe = m.caps.subscribe ? (...a) => this.doSubscribe(...a) : undefined;
            this.browse = m.caps.browse ? (p) => this.doBrowse(p) : undefined;
            settle();
            break;
          case 'initError':
            settle(new Error(`driver worker failed to start: ${m.message}`));
            break;
          case 'res': {
            const p = this.pending.get(m.id);
            if (!p) break;
            this.pending.delete(m.id);
            if (m.ok) p.resolve(m);
            else p.reject(new Error(m.error));
            break;
          }
          case 'update':
            this.callbacks.get(m.sub)?.cb(m.updates);
            break;
          case 'subError':
            this.callbacks.get(m.sub)?.onError?.(new Error(m.message));
            break;
          case 'diag':
            this.details = m.details;
            break;
          case 'log':
            this.o.logger[m.level](m.msg, m.data);
            break;
        }
      });
      const died = (why: string) => {
        if (this.worker !== worker) return; // already replaced or stopped on purpose
        this.worker = undefined;
        this.ready = undefined;
        const err = new Error(`driver worker ${why}`);
        settle(err);
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
        for (const c of this.callbacks.values()) c.onError?.(err);
        this.callbacks.clear();
      };
      worker.on('error', (e) => died(`crashed: ${e instanceof Error ? e.message : String(e)}`));
      worker.on('exit', (code) => died(`exited unexpectedly (code ${code})`));
    });
  }

  private async call(req: Request): Promise<ToMain & { t: 'res'; ok: true }> {
    this.ready ??= this.spawn();
    await this.ready;
    const worker = this.worker;
    if (!worker) throw new Error('driver worker is not running');
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ t: 'req', id, req } satisfies ToWorker);
    });
  }

  async connect(): Promise<void> {
    await this.call({ op: 'connect' });
  }

  async disconnect(): Promise<void> {
    const w = this.worker;
    if (!w) return;
    try {
      await Promise.race([
        this.call({ op: 'disconnect' }),
        new Promise<void>((r) => setTimeout(r, this.o.disconnectGraceMs ?? 2000).unref()),
      ]);
    } catch {
      /* the worker is terminated below either way */
    }
    this.worker = undefined;
    this.ready = undefined;
    const err = new Error('driver worker stopped');
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.callbacks.clear();
    await w.terminate();
  }

  async read(items: ItemRef[]): Promise<ItemResult[]> {
    return ((await this.call({ op: 'read', items })).result ?? []) as ItemResult[];
  }

  async write(item: ItemRef, value: TagValue, options?: WriteOptions): Promise<WriteResult> {
    const r = await this.call({ op: 'write', item, value, ...(options ? { options } : {}) });
    return (r.result ?? { ok: false, error: 'No result' }) as WriteResult;
  }

  private async doBrowse(path?: string): Promise<BrowseNode[]> {
    return ((await this.call({ op: 'browse', ...(path !== undefined ? { path } : {}) })).result ??
      []) as BrowseNode[];
  }

  private async doSubscribe(
    items: ItemRef[],
    callback: (updates: ItemUpdate[]) => void,
    options?: SubscribeOptions,
  ): Promise<Subscription> {
    const sub = this.nextSub++;
    this.callbacks.set(sub, {
      cb: callback,
      ...(options?.onError ? { onError: options.onError } : {}),
    });
    try {
      await this.call({
        op: 'subscribe',
        sub,
        items,
        ...(options?.samplingMs !== undefined ? { samplingMs: options.samplingMs } : {}),
      });
    } catch (e) {
      this.callbacks.delete(sub);
      throw e;
    }
    return {
      unsubscribe: async () => {
        this.callbacks.delete(sub);
        if (this.worker) await this.call({ op: 'unsubscribe', sub });
      },
    };
  }

  diagnostics(): DriverDiagnostics {
    return { details: { isolation: 'worker', ...(this.details ?? {}) } };
  }
}
