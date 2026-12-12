import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { registerMetrics, type Metrics } from './metrics.js';
import { Auth, WRITES_DISABLED } from './auth.js';
import {
  Runtime,
  consoleLogger,
  journalToCsv,
  loadProjectHeader,
  roleAtLeast,
  validateScreen,
  type RuntimeOptions,
} from '@openscada/core';
import modbus from '@openscada/driver-modbus';
import opcua from '@openscada/driver-opcua';
import simulator from '@openscada/driver-simulator';
import mqtt from '@openscada/driver-mqtt';
import sparkplug from '@openscada/driver-sparkplug';
import s7 from '@openscada/driver-s7';
import ethernetip from '@openscada/driver-ethernetip';
import mitsubishi from '@openscada/driver-mitsubishi';
import omron from '@openscada/driver-omron';
import bacnet from '@openscada/driver-bacnet';
import dnp3 from '@openscada/driver-dnp3';
import iec104 from '@openscada/driver-iec104';
import ldap from '@openscada/auth-ldap';
import oidc from '@openscada/auth-oidc';
import radius from '@openscada/auth-radius';
import notify from '@openscada/integration-notify';
import influxdb from '@openscada/integration-influxdb';
import webhook from '@openscada/integration-webhook';
import kafka from '@openscada/integration-kafka';
import mqttIntegrations from '@openscada/integration-mqtt';
import type { Logger, Plugin } from '@openscada/plugin-api';
import { openStorage } from '@openscada/storage';
import {
  PROTOCOL_VERSION,
  type ClientMessage,
  type HistoryResponse,
  type Screen,
  type ServerInfo,
  type ServerMessage,
  type TagInfo,
  type TagSnapshot,
} from '@openscada/protocol';

const here = path.dirname(fileURLToPath(import.meta.url));
/** Plugins that ship with OpenSCADA (drivers and integrations). */
export const builtinPlugins: Plugin[] = [
  simulator,
  modbus,
  opcua,
  mqtt,
  sparkplug,
  s7,
  ethernetip,
  mitsubishi,
  omron,
  bacnet,
  dnp3,
  iec104,
  ldap,
  oidc,
  radius,
  notify,
  mqttIntegrations,
  influxdb,
  webhook,
  kafka,
];

export const SERVER_VERSION: string = JSON.parse(
  readFileSync(path.join(here, '../package.json'), 'utf8'),
).version;

export interface ServerOptions {
  projectDir: string;
  /** Overrides `server.host` of the project file. */
  host?: string;
  /** Overrides `server.port` of the project file (0 = random free port). */
  port?: number;
  /** Directory of the built WebUI. Defaults to the monorepo `packages/web/dist`. */
  webRoot?: string;
  /** Extra built-in plugins (the simulator is always included). */
  plugins?: Plugin[];
  /** Fastify/pino request logging. */
  logger?: boolean;
  runtime?: Pick<RuntimeOptions, 'connection' | 'staleCheckMs' | 'storageConfig'>;
  /** Environment used for the first-administrator bootstrap (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
}

export interface OpenScadaServer {
  app: FastifyInstance;
  runtime: Runtime;
  writesEnabled: boolean;
  auth: Auth;
  /** `https` when the project configures TLS. */
  scheme: 'http' | 'https';
  listen(): Promise<{ host: string; port: number }>;
  close(): Promise<void>;
}

export function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || host === '127.0.0.1' || host.startsWith('127.');
}

const BATCH_MS = 50;
const MAX_SUBSCRIPTIONS = 20_000;

