import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createServer } from '../src/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ex = path.join(root, 'examples/grafana');
const cleanup: Array<() => Promise<void> | void> = [];
afterAll(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

const metricNames = (expr: string) => [...expr.matchAll(/\bopenscada_[a-z_]+/g)].map((m) => m[0]);

describe('Grafana / Prometheus example', () => {
  const dash = JSON.parse(readFileSync(path.join(ex, 'grafana/dashboards/openscada.json'), 'utf8'));
  const rules = parse(readFileSync(path.join(ex, 'alerts.yml'), 'utf8'));

  it('only queries series that /metrics really exposes', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-graf-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    cpSync(path.join(root, 'e2e/fixture'), dir, { recursive: true });
    const proj = path.join(dir, 'openscada.yaml');
    writeFileSync(
      proj,
      readFileSync(proj, 'utf8').replace(
        /^server:.*$/m,
        'server: { host: 127.0.0.1, port: 8080, metrics: {} }',
      ),
    );
    const srv = await createServer({
      projectDir: dir,
      host: '127.0.0.1',
      port: 0,
      webRoot: '/nonexistent',
    });
    cleanup.push(() => srv.close());
    const a = await srv.listen();
    const text = await (await fetch(`http://${a.host}:${a.port}/metrics`)).text();
    const exposed = new Set([...text.matchAll(/^# TYPE (\w+) /gm)].map((m) => m[1]));
    const used = new Set<string>();
    for (const p of dash.panels)
      for (const t of p.targets) metricNames(t.expr).forEach((n) => used.add(n));
    for (const g of rules.groups)
      for (const r of g.rules) metricNames(r.expr).forEach((n) => used.add(n));
    expect(used.size).toBeGreaterThan(8);
    for (const n of used) expect(exposed.has(n), n).toBe(true);
  });

  it('has unique panel ids, a datasource uid that matches the provisioning', () => {
    const ids = dash.panels.map((p: { id: number }) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    const ds = parse(
      readFileSync(path.join(ex, 'grafana/provisioning/datasources/prometheus.yml'), 'utf8'),
    );
    for (const p of dash.panels) expect(p.datasource.uid).toBe(ds.datasources[0].uid);
  });

  // Prometheus' own checker (docker image prom/prometheus); enabled by OPENSCADA_TEST_PROMTOOL=1
  it.skipIf(!process.env['OPENSCADA_TEST_PROMTOOL'])(
    'passes promtool check rules',
    () => {
      const r = spawnSync(
        'docker',
        [
          'run',
          '--rm',
          '-v',
          `${ex}:/c:ro`,
          '--entrypoint',
          'promtool',
          'prom/prometheus:latest',
          'check',
          'rules',
          '/c/alerts.yml',
        ],
        { encoding: 'utf8' },
      );
      expect(r.status, r.stdout + r.stderr).toBe(0);
    },
    180_000,
  );
});
