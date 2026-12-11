import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { IntegrationTagState } from '@openscada/plugin-api';
import { FakeTags, waitFor } from '../../integration-mqtt/test/fake.js';
import { InfluxExporter, toLine, type InfluxOptions } from '../src/index.js';

const st = (over: Partial<IntegrationTagState> = {}): IntegrationTagState => ({
  name: 'Tank1/Level',
  value: 47.5,
  quality: 'good',
  timestamp: 1_700_000_000_000,
  ...over,
});

describe('line protocol', () => {
  it('writes numbers, booleans, text and quality', () => {
    expect(toLine('openscada', st(), { unit: '%' })).toBe(
      'openscada,tag=Tank1/Level,unit=% value=47.5,q=0i 1700000000000',
    );
    expect(toLine('m', st({ value: true }), undefined)).toBe(
      'm,tag=Tank1/Level value=1,q=0i 1700000000000',
    );
    expect(toLine('m', st({ value: 'a "b" \\ c\nd' }), undefined)).toBe(
      'm,tag=Tank1/Level text="a \\"b\\" \\\\ c d",q=0i 1700000000000',
    );
  });
  it('bad and stale samples carry only the quality; non-finite numbers have no value', () => {
    expect(toLine('m', st({ value: null, quality: 'bad' }), undefined)).toBe(
      'm,tag=Tank1/Level q=2i 1700000000000',
    );
    expect(toLine('m', st({ quality: 'stale' }), undefined)).toContain(' q=3i ');
    expect(toLine('m', st({ value: NaN }), undefined)).toBe('m,tag=Tank1/Level q=0i 1700000000000');
  });
  it('escapes commas, spaces and equal signs in names', () => {
    expect(toLine('my m', st({ name: 'a b,c=d' }), { unit: 'm s' })).toContain(
      'my\\ m,tag=a\\ b\\,c\\=d,unit=m\\ s ',
    );
  });
});

