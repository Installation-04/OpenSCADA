import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AlarmSnapshot, ServerMessage } from '@openscada/protocol';
import { createServer, type OpenScadaServer } from '../src/index.js';

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../e2e/fixture');

let srv: OpenScadaServer;
let base: string;
let wsUrl: string;

beforeAll(async () => {
  srv = await createServer({
    projectDir: fixture,
    host: '127.0.0.1',
    port: 0,
    webRoot: '/nonexistent',
  });
  const { host, port } = await srv.listen();
  base = `http://${host}:${port}`;
  wsUrl = `ws://${host}:${port}/ws/v1`;
  await new Promise((r) => setTimeout(r, 400)); // let the simulator connect
});
afterAll(() => srv.close());

const post = (url: string, body?: unknown) =>
  fetch(`${base}${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const write = (tag: string, value: unknown) => post('/api/v1/write', { tag, value });
const alarms = async (all = false) =>
  (await (await fetch(`${base}/api/v1/alarms${all ? '?all=true' : ''}`)).json()) as AlarmSnapshot[];
const settle = () => new Promise((r) => setTimeout(r, 350));

describe('alarms over REST', () => {
  it('lists configured alarms and shows tag metadata for calculated tags', async () => {
    expect(await alarms()).toEqual([]);
    expect((await alarms(true)).map((a) => a.name).sort()).toEqual([
      'Test.Critical',
      'Test.Flag',
      'Test.High',
    ]);
    const tags = (await (await fetch(`${base}/api/v1/tags`)).json()) as Array<{
      name: string;
      calculated?: boolean;
    }>;
    expect(tags.find((t) => t.name === 'Test/Double')).toMatchObject({ calculated: true });
  });

  it('activates, acknowledges and clears alarms, keeping a journal', async () => {
    expect((await write('Test/Level', 60)).status).toBe(200);
    await settle();
    expect(await alarms()).toMatchObject([
      { name: 'Test.High', state: 'active_unack', firstOut: true, value: 60 },
    ]);
    // calculated tag follows
    expect(
      ((await (await fetch(`${base}/api/v1/values/Test/Double`)).json()) as { value: number })
        .value,
    ).toBe(120);

    expect((await write('Test/Level', 95)).status).toBe(200);
    await settle();
    const both = await alarms();
    expect(both.map((a) => a.name)).toEqual(['Test.Critical', 'Test.High']); // critical first
    expect(both[0]).toMatchObject({ firstOut: false });

    expect(
      (await post('/api/v1/alarm-ack', { alarm: 'Test.Critical', comment: 'looking' })).status,
    ).toBe(200);
    expect((await post('/api/v1/alarm-ack', { alarm: 'Test.Critical' })).status).toBe(422); // already acked
    expect((await post('/api/v1/alarm-ack', { alarm: 'Nope' })).status).toBe(422);
    expect((await post('/api/v1/alarm-ack', {})).status).toBe(400);
    expect(await (await post('/api/v1/alarm-ack-all', {})).json()).toMatchObject({
      ok: true,
      acknowledged: 1,
    });

    expect((await write('Test/Level', 0)).status).toBe(200);
    await settle();
    expect(await alarms()).toEqual([]); // all were acknowledged, so all returned to normal

    const journal = (await (await fetch(`${base}/api/v1/alarms/journal`)).json()) as Array<{
      event: string;
      alarm: string;
      user?: string;
      comment?: string;
    }>;
    expect(
      journal
        .filter((e) => e.event === 'activate')
        .map((e) => e.alarm)
        .sort(),
    ).toEqual(['Test.Critical', 'Test.High']);
    const ack = journal.find((e) => e.event === 'ack' && e.alarm === 'Test.Critical');
    expect(ack).toMatchObject({ comment: 'looking' });
    expect(ack!.user).toMatch(/^anonymous@/);
  });

  it('exports the journal as CSV and validates its query', async () => {
    const r = await fetch(`${base}/api/v1/alarms/journal?format=csv&alarm=Test.High`);
    expect(r.headers.get('content-type')).toContain('text/csv');
    expect(r.headers.get('content-disposition')).toContain('alarm-journal.csv');
    const lines = (await r.text()).trim().split('\r\n');
    expect(lines[0]).toMatch(/^time,alarm,event/);
    expect(lines.slice(1).every((l) => l.includes(',Test.High,'))).toBe(true);
    expect((await fetch(`${base}/api/v1/alarms/journal?from=garbage`)).status).toBe(400);
    expect((await fetch(`${base}/api/v1/alarms/journal?limit=0`)).status).toBe(400);
    expect(
      (
        (await (
          await fetch(`${base}/api/v1/alarms/journal?from=${Date.now() + 100000}`)
        ).json()) as unknown[]
      ).length,
    ).toBe(0);
  });

  it('does not require acknowledgement for ackRequired=false alarms', async () => {
    await write('Test/Flag', true);
    await settle();
    expect((await alarms()).find((a) => a.name === 'Test.Flag')).toMatchObject({
      state: 'active_ack',
    });
    await write('Test/Flag', false);
    await settle();
    expect((await alarms()).find((a) => a.name === 'Test.Flag')).toBeUndefined();
  });
});

describe('alarms over WebSocket', () => {
  it('sends a snapshot, live updates and handles acknowledgements', async () => {
    const msgs: ServerMessage[] = [];
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((r) => ws.on('open', () => r()));
    ws.on('message', (d) => msgs.push(JSON.parse(d.toString()) as ServerMessage));
    const waitFor = async (pred: (m: ServerMessage) => boolean) => {
      for (let i = 0; i < 40; i++) {
        const m = msgs.find(pred);
        if (m) return m;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('timeout waiting for message');
    };
    ws.send(JSON.stringify({ type: 'subscribeAlarms' }));
    expect(await waitFor((m) => m.type === 'alarmSnapshot')).toMatchObject({ alarms: [] });

    await write('Test/Level', 70);
    const upd = (await waitFor(
      (m) => m.type === 'alarmUpdate' && m.alarm.name === 'Test.High',
    )) as Extract<ServerMessage, { type: 'alarmUpdate' }>;
    expect(upd.alarm.state).toBe('active_unack');

    ws.send(JSON.stringify({ type: 'ackAlarm', id: 'a1', alarm: 'Test.High' }));
    expect(await waitFor((m) => m.type === 'ackResult' && m.id === 'a1')).toMatchObject({
      ok: true,
    });
    await waitFor((m) => m.type === 'alarmUpdate' && m.alarm.state === 'active_ack');
    ws.send(JSON.stringify({ type: 'ackAlarm', id: 'a2', alarm: 'Test.High' }));
    expect(await waitFor((m) => m.type === 'ackResult' && m.id === 'a2')).toMatchObject({
      ok: false,
    });
    ws.close();
    await write('Test/Level', 0);
    await settle();
    srv.runtime.alarms.ackAll('test');
  });
});

describe('alarm acknowledgement is refused on non-loopback binds', () => {
  it('returns 403 until authentication exists', async () => {
    const s = await createServer({
      projectDir: fixture,
      host: '0.0.0.0',
      port: 0,
      webRoot: '/nonexistent',
    });
    const { port } = await s.listen();
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/alarm-ack`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ alarm: 'Test.High' }),
      });
      expect(r.status).toBe(403);
      expect(
        (
          await fetch(`http://127.0.0.1:${port}/api/v1/alarm-ack-all`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
        ).status,
      ).toBe(403);
    } finally {
      await s.close();
    }
  });
});
