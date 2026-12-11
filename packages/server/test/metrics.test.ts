import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../e2e/fixture');
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
});

/** `metrics` replaces the fixture's `server:` line; `extra` is appended. */
async function start(metrics: string | undefined, extra = '', env: Record<string, string> = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-metrics-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(fixture, dir, { recursive: true });
  const proj = path.join(dir, 'openscada.yaml');
  const text = readFileSync(proj, 'utf8').replace(
    /^server:.*$/m,
    `server: { host: 127.0.0.1, port: 8080${metrics !== undefined ? `, metrics: ${metrics}` : ''} }`,
  );
  writeFileSync(proj, text + extra);
  const srv = await createServer({
    projectDir: dir,
    host: '127.0.0.1',
    port: 0,
    webRoot: '/nonexistent',
    env,
  });
  cleanup.unshift(() => srv.close());
  const a = await srv.listen();
  return `http://${a.host}:${a.port}`;
}

const value = (text: string, series: string) => {
  const line = text.split('\n').find((l) => l.startsWith(`${series} `));
  return line === undefined ? undefined : Number(line.slice(series.length + 1));
};

describe('Prometheus metrics', () => {
  it('is off unless configured', async () => {
    const base = await start(undefined);
    expect((await fetch(`${base}/metrics`)).status).toBe(404);
  });

  it('serves the exposition format without a token on a loopback server with authentication off', async () => {
    const base = await start('{}');
    const res = await fetch(`${base}/metrics`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain; version=0.0.4');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    // every metric has HELP and TYPE, and every line is HELP, TYPE or a sample
    for (const l of text.trimEnd().split('\n'))
      expect(l, l).toMatch(
        /^(# HELP \w+ .+|# TYPE \w+ (gauge|counter)|\w+(\{[^}]*\})? -?\d+(\.\d+)?(e[+-]?\d+)?)$/,
      );
    expect(text).toMatch(
      /^openscada_info\{version="[^"]+",project="E2E and integration fixture"\} 1$/m,
    );
    expect(value(text, 'openscada_connection_up{connection="sim",protocol="simulator"}')).toBe(1);
    expect(value(text, 'openscada_tags{quality="good"}')).toBeGreaterThan(0);
    expect(value(text, 'openscada_alarms_active{priority="high"}')).toBe(0);
  });

  it('counts alarms, alarm events and writes', async () => {
    const base = await start('{}');
    const write = (value: number) =>
      fetch(`${base}/api/v1/write`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tag: 'Test/Level', value }),
      });
    expect((await write(95)).status).toBe(200);
    expect((await write(-5000)).status).toBeGreaterThanOrEqual(400); // out of range: refused
    await new Promise((r) => setTimeout(r, 400));
    const text = await (await fetch(`${base}/metrics`)).text();
    expect(value(text, 'openscada_writes_total{result="ok"}')).toBe(1);
    expect(value(text, 'openscada_writes_total{result="refused"}')).toBeGreaterThanOrEqual(1);
    expect(value(text, 'openscada_alarm_events_total{event="activate"}')).toBeGreaterThanOrEqual(2);
    expect(value(text, 'openscada_alarms_active{priority="critical"}')).toBe(1);
    expect(value(text, 'openscada_alarms_unacknowledged{priority="high"}')).toBe(1);
  });

  it('with a token: refuses a missing or wrong token and accepts the right one', async () => {
    const base = await start('{ tokenEnv: PROM_TOKEN }', '', { PROM_TOKEN: 's3cret-token' });
    const bad = await fetch(`${base}/metrics`);
    expect(bad.status).toBe(401);
    expect(bad.headers.get('www-authenticate')).toBe('Bearer');
    expect(
      (await fetch(`${base}/metrics`, { headers: { authorization: 'Bearer wrong' } })).status,
    ).toBe(401);
    expect(
      (await fetch(`${base}/metrics`, { headers: { authorization: 'Bearer s3cret-token-longer' } }))
        .status,
    ).toBe(401);
    expect(
      (await fetch(`${base}/metrics`, { headers: { authorization: 'Bearer s3cret-token' } }))
        .status,
    ).toBe(200);
  });

  it('refuses to start without protection when authentication is on, or the token variable is missing', async () => {
    await expect(start('{}', 'auth: { mode: local }\n')).rejects.toThrow(/tokenEnv/);
    await expect(start('{ tokenEnv: PROM_TOKEN }')).rejects.toThrow(/PROM_TOKEN/);
  });

  it('works next to local authentication when a token is configured', async () => {
    const base = await start('{ tokenEnv: PROM_TOKEN }', 'auth: { mode: local }\n', {
      PROM_TOKEN: 'abc',
      OPENSCADA_ADMIN_PASSWORD: 'a long enough pass',
    });
    expect(
      (await fetch(`${base}/metrics`, { headers: { authorization: 'Bearer abc' } })).status,
    ).toBe(200);
    expect((await fetch(`${base}/api/v1/values`)).status).toBe(401); // the API still needs a login
  });

  it('can be disabled explicitly', async () => {
    const base = await start('{ enabled: false }');
    expect((await fetch(`${base}/metrics`)).status).toBe(404);
  });

  // Prometheus' own linter (docker image prom/prometheus); enabled by OPENSCADA_TEST_PROMTOOL=1
  it.skipIf(!process.env.OPENSCADA_TEST_PROMTOOL)(
    'passes promtool check metrics',
    async () => {
      const base = await start('{}');
      const text = await (await fetch(`${base}/metrics`)).text();
      const r = spawnSync(
        'docker',
        [
          'run',
          '--rm',
          '-i',
          '--entrypoint',
          'promtool',
          'prom/prometheus:latest',
          'check',
          'metrics',
        ],
        { input: text, encoding: 'utf8' },
      );
      // promtool prints nothing when the exposition is clean (docker may print pull progress on stderr)
      expect(r.stdout).toBe('');
      expect(r.status, r.stderr).toBe(0);
    },
    180_000,
  );
});