interface Req {
  url: URL;
  auth: string | undefined;
  body: string;
}
let server: http.Server | undefined;
let exporter: InfluxExporter | undefined;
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
      reqs.push({
        url: new URL(req.url!, 'http://x'),
        auth: req.headers.authorization,
        body,
      });
      res.statusCode = handler(reqs.length);
      res.end(res.statusCode >= 400 ? '{"message":"nope"}' : '');
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return { reqs, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function setup(url: string, extra: Partial<InfluxOptions> = {}) {
  const tags = new FakeTags();
  tags.add({ name: 'Level', type: 'float32', unit: 'm', groups: ['a'] });
  tags.add({ name: 'Other', type: 'float32', groups: ['b'] });
  tags.set('Level', 1);
  tags.set('Other', 2);
  exporter = new InfluxExporter(
    tags.context('influx'),
    { url, org: 'o', bucket: 'b', tokenEnv: 'TOK', flushIntervalMs: 50, retryMs: 100, ...extra },
    { TOK: 'secret-token' },
  );
  return tags;
}

describe('influxdb exporter', () => {
  it('batches changes of selected tags to /api/v2/write with the token and ms precision', async () => {
    const m = await mock(() => 204);
    const tags = setup(m.url, { include: ['group:a'] });
    await exporter!.start();
    tags.set('Level', 2);
    tags.set('Level', 3);
    tags.set('Other', 9);
    await waitFor(() => m.reqs.length > 0);
    const r = m.reqs[0]!;
    expect(r.url.pathname).toBe('/api/v2/write');
    expect(Object.fromEntries(r.url.searchParams)).toEqual({
      org: 'o',
      bucket: 'b',
      precision: 'ms',
    });
    expect(r.auth).toBe('Token secret-token');
    const lines = r.body.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^openscada,tag=Level,unit=m value=2,q=0i \d+$/);
    expect(r.body).not.toContain('Other');
    // the exporter counts a batch as written once the response arrives, a moment after the server saw it
    await waitFor(() => (exporter!.diagnostics().details as { written: number }).written === 2);
    expect(exporter!.diagnostics()).toMatchObject({ state: 'connected', details: { written: 2 } });
  });

  it('keeps data and retries while the server fails, then delivers in order', async () => {
    const m = await mock((n) => (n <= 2 ? 503 : 204));
    const tags = setup(m.url);
    await exporter!.start();
    tags.set('Level', 5);
    await waitFor(() => m.reqs.length >= 3, 5000);
    expect(m.reqs[2]!.body).toContain('value=5');
    expect(exporter!.diagnostics().details).toMatchObject({ written: 1, dropped: 0 });
    expect((exporter!.diagnostics().details as { failures: number }).failures).toBe(2);
  });

  it('drops a batch the server refuses for good (bad token) and reports the error', async () => {
    const m = await mock(() => 401);
    const tags = setup(m.url);
    await exporter!.start();
    tags.set('Level', 5);
    await waitFor(() => exporter!.diagnostics().state === 'error');
    const d = exporter!.diagnostics().details as { dropped: number; lastError: string };
    expect(d.dropped).toBeGreaterThan(0);
    expect(d.lastError).toContain('HTTP 401');
    expect(JSON.stringify(d)).not.toContain('secret-token');
  });

  it('bounds the queue while InfluxDB is unreachable', async () => {
    const tags = setup('http://127.0.0.1:1', { maxQueue: 100, retryMs: 60_000 });
    await exporter!.start();
    for (let i = 0; i < 250; i++) tags.set('Level', i);
    const d = exporter!.diagnostics().details as { queued: number; dropped: number };
    expect(d.queued).toBeLessThanOrEqual(100);
    expect(d.dropped).toBeGreaterThanOrEqual(150);
  });

  it('refuses to start without its token variable', async () => {
    const tags = new FakeTags();
    const e = new InfluxExporter(
      tags.context(),
      { url: 'http://127.0.0.1:1', org: 'o', bucket: 'b', tokenEnv: 'NOPE' },
      {},
    );
    await expect(e.start()).rejects.toThrow(/NOPE/);
  });
});

const URL_ = process.env['OPENSCADA_TEST_INFLUX_URL'];
const TOKEN = process.env['OPENSCADA_TEST_INFLUX_TOKEN'];
describe.skipIf(!URL_ || !TOKEN)('real InfluxDB 2', () => {
  it('writes samples that a Flux query returns', async () => {
    const tags = new FakeTags();
    tags.add({ name: 'Real/Level', type: 'float32', unit: 'm' });
    tags.add({ name: 'Real/Run', type: 'bool' });
    tags.set('Real/Level', 1.25);
    tags.set('Real/Run', true);
    const meas = `t${Date.now()}`;
    const e = new InfluxExporter(
      tags.context('i'),
      {
        url: URL_!,
        org: 'org',
        bucket: 'bucket',
        tokenEnv: 'TOK',
        flushIntervalMs: 50,
        measurement: meas,
      },
      { TOK: TOKEN },
    );
    await e.start();
    tags.set('Real/Level', 2.5);
    tags.set('Real/Run', false);
    await waitFor(() => (e.diagnostics().details as { written: number }).written >= 2, 8000);
    await e.stop();
    const res = await fetch(`${URL_}/api/v2/query?org=org`, {
      method: 'POST',
      headers: {
        Authorization: `Token ${TOKEN}`,
        'Content-Type': 'application/vnd.flux',
        Accept: 'application/csv',
      },
      body: `from(bucket:"bucket") |> range(start: -1h) |> filter(fn: (r) => r._measurement == "${meas}" and r._field == "value")`,
    });
    const csv = await res.text();
    expect(csv).toContain('Real/Level');
    expect(csv).toContain('2.5');
    expect(csv).toContain('Real/Run');
    expect(csv).toContain('Real/Level,m'); // the unit tag
  });
});
