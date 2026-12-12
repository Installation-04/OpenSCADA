import { createHmac } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeTags, waitFor } from '../../integration-mqtt/test/fake.js';
import { WebhookExporter, type WebhookOptions } from '../src/index.js';

interface Req {
  headers: http.IncomingHttpHeaders;
  body: string;
}
let server: http.Server | undefined;
let exporter: WebhookExporter | undefined;
afterEach(async () => {
  await exporter?.stop();
  exporter = undefined;
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function mock(handler: (n: number) => number) {
  const reqs: Req[] = [];
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      reqs.push({ headers: req.headers, body });
      res.statusCode = handler(reqs.length);
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return { reqs, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook` };
}

function setup(url: string, extra: Partial<WebhookOptions> = {}) {
  const tags = new FakeTags();
  tags.add({ name: 'Level', type: 'float32', unit: 'm', groups: ['a'] });
  tags.add({ name: 'Other', type: 'float32', groups: ['b'] });
  const ctx = tags.context('hook');
  const alarmListeners: Array<(e: never) => void> = [];
  (ctx as { alarms: unknown }).alarms = {
    onEvent: (cb: (e: never) => void) => {
      alarmListeners.push(cb);
      return () => undefined;
    },
  };
  exporter = new WebhookExporter(
    ctx,
    { url, flushIntervalMs: 50, retryMs: 100, ...extra },
    { TOK: 'secret-token', KEY: 'hmac-key' },
  );
  return { tags, alarm: (e: object) => alarmListeners.forEach((l) => l(e as never)) };
}

describe('webhook exporter', () => {
  it('posts batches of selected tag changes as JSON with token and signature', async () => {
    const m = await mock(() => 200);
    const { tags } = setup(m.url, { include: ['group:a'], tokenEnv: 'TOK', hmacEnv: 'KEY' });
    await exporter!.start();
    tags.set('Level', 2);
    tags.set('Level', 3);
    tags.set('Other', 9);
    await waitFor(() => m.reqs.length > 0);
    const r = m.reqs[0]!;
    const j = JSON.parse(r.body) as { source: string; items: Array<Record<string, unknown>> };
    expect(j.source).toBe('hook');
    expect(j.items.map((i) => [i.type, i.name, i.value, i.unit])).toEqual([
      ['tag', 'Level', 2, 'm'],
      ['tag', 'Level', 3, 'm'],
    ]);
    expect(r.headers.authorization).toBe('Bearer secret-token');
    expect(r.headers['x-openscada-signature']).toBe(
      'sha256=' + createHmac('sha256', 'hmac-key').update(r.body).digest('hex'),
    );
    await waitFor(() => (exporter!.diagnostics().details as { sent: number }).sent === 2);
  });
  it('can use a custom header and send alarm events only', async () => {
    const m = await mock(() => 200);
    const { tags, alarm } = setup(m.url, {
      tags: false,
      alarms: true,
      tokenEnv: 'TOK',
      tokenHeader: 'X-Api-Key',
    });
    await exporter!.start();
    tags.set('Level', 2);
    alarm({ id: 1, time: 1, alarm: 'Tank.High', event: 'activate', priority: 'high' });
    await waitFor(() => m.reqs.length > 0);
    const j = JSON.parse(m.reqs[0]!.body) as { items: Array<Record<string, unknown>> };
    expect(j.items).toHaveLength(1);
    expect(j.items[0]).toMatchObject({ type: 'alarm', alarm: 'Tank.High', event: 'activate' });
    expect(m.reqs[0]!.headers['x-api-key']).toBe('secret-token');
    expect(m.reqs[0]!.headers.authorization).toBeUndefined();
  });
  it('keeps data and retries while the endpoint fails, then delivers', async () => {
    const m = await mock((n) => (n <= 2 ? 503 : 200));
    const { tags } = setup(m.url);
    await exporter!.start();
    tags.set('Level', 5);
    await waitFor(() => m.reqs.length >= 3, 5000);
    expect(JSON.parse(m.reqs[2]!.body).items[0].value).toBe(5);
    expect(exporter!.diagnostics().details).toMatchObject({ dropped: 0, failures: 2 });
  });
  it('drops a batch refused for good and never leaks the secrets', async () => {
    const m = await mock(() => 401);
    const { tags } = setup(m.url, { tokenEnv: 'TOK', hmacEnv: 'KEY' });
    await exporter!.start();
    tags.set('Level', 5);
    await waitFor(() => exporter!.diagnostics().state === 'error');
    const d = exporter!.diagnostics().details as { dropped: number; lastError: string };
    expect(d.dropped).toBeGreaterThan(0);
    expect(d.lastError).toContain('HTTP 401');
    expect(JSON.stringify(d)).not.toMatch(/secret-token|hmac-key/);
  });
  it('bounds the queue while the endpoint is unreachable', async () => {
    const { tags } = setup('http://127.0.0.1:1/hook', { maxQueue: 100, retryMs: 60_000 });
    await exporter!.start();
    for (let i = 0; i < 250; i++) tags.set('Level', i);
    const d = exporter!.diagnostics().details as { queued: number; dropped: number };
    expect(d.queued).toBeLessThanOrEqual(100);
    expect(d.dropped).toBeGreaterThanOrEqual(150);
  });
  it('refuses to start when a secret variable is missing', async () => {
    const {} = setup('http://127.0.0.1:1/hook', { tokenEnv: 'NOPE' });
    await expect(exporter!.start()).rejects.toThrow(/NOPE/);
  });
});