export async function createServer(opts: ServerOptions): Promise<OpenScadaServer> {
  // TLS is part of the project file, which has to be read before the HTTP server exists.
  const header = loadProjectHeader(opts.projectDir);
  const tls = header.server.tls;
  const readPem = (f: string, what: string) => {
    const file = path.resolve(opts.projectDir, f);
    if (!existsSync(file)) throw new Error(`server.tls.${what}: file not found: ${file}`);
    return readFileSync(file);
  };
  const app = fastify({
    ...(tls
      ? {
          https: {
            cert: readPem(tls.certFile, 'certFile'),
            key: readPem(tls.keyFile, 'keyFile'),
            minVersion: 'TLSv1.2' as const,
          },
        }
      : {}),
    logger: opts.logger ?? false,
    ...(header.server.trustProxy !== undefined ? { trustProxy: header.server.trustProxy } : {}),
    // shutdown must not wait for browsers' open sockets (WebSocket, keep-alive)
    forceCloseConnections: true,
    bodyLimit: 64 * 1024,
    // Reject (rather than silently strip) unknown properties in request bodies.
    ajv: { customOptions: { removeAdditional: false, allowUnionTypes: true } },
  });
  const logger: Logger = opts.logger
    ? {
        debug: (m, d) => app.log.debug(d ?? {}, m),
        info: (m, d) => app.log.info(d ?? {}, m),
        warn: (m, d) => app.log.warn(d ?? {}, m),
        error: (m, d) => app.log.error(d ?? {}, m),
      }
    : consoleLogger('openscada');

  const runtime = await Runtime.create({
    projectDir: opts.projectDir,
    plugins: [...builtinPlugins, ...(opts.plugins ?? [])],
    storage: openStorage,
    logger: opts.logger ? logger : { ...logger, debug() {}, info() {} },
    ...opts.runtime,
  });
  const host = opts.host ?? runtime.project.project.server.host;
  const port = opts.port ?? runtime.project.project.server.port;
  const authCfg = runtime.project.project.auth;
  const loopbackBind = isLoopback(host);
  const secure = !!tls || authCfg.secureCookies;
  if (authCfg.mode === 'local' && !loopbackBind && !secure && !authCfg.allowInsecureHttp) {
    await runtime.stop();
    throw new Error(
      `auth.mode "local" on ${host} without HTTPS would send passwords and session cookies in clear text. ` +
        `Configure server.tls, or set auth.secureCookies: true if a reverse proxy terminates TLS, ` +
        `or (not recommended) auth.allowInsecureHttp: true.`,
    );
  }
  // Without authentication, writes are only allowed on a loopback bind.
  const writesEnabled = authCfg.mode === 'local' ? true : loopbackBind;
  let auth: Auth;
  try {
    auth = new Auth({
      config: authCfg,
      projectDir: runtime.project.dir,
      loopbackBind,
      secure,
      runtime,
      logger,
      env: opts.env ?? process.env,
    });
    await auth.bootstrap();
  } catch (err) {
    await runtime.stop();
    throw err;
  }
  auth.install(app);
  let metrics: Metrics | undefined;
  const mcfg = runtime.project.project.server.metrics;
  if (mcfg) {
    try {
      metrics = registerMetrics(app, {
        runtime,
        tokenEnv: mcfg.tokenEnv,
        env: opts.env ?? process.env,
        openLocal: authCfg.mode === 'none' && loopbackBind,
        info: { version: SERVER_VERSION, project: runtime.project.project.name },
      });
    } catch (err) {
      await runtime.stop();
      throw err;
    }
  }
  auth.installAudit(app);

  // Security headers
  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    reply.header('Referrer-Policy', 'same-origin');
    if (tls) reply.header('Strict-Transport-Security', 'max-age=15552000');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'self'",
    );
  });

  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

  const info: ServerInfo = {
    name: 'OpenSCADA',
    version: SERVER_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    projectName: runtime.project.project.name,
    writesEnabled,
    auth: { mode: authCfg.mode, allowAnonymousRead: authCfg.allowAnonymousRead },
  };

  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async (req, reply) => {
    if (!runtime.ready()) return reply.code(503).send({ status: 'starting' });
    // diagnostics only for logged-in users
    return req.principal
      ? { status: 'ready', connections: runtime.connections() }
      : { status: 'ready' };
  });
  app.get('/api/v1/info', async (req): Promise<ServerInfo> => {
    return req.principal ? info : { ...info, projectName: '' };
  });
  app.get('/api/v1/tags', async (): Promise<TagInfo[]> =>
    runtime.registry.defs().map((d) => ({
      name: d.name,
      type: d.scaling ? 'float64' : d.type,
      ...(d.unit ? { unit: d.unit } : {}),
      ...(d.description ? { description: d.description } : {}),
      access: d.access,
      ...(d.min !== undefined ? { min: d.min } : {}),
      ...(d.max !== undefined ? { max: d.max } : {}),
      groups: d.groups,
      ...(d.connection ? { connection: d.connection } : {}),
      ...(d.expression ? { calculated: true } : {}),
      ...(d.history ? { history: true } : {}),
      ...(d.writeRole ? { writeRole: d.writeRole } : {}),
      ...(d.confirm ? { confirm: true } : {}),
    })),
  );
  app.get('/api/v1/values', async () => runtime.registry.all());
  app.get('/api/v1/values/*', async (req, reply) => {
    const name = (req.params as { '*': string })['*'];
    const snap = runtime.registry.get(name);
    return snap ?? reply.code(404).send({ error: 'Unknown tag' });
  });
  app.get('/api/v1/connections', async () => runtime.connections());
  app.get('/api/v1/integrations', async () => runtime.integrationStatus());

  // Storage and history
  app.get('/api/v1/storage', async (req, reply) =>
    auth.need(req, reply, 'engineer', 'denied', 'storage') ? reply : runtime.storageStatus(),
  );
  app.get(
    '/api/v1/history',
    {
      schema: {
        querystring: {
          type: 'object',
          required: ['tag'],
          properties: {
            tag: { type: 'string', minLength: 1, maxLength: 200 },
            from: { type: 'string', maxLength: 40 },
            to: { type: 'string', maxLength: 40 },
            maxPoints: { type: 'integer', minimum: 2, maximum: 20_000 },
            format: { enum: ['json', 'csv'] },
          },
        },
      },
    },
    async (req, reply) => {
      const q = req.query as {
        tag: string;
        from?: string;
        to?: string;
        maxPoints?: number;
        format?: string;
      };
      const def = runtime.registry.defs().find((d) => d.name === q.tag);
      if (!def) return reply.code(404).send({ error: 'Unknown tag' });
      if (!def.history || !runtime.storage)
        return reply.code(404).send({ error: 'This tag is not historized' });
      const now = Date.now();
      const parse = (v: string | undefined, dflt: number) =>
        v === undefined ? dflt : /^-?\d+$/.test(v) ? Number(v) : Date.parse(v);
      const to = parse(q.to, now + 1);
      const from = parse(q.from, to - 3_600_000);
      if (Number.isNaN(from) || Number.isNaN(to) || from >= to) {
        return reply
          .code(400)
          .send({ error: 'from/to must be ISO 8601 dates or epoch ms, with from < to' });
      }
      const csv = q.format === 'csv';
      const res = await runtime.storage.historian.query({
        tag: q.tag,
        from,
        to,
        maxPoints: q.maxPoints ?? (csv ? 20_000 : 1000),
      });
      if (csv) {
        const rows = res.points.map(
          (p) =>
            `${new Date(p.t).toISOString()},${p.v ?? ''},${p.q}` +
            (res.bucketMs ? `,${p.min ?? ''},${p.max ?? ''}` : ''),
        );
        const header = 'time,value,quality' + (res.bucketMs ? ',min,max' : '');
        return reply
          .type('text/csv; charset=utf-8')
          .header('content-disposition', 'attachment; filename="history.csv"')
          .send([header, ...rows].join('\r\n') + '\r\n');
      }
      const out: HistoryResponse = { tag: q.tag, from, to, ...res };
      return out;
    },
  );

  // Alarms
  app.get(
    '/api/v1/alarms',
    { schema: { querystring: { type: 'object', properties: { all: { type: 'boolean' } } } } },
    async (req) => runtime.alarms.list((req.query as { all?: boolean }).all === true),
  );
  app.get(
    '/api/v1/alarms/journal',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            from: { type: 'string', maxLength: 40 },
            to: { type: 'string', maxLength: 40 },
            alarm: { type: 'string', maxLength: 200 },
            limit: { type: 'integer', minimum: 1, maximum: 100_000 },
            format: { enum: ['json', 'csv'] },
          },
        },
      },
    },
    async (req, reply) => {
      const q = req.query as {
        from?: string;
        to?: string;
        alarm?: string;
        limit?: number;
        format?: string;
      };
      const t = (v: string | undefined) =>
        v === undefined ? undefined : /^\d+$/.test(v) ? Number(v) : Date.parse(v);
      const from = t(q.from);
      const to = t(q.to);
      if (Number.isNaN(from) || Number.isNaN(to)) {
        return reply
          .code(400)
          .send({ error: 'from/to must be ISO 8601 dates or epoch milliseconds' });
      }
      const events = await runtime.journal.query({
        ...(from !== undefined ? { from } : {}),
        ...(to !== undefined ? { to } : {}),
        ...(q.alarm ? { alarm: q.alarm } : {}),
        limit: q.limit ?? (q.format === 'csv' ? 100_000 : 1000),
      });
      if (q.format === 'csv') {
        return reply
          .type('text/csv; charset=utf-8')
          .header('content-disposition', 'attachment; filename="alarm-journal.csv"')
          .send(journalToCsv(events));
      }
      return events;
    },
  );
  app.post(
    '/api/v1/alarm-ack',
    {
      schema: {
        body: {
          type: 'object',
          required: ['alarm'],
          additionalProperties: false,
          properties: {
            alarm: { type: 'string', maxLength: 200 },
            comment: { type: 'string', maxLength: 500 },
          },
        },
      },
    },
    async (req, reply) => {
      if (auth.need(req, reply, 'operator', 'denied', 'ack')) return reply;
      const { alarm, comment } = req.body as { alarm: string; comment?: string };
      const p = req.principal!;
      const res = runtime.alarms.ack(alarm, auth.actor(p, req.ip), comment);
      auth.record(p, req.ip, 'ack', res.ok, alarm, comment ?? res.error);
      return reply.code(res.ok ? 200 : 422).send(res);
    },
  );
  app.post(
    '/api/v1/alarm-ack-all',
    {
      schema: {
        body: {
          type: ['object', 'null'],
          additionalProperties: false,
          properties: { comment: { type: 'string', maxLength: 500 } },
        },
      },
    },
    async (req, reply) => {
      if (auth.need(req, reply, 'operator', 'denied', 'ack-all')) return reply;
      const comment = (req.body as { comment?: string } | null)?.comment;
      const p = req.principal!;
      const n = runtime.alarms.ackAll(auth.actor(p, req.ip), comment);
      auth.record(p, req.ip, 'ack', true, '*', `acknowledged ${String(n)} alarm(s)`);
      return { ok: true, acknowledged: n };
    },
  );
  app.get('/api/v1/screens', async () =>
    runtime.project.screens.map((s) => ({ name: s.name, title: s.title ?? s.name })),
  );
  app.get('/api/v1/screens/:name', async (req, reply) => {
    const s = runtime.project.screens.find((x) => x.name === (req.params as { name: string }).name);
    return s ?? reply.code(404).send({ error: 'Unknown screen' });
  });
  // Screen editor API. Writes are guarded like every other write until authentication exists.
  const screensDir = path.join(runtime.project.dir, 'screens');
  const known = () => runtime.project.tags.map((x) => x.name);
  app.put('/api/v1/screens/:name', { bodyLimit: 1024 * 1024 }, async (req, reply) => {
    if (auth.need(req, reply, 'engineer', 'denied', 'screen')) return reply;
    const { name } = req.params as { name: string };
    const check = validateScreen(req.body, known());
    if (!check.ok) return reply.code(422).send({ ok: false, errors: check.errors });
    const screen = req.body as Screen;
    if (screen.name !== name) {
      return reply
        .code(422)
        .send({ ok: false, errors: [`/name: must equal the URL name "${name}"`] });
    }
    const files = runtime.project.screenFiles;
    let file = files[name];
    if (file && !file.endsWith('.json')) {
      return reply.code(422).send({
        ok: false,
        errors: [
          `screen "${name}" is defined in ${path.basename(file)} (YAML): edit it by hand or convert it to JSON first`,
        ],
      });
    }
    file ??= path.join(screensDir, `${name}.json`);
    if (path.dirname(path.resolve(file)) !== path.resolve(screensDir)) {
      return reply.code(422).send({ ok: false, errors: ['/name: invalid screen name'] });
    }
    mkdirSync(screensDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(screen, null, 2) + '\n');
    renameSync(tmp, file);
    files[name] = file;
    const list = runtime.project.screens;
    const i = list.findIndex((x) => x.name === name);
    if (i >= 0) list[i] = screen;
    else list.push(screen);
    auth.record(
      req.principal,
      req.ip,
      'screen_save',
      true,
      name,
      `${screen.widgets.length} widget(s)`,
    );
    logger.info('screen saved', {
      screen: name,
      by: auth.actor(req.principal!, req.ip),
      widgets: screen.widgets.length,
    });
    return { ok: true };
  });
  app.delete('/api/v1/screens/:name', async (req, reply) => {
    if (auth.need(req, reply, 'engineer', 'denied', 'screen')) return reply;
    const { name } = req.params as { name: string };
    const file = runtime.project.screenFiles[name];
    const list = runtime.project.screens;
    const i = list.findIndex((x) => x.name === name);
    if (!file || i < 0) return reply.code(404).send({ ok: false, error: 'Unknown screen' });
    rmSync(file, { force: true });
    delete runtime.project.screenFiles[name];
    list.splice(i, 1);
    auth.record(req.principal, req.ip, 'screen_delete', true, name);
    logger.info('screen deleted', { screen: name, by: auth.actor(req.principal!, req.ip) });
    return { ok: true };
  });
  app.post(
    '/api/v1/write',
    {
      schema: {
        body: {
          type: 'object',
          required: ['tag', 'value'],
          additionalProperties: false,
          properties: {
            tag: { type: 'string', maxLength: 200 },
            value: { type: ['boolean', 'number', 'string'] },
            confirmToken: { type: 'string', maxLength: 100 },
          },
        },
      },
    },
    async (req, reply) => {
      const { tag, value, confirmToken } = req.body as {
        tag: string;
        value: unknown;
        confirmToken?: string;
      };
      const r = await auth.write(req.principal!, req.ip, tag, value, confirmToken);
      return reply.code(r.status).send(r.body);
    },
  );

  // WebSocket
  app.get('/ws/v1', { websocket: true }, (socket, req) => {
    const principal = req.principal!;
    const all = { on: false };
    const names = new Set<string>();
    let pending = new Map<string, TagSnapshot>();
    let timer: NodeJS.Timeout | undefined;
    const send = (m: ServerMessage) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
    };
    const wants = (n: string) => all.on || names.has(n);
    const flush = () => {
      timer = undefined;
      if (!pending.size) return;
      const tags = [...pending.values()];
      pending = new Map();
      send({ type: 'update', tags });
    };
    const off = runtime.bus.on('tag.changed', (s) => {
      if (!wants(s.name)) return;
      pending.set(s.name, s);
      timer ??= setTimeout(flush, BATCH_MS);
    });
    let offAlarms: (() => void) | undefined;
    const alive = { v: true };
    socket.on('pong', () => (alive.v = true));
    const hb = setInterval(() => {
      if (principal.session && !auth.sessions.valid(principal.session))
        return socket.close(4401, 'session ended');
      if (!alive.v) return socket.terminate();
      alive.v = false;
      socket.ping();
    }, 30_000);
    hb.unref();

    send({ type: 'hello', protocolVersion: PROTOCOL_VERSION, serverVersion: SERVER_VERSION });

    socket.on('message', async (raw: Buffer) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return send({ type: 'error', message: 'Invalid JSON' });
      }
      switch (msg?.type) {
        case 'hello':
          if (msg.protocolVersion !== PROTOCOL_VERSION) {
            send({
              type: 'error',
              message: `Unsupported protocol version ${msg.protocolVersion} (server speaks ${PROTOCOL_VERSION})`,
            });
          }
          break;
        case 'subscribe': {
          if (msg.tags === '*') all.on = true;
          else if (Array.isArray(msg.tags)) {
            for (const n of msg.tags.filter((x) => typeof x === 'string')) {
              if (names.size < MAX_SUBSCRIPTIONS) names.add(n);
            }
          } else return send({ type: 'error', message: 'Invalid subscribe' });
          const tags =
            msg.tags === '*'
              ? runtime.registry.all()
              : msg.tags.flatMap((n) => runtime.registry.get(n) ?? []);
          send({ type: 'snapshot', tags });
          break;
        }
        case 'subscribeAlarms':
          offAlarms ??= runtime.bus.on('alarm.changed', (alarm) =>
            send({ type: 'alarmUpdate', alarm }),
          );
          send({ type: 'alarmSnapshot', alarms: runtime.alarms.list() });
          break;
        case 'ackAlarm': {
          if (typeof msg.id !== 'string' || typeof msg.alarm !== 'string') {
            return send({ type: 'error', message: 'Invalid ackAlarm' });
          }
          if (principal.session && !auth.sessions.valid(principal.session)) {
            return socket.close(4401, 'session ended');
          }
          if (!roleAtLeast(principal.role, 'operator')) {
            auth.record(principal, req.ip, 'denied', false, 'ack', 'requires operator');
            return send({
              type: 'ackResult',
              id: msg.id,
              ok: false,
              error:
                auth.mode === 'none' ? WRITES_DISABLED : 'Forbidden: requires the operator role',
            });
          }
          const comment = typeof msg.comment === 'string' ? msg.comment.slice(0, 500) : undefined;
          const res = runtime.alarms.ack(msg.alarm, auth.actor(principal, req.ip), comment);
          auth.record(principal, req.ip, 'ack', res.ok, msg.alarm, comment ?? res.error);
          send({ type: 'ackResult', id: msg.id, ...res });
          break;
        }
        case 'unsubscribe':
          if (Array.isArray(msg.tags)) for (const n of msg.tags) names.delete(n);
          break;
        case 'write': {
          if (typeof msg.id !== 'string' || typeof msg.tag !== 'string') {
            return send({ type: 'error', message: 'Invalid write' });
          }
          if (principal.session && !auth.sessions.valid(principal.session)) {
            return socket.close(4401, 'session ended');
          }
          const token = typeof msg.confirmToken === 'string' ? msg.confirmToken : undefined;
          const r = await auth.write(principal, req.ip, msg.tag, msg.value, token);
          send({ type: 'writeResult', id: msg.id, ...r.body });
          break;
        }
        default:
          send({ type: 'error', message: 'Unknown message type' });
      }
    });
    socket.on('close', () => {
      off();
      offAlarms?.();
      clearInterval(hb);
      if (timer) clearTimeout(timer);
    });
  });

  // Static WebUI (SPA)
  const webRoot = opts.webRoot ?? path.resolve(here, '../../web/dist');
  if (existsSync(path.join(webRoot, 'index.html'))) {
    await app.register(fastifyStatic, { root: webRoot, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws/')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  } else {
    app.get('/', async (_req, reply) =>
      reply
        .type('text/html')
        .send(
          '<!doctype html><meta charset="utf-8"><title>OpenSCADA</title><p>OpenSCADA server is running, but the WebUI is not built. Run <code>pnpm build</code>.</p>',
        ),
    );
  }

  return {
    app,
    runtime,
    writesEnabled,
    auth,
    scheme: tls ? 'https' : 'http',
    async listen() {
      const address = await app.listen({ host, port });
      runtime.start();
      const url = new URL(
        address.includes('://') ? address : `${tls ? 'https' : 'http'}://${address}`,
      );
      return { host, port: Number(url.port) || port };
    },
    async close() {
      metrics?.close();
      auth.close();
      await runtime.stop();
      await app.close();
    },
  };
}
