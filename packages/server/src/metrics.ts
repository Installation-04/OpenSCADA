import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AlarmPriority } from '@openscada/protocol';
import type { Runtime } from '@openscada/core';

const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
const labels = (l: Record<string, string>) => {
  const e = Object.entries(l);
  return e.length ? `{${e.map(([k, v]) => `${k}="${esc(v)}"`).join(',')}}` : '';
};

/** Prometheus text exposition (version 0.0.4) of the state of a running server. */
export class Metrics {
  private readonly writes = { ok: 0, refused: 0 };
  private readonly alarmEvents = new Map<string, number>();
  private readonly off: Array<() => void> = [];
  private readonly started = Date.now();

  constructor(
    private readonly runtime: Runtime,
    private readonly info: { version: string; project: string },
  ) {
    this.off.push(
      runtime.bus.on('write', (w) => {
        if (w.ok) this.writes.ok++;
        else this.writes.refused++;
      }),
      runtime.bus.on('alarm.event', (e) =>
        this.alarmEvents.set(e.event, (this.alarmEvents.get(e.event) ?? 0) + 1),
      ),
    );
  }

  close(): void {
    for (const f of this.off) f();
  }

  render(): string {
    const out: string[] = [];
    const metric = (
      name: string,
      help: string,
      type: 'gauge' | 'counter',
      rows: Array<[Record<string, string>, number]>,
    ) => {
      out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
      for (const [l, v] of rows) out.push(`${name}${labels(l)} ${Number.isFinite(v) ? v : 0}`);
    };
    const rt = this.runtime;

    metric('openscada_info', 'Server version and project name.', 'gauge', [
      [{ version: this.info.version, project: this.info.project }, 1],
    ]);
    metric('openscada_uptime_seconds', 'Seconds since the server started.', 'gauge', [
      [{}, Math.round((Date.now() - this.started) / 1000)],
    ]);

    const conns = rt.connections();
    metric(
      'openscada_connection_up',
      '1 when the connection to the device is up.',
      'gauge',
      conns.map((c) => [
        { connection: c.name, protocol: c.protocol },
        c.state === 'connected' ? 1 : 0,
      ]),
    );
    metric(
      'openscada_connection_reads_total',
      'Read cycles per connection.',
      'counter',
      conns.map((c) => [{ connection: c.name }, c.reads]),
    );
    metric(
      'openscada_connection_errors_total',
      'Failed reads or writes per connection.',
      'counter',
      conns.map((c) => [{ connection: c.name }, c.errors]),
    );
    metric(
      'openscada_connection_reconnects_total',
      'Reconnections per connection.',
      'counter',
      conns.map((c) => [{ connection: c.name }, c.reconnects]),
    );
    metric(
      'openscada_connection_latency_seconds',
      'Duration of the last read cycle.',
      'gauge',
      conns
        .filter((c) => c.lastLatencyMs !== undefined)
        .map((c) => [{ connection: c.name }, (c.lastLatencyMs as number) / 1000]),
    );

    const q = { good: 0, uncertain: 0, bad: 0 };
    for (const t of rt.registry.all())
      q[t.quality as keyof typeof q] = (q[t.quality as keyof typeof q] ?? 0) + 1;
    metric(
      'openscada_tags',
      'Tags by data quality.',
      'gauge',
      Object.entries(q).map(([quality, n]) => [{ quality }, n]),
    );

    const prios: AlarmPriority[] = ['critical', 'high', 'medium', 'low', 'advisory'];
    const active = rt.alarms.list();
    metric(
      'openscada_alarms_active',
      'Alarms not in the normal state, by priority.',
      'gauge',
      prios.map((p) => [{ priority: p }, active.filter((a) => a.priority === p).length]),
    );
    metric(
      'openscada_alarms_unacknowledged',
      'Alarms waiting for an acknowledgement, by priority.',
      'gauge',
      prios.map((p) => [
        { priority: p },
        active.filter(
          (a) => a.priority === p && (a.state === 'active_unack' || a.state === 'rtn_unack'),
        ).length,
      ]),
    );
    metric(
      'openscada_alarm_events_total',
      'Alarm journal events since start.',
      'counter',
      ['activate', 'ack', 'rtn', 'rtn_ack', 'escalate'].map((e) => [
        { event: e },
        this.alarmEvents.get(e) ?? 0,
      ]),
    );
    metric('openscada_writes_total', 'Tag writes since start.', 'counter', [
      [{ result: 'ok' }, this.writes.ok],
      [{ result: 'refused' }, this.writes.refused],
    ]);

    const integ = rt.integrationStatus();
    metric(
      'openscada_integration_up',
      '1 when the integration is running.',
      'gauge',
      integ.map((i) => [{ integration: i.name, type: i.type }, i.state === 'connected' ? 1 : 0]),
    );

    const mem = process.memoryUsage();
    metric(
      'openscada_process_resident_memory_bytes',
      'Resident memory of the server process.',
      'gauge',
      [[{}, mem.rss]],
    );
    metric('openscada_process_heap_used_bytes', 'Node.js heap in use.', 'gauge', [
      [{}, mem.heapUsed],
    ]);
    return `${out.join('\n')}\n`;
  }
}

export interface MetricsOptions {
  runtime: Runtime;
  tokenEnv: string | undefined;
  env: NodeJS.ProcessEnv;
  /** Authentication is off and the server listens on a loopback address only. */
  openLocal: boolean;
  info: { version: string; project: string };
}

/** Throws when the configuration would expose the metrics without protection. */
export function checkMetricsConfig(
  o: Pick<MetricsOptions, 'tokenEnv' | 'env' | 'openLocal'>,
): void {
  if (o.tokenEnv) {
    if (!o.env[o.tokenEnv])
      throw new Error(`server.metrics.tokenEnv: environment variable ${o.tokenEnv} is not set`);
    return;
  }
  if (!o.openLocal)
    throw new Error(
      'server.metrics needs tokenEnv (a bearer token from the environment) unless authentication is off and the server listens on a loopback address',
    );
}

export function registerMetrics(app: FastifyInstance, o: MetricsOptions): Metrics {
  checkMetricsConfig(o);
  const metrics = new Metrics(o.runtime, o.info);
  const token = o.tokenEnv ? Buffer.from(o.env[o.tokenEnv] as string) : undefined;
  app.get('/metrics', async (req, reply) => {
    if (token) {
      const given = Buffer.from((req.headers.authorization ?? '').replace(/^Bearer /i, ''));
      if (given.length !== token.length || !timingSafeEqual(given, token))
        return reply.code(401).header('WWW-Authenticate', 'Bearer').send('unauthorized\n');
    }
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/plain; version=0.0.4; charset=utf-8')
      .send(metrics.render());
  });
  return metrics;
}
