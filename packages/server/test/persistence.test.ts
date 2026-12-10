import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AlarmEvent,
  AlarmSnapshot,
  HistoryResponse,
  StorageStatus,
} from '@openscada/protocol';
import { createServer, type OpenScadaServer } from '../src/index.js';

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../e2e/fixture');
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-persist-'));
  cpSync(fixture, dir, { recursive: true });
  const proj = path.join(dir, 'openscada.yaml');
  writeFileSync(proj, readFileSync(proj, 'utf8') + 'storage: { driver: sqlite }\n');
  const tags = path.join(dir, 'tags', 'tags.yaml');
  writeFileSync(
    tags,
    readFileSync(tags, 'utf8').replace(
      'scan: 100ms,\n      range',
      'scan: 100ms,\n      history: true,\n      range',
    ),
  );
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));

async function boot(): Promise<{ srv: OpenScadaServer; base: string }> {
  const srv = await createServer({
    projectDir: dir,
    host: '127.0.0.1',
    port: 0,
    webRoot: '/nonexistent',
  });
  const { host, port } = await srv.listen();
  await settle();
  return { srv, base: `http://${host}:${port}` };
}
const json = async <T>(base: string, url: string) => (await (await fetch(base + url)).json()) as T;
const post = (base: string, url: string, body: unknown) =>
  fetch(base + url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('persistence across a restart', () => {
  let lastEventId = 0;

  it('records history, serves it, and reports storage status', async () => {
    const { srv, base } = await boot();
    try {
      const t0 = Date.now() - 1000;
      for (const v of [10, 20, 30]) {
        expect((await post(base, '/api/v1/write', { tag: 'Test/Level', value: v })).status).toBe(
          200,
        );
        await settle(250);
      }
      await settle(1300); // recorder flush period is 1 s
      const h = await json<HistoryResponse>(
        base,
        `/api/v1/history?tag=${encodeURIComponent('Test/Level')}&from=${t0}`,
      );
      const values = h.points.map((p) => p.v);
      expect(values).toEqual(expect.arrayContaining([10, 20, 30]));
      expect(h.bucketMs).toBe(0);

      const csv = await (
        await fetch(`${base}/api/v1/history?tag=${encodeURIComponent('Test/Level')}&format=csv`)
      ).text();
      expect(csv.split('\r\n')[0]).toBe('time,value,quality');

      const st = await json<StorageStatus>(base, '/api/v1/storage');
      expect(st).toMatchObject({ driver: 'sqlite', queued: 0, dropped: 0 });
      expect(st.historyRows).toBeGreaterThanOrEqual(3);

      const tags = await json<Array<{ name: string; history?: boolean }>>(base, '/api/v1/tags');
      expect(tags.find((t) => t.name === 'Test/Level')?.history).toBe(true);
      expect(tags.find((t) => t.name === 'Test/Flag')?.history).toBeUndefined();
      expect((await fetch(`${base}/api/v1/history?tag=Test/Flag`)).status).toBe(404);
      expect((await fetch(`${base}/api/v1/history?tag=Nope`)).status).toBe(404);
      expect(
        (await fetch(`${base}/api/v1/history?tag=${encodeURIComponent('Test/Level')}&from=9&to=3`))
          .status,
      ).toBe(400);
    } finally {
      await srv.close();
    }
  });

  it('keeps alarm state and the journal after a restart, without duplicating events', async () => {
    let b = await boot();
    try {
      await post(b.base, '/api/v1/write', { tag: 'Test/Level', value: 95 });
      await settle(300);
      const active = await json<AlarmSnapshot[]>(b.base, '/api/v1/alarms');
      expect(active.map((a) => [a.name, a.state]).sort()).toEqual([
        ['Test.Critical', 'active_unack'],
        ['Test.High', 'active_unack'],
      ]);
      await post(b.base, '/api/v1/alarm-ack', { alarm: 'Test.High', comment: 'seen' });
      await settle(100);
      lastEventId = Math.max(
        ...(await json<AlarmEvent[]>(b.base, '/api/v1/alarms/journal')).map((e) => e.id),
      );
    } finally {
      await b.srv.close();
    }

    // The simulator restarts at level 0, so both conditions have cleared while "down".
    b = await boot();
    try {
      await settle(600);
      const alarms = await json<AlarmSnapshot[]>(b.base, '/api/v1/alarms');
      // Test.High was acknowledged → back to normal; Test.Critical never was → waits for ack.
      expect(alarms.map((a) => [a.name, a.state])).toEqual([['Test.Critical', 'rtn_unack']]);
      const events = await json<AlarmEvent[]>(b.base, '/api/v1/alarms/journal');
      const ids = events.map((e) => e.id);
      expect(new Set(ids).size).toBe(ids.length);
      const high = events.filter((e) => e.alarm === 'Test.High').map((e) => e.event);
      expect(high).toEqual(['rtn', 'ack', 'activate']); // newest first, history preserved
      expect(events.find((e) => e.event === 'ack')).toMatchObject({ comment: 'seen' });
      expect(Math.max(...ids)).toBeGreaterThan(lastEventId);
      expect(
        events.filter((e) => e.event === 'activate' && e.alarm === 'Test.Critical'),
      ).toHaveLength(1);
    } finally {
      await b.srv.close();
    }
  });
});
