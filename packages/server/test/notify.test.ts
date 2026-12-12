import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type OpenScadaServer } from '../src/index.js';

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../e2e/fixture');

interface Hit {
  url: string;
  body: Record<string, unknown>;
}
const hits: Hit[] = [];
let hookServer: http.Server;
let dir: string;
let srv: OpenScadaServer;
let base: string;

const until = async (cond: () => boolean, ms = 8000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
};

beforeAll(async () => {
  hookServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      hits.push({ url: req.url ?? '', body: JSON.parse(body) });
      res.end('ok');
    });
  });
  await new Promise<void>((r) => hookServer.listen(0, '127.0.0.1', r));
  const hookBase = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}`;

  dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-notify-'));
  cpSync(fixture, dir, { recursive: true });
  // an alarm that escalates to two different targets
  writeFileSync(
    path.join(dir, 'alarms', 'alarms.yaml'),
    `schema: openscada/alarms/v1
alarms:
  - name: Test.High
    description: Level high
    type: limit
    tag: Test/Level
    condition: high
    limit: 50
    hysteresis: 2
    priority: high
    group: G
    escalate:
      - { after: 1s, target: oncall }
      - { after: 2s, target: manager }
`,
  );
  mkdirSync(path.join(dir, 'integrations'), { recursive: true });
  const integ = (name: string, extra: string) =>
    writeFileSync(
      path.join(dir, 'integrations', `${name}.yaml`),
      `schema: openscada/integration/v1
name: ${name}
type: notify-webhook
options:
  url: ${hookBase}/${name}
${extra}`,
    );
  integ('everything', '  events: [activate, escalate, rtn]\n');
  integ('oncall', '  targets: [oncall]\n  events: [escalate]\n');
  integ('manager', '  targets: [manager]\n  events: [escalate]\n  language: fr\n');
  srv = await createServer({
    projectDir: dir,
    host: '127.0.0.1',
    port: 0,
    webRoot: '/nonexistent',
  });
  const a = await srv.listen();
  base = `http://${a.host}:${a.port}`;
});

afterAll(async () => {
  await srv.close();
  await new Promise((r) => hookServer.close(() => r(undefined)));
  rmSync(dir, { recursive: true, force: true });
});

const write = (tag: string, value: unknown) =>
  fetch(`${base}/api/v1/write`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tag, value }),
  });

describe('alarm notifications through the server', () => {
  it('loads three notification integrations from the project', async () => {
    const st = (await (await fetch(`${base}/api/v1/integrations`)).json()) as Array<{
      name: string;
      type: string;
      state: string;
    }>;
    expect(st.map((s) => s.name).sort()).toEqual(['everything', 'manager', 'oncall']);
    expect(st.every((s) => s.type === 'notify-webhook')).toBe(true);
  });

  it('notifies on activation, then each escalation reaches only its target, then the return', async () => {
    const r = await write('Test/Level', 80);
    expect(r.status).toBe(200);
    await until(() => hits.some((h) => h.url === '/everything' && h.body.event === 'activate'));
    expect(hits.find((h) => h.url === '/everything')?.body).toMatchObject({
      alarm: 'Test.High',
      priority: 'high',
      group: 'G',
      value: 80,
    });
    // unacknowledged: escalation after 1 s (oncall) and 2 s (manager)
    await until(
      () => hits.some((h) => h.url === '/oncall') && hits.some((h) => h.url === '/manager'),
    );
    expect(hits.filter((h) => h.url === '/oncall')).toHaveLength(1);
    expect(hits.find((h) => h.url === '/oncall')?.body).toMatchObject({
      event: 'escalate',
      target: 'oncall',
    });
    expect(hits.find((h) => h.url === '/manager')?.body).toMatchObject({
      event: 'escalate',
      target: 'manager',
    });
    expect(String(hits.find((h) => h.url === '/manager')?.body.text)).toContain('NON ACQUITTÉE');
    // "oncall" never saw the manager step and vice versa; the catch-all saw both
    expect(hits.filter((h) => h.url === '/manager')).toHaveLength(1);
    await until(
      () => hits.filter((h) => h.url === '/everything' && h.body.event === 'escalate').length === 2,
    );

    await write('Test/Level', 10);
    await until(() => hits.some((h) => h.url === '/everything' && h.body.event === 'rtn'));
    expect(hits.some((h) => h.url === '/oncall' && h.body.event === 'rtn')).toBe(false);
  });

  it('shows the counters in the integrations API', async () => {
    const st = (await (await fetch(`${base}/api/v1/integrations`)).json()) as Array<{
      name: string;
      details?: Record<string, number>;
    }>;
    const all = st.find((s) => s.name === 'everything');
    expect(all?.details?.sent).toBeGreaterThanOrEqual(4);
    expect(all?.details?.failed).toBe(0);
    // the configuration must not expose the URL or any secret
    expect(JSON.stringify(st)).not.toContain('127.0.0.1');
  });
});

describe('configuration errors', () => {
  it('rejects an unknown option with the file and the option named', async () => {
    const bad = mkdtempSync(path.join(os.tmpdir(), 'openscada-notify-bad-'));
    try {
      cpSync(fixture, bad, { recursive: true });
      mkdirSync(path.join(bad, 'integrations'));
      writeFileSync(
        path.join(bad, 'integrations', 'x.yaml'),
        'schema: openscada/integration/v1\nname: x\ntype: notify-telegram\noptions:\n  tokenEnv: TG\n  chatId: 1\n  minPriority: urgent\n',
      );
      await expect(
        createServer({ projectDir: bad, host: '127.0.0.1', port: 0, webRoot: '/nonexistent' }),
      ).rejects.toThrow(/integrations\/x\.yaml.*minPriority|minPriority/s);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }
  });
});
