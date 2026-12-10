/** Entry point of a driver worker thread. Not imported by the server: started by WorkerDriver. */
import { parentPort, workerData } from 'node:worker_threads';
import type { Driver, Plugin, Subscription } from '@openscada/plugin-api';
import { PluginRegistry } from '../plugins.js';
import type { ToMain, ToWorker, WorkerInit } from './messages.js';

const port = parentPort;
if (!port) throw new Error('driver-worker must run in a worker thread');
const send = (m: ToMain) => port.postMessage(m);
const init = workerData as WorkerInit;

// Client libraries sometimes leave a promise unhandled when a link breaks. That must not kill a
// worker whose driver is otherwise fine: log it (the core judges health by the driver's own calls).
process.on('unhandledRejection', (reason) =>
  send({
    t: 'log',
    level: 'warn',
    msg: 'unhandled rejection in driver',
    data: { reason: String(reason) },
  }),
);

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

let driver: Driver | undefined;
const subs = new Map<number, Subscription>();

async function setup(): Promise<void> {
  const mod = (await import(init.entry)) as { default?: Plugin };
  if (!mod.default || typeof mod.default.register !== 'function')
    throw new Error(`${init.entry}: default export must be a plugin with register()`);
  const reg = new PluginRegistry();
  await reg.add(mod.default);
  const factory = reg.driver(init.protocol);
  if (!factory) throw new Error(`Plugin ${init.entry} does not provide driver "${init.protocol}"`);
  const log =
    (level: 'debug' | 'info' | 'warn' | 'error') => (msg: string, data?: Record<string, unknown>) =>
      send({ t: 'log', level, msg, ...(data ? { data } : {}) });
  driver = factory.create(
    {
      connectionName: init.connectionName,
      logger: { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') },
      now: Date.now,
    },
    init.options,
  );
  const timer = setInterval(
    () => send({ t: 'diag', details: driver?.diagnostics().details }),
    1000,
  );
  timer.unref();
}

port.on('message', (m: ToWorker) => {
  if (m.t !== 'req') return;
  const { id, req } = m;
  void (async () => {
    try {
      if (!driver) throw new Error('driver not initialised');
      let result: unknown;
      switch (req.op) {
        case 'connect':
          await driver.connect();
          break;
        case 'disconnect':
          for (const s of subs.values()) await s.unsubscribe().catch(() => undefined);
          subs.clear();
          await driver.disconnect();
          break;
        case 'read':
          result = await driver.read(req.items);
          break;
        case 'write':
          result = await driver.write(req.item, req.value, req.options);
          break;
        case 'browse':
          if (!driver.browse) throw new Error('This driver does not support browsing');
          result = await driver.browse(req.path);
          break;
        case 'subscribe': {
          if (!driver.subscribe) throw new Error('This driver does not support subscriptions');
          const sub = await driver.subscribe(
            req.items,
            (updates) => send({ t: 'update', sub: req.sub, updates }),
            {
              ...(req.samplingMs !== undefined ? { samplingMs: req.samplingMs } : {}),
              onError: (e) => send({ t: 'subError', sub: req.sub, message: errText(e) }),
            },
          );
          subs.set(req.sub, sub);
          break;
        }
        case 'unsubscribe':
          await subs.get(req.sub)?.unsubscribe();
          subs.delete(req.sub);
          break;
      }
      send({ t: 'diag', details: driver.diagnostics().details });
      send({
        t: 'res',
        id,
        ok: true,
        ...(result !== undefined ? { result: result as never } : {}),
      });
    } catch (e) {
      send({ t: 'res', id, ok: false, error: errText(e) });
    }
  })();
});

setup().then(
  () =>
    send({
      t: 'ready',
      caps: { subscribe: !!driver?.subscribe, browse: !!driver?.browse },
    }),
  (e: unknown) => send({ t: 'initError', message: errText(e) }),
);
