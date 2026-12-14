import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Logger } from '@openscada/plugin-api';
import { WorkerDriver } from '../src/index.js';

const workerJs = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../dist/worker/driver-worker.js',
);

let dir: string;
let entry: string;
const logs: string[] = [];
const logger: Logger = {
  debug: () => {},
  info: (m) => void logs.push(`info:${m}`),
  warn: (m) => void logs.push(`warn:${m}`),
  error: (m) => void logs.push(`error:${m}`),
};

beforeEach(() => {
  logs.length = 0;
  dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-worker-'));
  const file = path.join(dir, 'plugin.mjs');
  writeFileSync(
    file,
    `export default { register(h) { h.registerDriver({ protocol: 'probe', optionsSchema: {}, create(ctx, opts) {
      let timer;
      return {
        info: { id: ctx.connectionName, protocol: 'probe' },
        async connect() { ctx.logger.info('probe connected', { n: opts.n }); },
        async disconnect() { clearInterval(timer); },
        async read(items) {
          if (items[0].address === 'hang') { for (;;) {} }
          if (items[0].address === 'crash') { setTimeout(() => { throw new Error('boom'); }, 0); await new Promise(() => {}); }
          return items.map((i) => ({ address: i.address, value: opts.n, quality: 'good' }));
        },
        async write(item, value) { return value === 99 ? { ok: false, error: 'refused' } : { ok: true }; },
        async subscribe(items, cb, o) {
          let k = 0;
          timer = setInterval(() => { k++; if (k === 4) o.onError(new Error('link lost')); else cb([{ address: items[0].address, value: k, quality: 'good' }]); }, 20);
          return { async unsubscribe() { clearInterval(timer); } };
        },
        async browse() { return [{ path: 'a', name: 'a', hasChildren: false }]; },
        diagnostics() { return { details: { custom: 'yes' } }; },
      };
    } }); } };`,
  );
  entry = pathToFileURL(file).href;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const make = (protocol = 'probe', extra: Record<string, unknown> = {}) =>
  new WorkerDriver({ entry, protocol, connectionName: 'c1', options: { n: 7 }, logger, ...extra });

describe.skipIf(!existsSync(workerJs))('WorkerDriver (needs `pnpm build`)', () => {
  it('forwards connect/read/write/browse, logs and diagnostics', async () => {
    const d = make();
    await d.connect();
    expect(await d.read([{ address: 'x' }])).toEqual([{ address: 'x', value: 7, quality: 'good' }]);
    expect(await d.write({ address: 'x' }, 1)).toEqual({ ok: true });
    expect(await d.write({ address: 'x' }, 99)).toEqual({ ok: false, error: 'refused' });
    expect(await d.browse()).toHaveLength(1);
    expect(logs).toContain('info:probe connected');
    expect(d.diagnostics().details).toMatchObject({ isolation: 'worker', custom: 'yes' });
    await d.disconnect();
  });

  it('delivers subscription updates and subscription errors', async () => {
    const d = make();
    await d.connect();
    const seen: number[] = [];
    const err = new Promise<Error>((res) => {
      void d.subscribe([{ address: 's' }], (u) => seen.push(u[0]?.value as number), {
        onError: res,
      });
    });
    expect((await err).message).toBe('link lost');
    expect(seen).toEqual([1, 2, 3]);
    await d.disconnect();
  });

  it('survives a crash of the driver and starts a fresh worker on the next connect', async () => {
    const d = make();
    await d.connect();
    await expect(d.read([{ address: 'crash' }])).rejects.toThrow(/crashed.*boom/);
    await d.disconnect();
    await d.connect();
    expect((await d.read([{ address: 'x' }]))[0]?.value).toBe(7);
    await d.disconnect();
  });

  it('kills a driver stuck in an endless loop without blocking the server thread', async () => {
    const d = make('probe', { disconnectGraceMs: 300 });
    await d.connect();
    const stuck = d.read([{ address: 'hang' }]);
    stuck.catch(() => {});
    // the main thread keeps running while the worker spins
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, 100));
    expect(Date.now() - t0).toBeLessThan(250);
    await d.disconnect(); // grace period expires, worker is terminated
    await expect(stuck).rejects.toThrow(/worker/);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('only offers subscribe/browse when the real driver does', async () => {
    const file = path.join(dir, 'plain.mjs');
    writeFileSync(
      file,
      `export default { register(h) { h.registerDriver({ protocol: 'plain', optionsSchema: {}, create(ctx) { return {
        info: { id: 'p', protocol: 'plain' }, async connect() {}, async disconnect() {},
        async read(i) { return i.map((x) => ({ address: x.address, value: 1, quality: 'good' })); },
        async write() { return { ok: true }; }, diagnostics() { return {}; } }; } }); } };`,
    );
    const d = new WorkerDriver({
      entry: pathToFileURL(file).href,
      protocol: 'plain',
      connectionName: 'c',
      options: {},
      logger,
    });
    await d.connect();
    expect(d.subscribe).toBeUndefined();
    expect(d.browse).toBeUndefined();
    await d.disconnect();
    const full = make();
    await full.connect();
    expect(typeof full.subscribe).toBe('function');
    await full.disconnect();
  });

  it('reports a driver that cannot be created', async () => {
    const d = make('nope');
    await expect(d.connect()).rejects.toThrow(/does not provide driver "nope"/);
    await d.disconnect();
  });
});
