import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { ServerMessage } from '@openscada/protocol';
import { createServer, isLoopback, type OpenScadaServer } from '../src/index.js';

const demo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples/demo');

let srv: OpenScadaServer;
let base: string;
let wsUrl: string;

beforeAll(async () => {
  srv = await createServer({
    projectDir: demo,
    host: '127.0.0.1',
    port: 0,
    webRoot: '/nonexistent',
  });
  const { host, port } = await srv.listen();
  base = `http://${host}:${port}`;
  wsUrl = `ws://${host}:${port}/ws/v1`;
});
afterAll(() => srv.close());

function connect(): Promise<{
  ws: WebSocket;
  next: (pred: (m: ServerMessage) => boolean) => Promise<ServerMessage>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const queue: ServerMessage[] = [];
    const waiters: Array<{ pred: (m: ServerMessage) => boolean; res: (m: ServerMessage) => void }> =
      [];
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as ServerMessage;
      const i = waiters.findIndex((w) => w.pred(m));
      if (i >= 0) waiters.splice(i, 1)[0]!.res(m);
      else queue.push(m);
    });
    ws.on('error', reject);
    ws.on('open', () =>
      resolve({
        ws,
        next: (pred) =>
          new Promise((res) => {
            const i = queue.findIndex(pred);
            if (i >= 0) res(queue.splice(i, 1)[0]!);
            else waiters.push({ pred, res });
          }),
      }),
    );
  });
}

describe('REST', () => {
  it('serves health, info, tags, values, connections and screens', async () => {
    expect(await (await fetch(`${base}/healthz`)).json()).toEqual({ status: 'ok' });
    expect((await fetch(`${base}/readyz`)).status).toBe(200);
    const info = await (await fetch(`${base}/api/v1/info`)).json();
    expect(info).toMatchObject({ name: 'OpenSCADA', protocolVersion: 1, writesEnabled: true });
    const tags = (await (await fetch(`${base}/api/v1/tags`)).json()) as Array<{ name: string }>;
    expect(tags.map((t) => t.name)).toContain('Tank1/Level');
    const one = await fetch(`${base}/api/v1/values/Tank1/Level`);
    expect(one.status).toBe(200);
    expect((await fetch(`${base}/api/v1/values/Nope`)).status).toBe(404);
    const conns = (await (await fetch(`${base}/api/v1/connections`)).json()) as Array<{
      name: string;
    }>;
    expect(conns[0]!.name).toBe('sim');
    const screens = (await (await fetch(`${base}/api/v1/screens`)).json()) as Array<{
      name: string;
    }>;
    expect(screens[0]!.name).toBe('overview');
    expect((await fetch(`${base}/api/v1/screens/overview`)).status).toBe(200);
    expect((await fetch(`${base}/api/v1/screens/zzz`)).status).toBe(404);
  });

  it('sets security headers', async () => {
    const r = await fetch(`${base}/healthz`);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
  });

  it('validates and executes writes server-side', async () => {
    const post = (body: unknown) =>
      fetch(`${base}/api/v1/write`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    await new Promise((r) => setTimeout(r, 1200)); // let the simulator connect
    expect((await post({ tag: 'Tank1/Setpoint', value: 55 })).status).toBe(200);
    expect((await post({ tag: 'Tank1/Setpoint', value: 500 })).status).toBe(422); // above range
    expect((await post({ tag: 'Tank1/Level', value: 5 })).status).toBe(422); // read-only
    expect((await post({ tag: 'Tank1/Setpoint', value: 'x' })).status).toBe(422); // wrong type
    expect((await post({ tag: 'Tank1/Setpoint' })).status).toBe(400); // schema
    expect((await post({ tag: 'Tank1/Setpoint', value: 1, extra: true })).status).toBe(400);
    await new Promise((r) => setTimeout(r, 1200));
    const v = (await (await fetch(`${base}/api/v1/values/Tank1/Setpoint`)).json()) as {
      value: number;
    };
    expect(v.value).toBe(55);
  });
});

describe('WebSocket', () => {
  it('sends hello, a snapshot on subscribe, then batched updates', async () => {
    const { ws, next } = await connect();
    expect(await next((m) => m.type === 'hello')).toMatchObject({ protocolVersion: 1 });
    ws.send(JSON.stringify({ type: 'subscribe', tags: ['Conveyor1/Count', 'Missing'] }));
    const snap = (await next((m) => m.type === 'snapshot')) as Extract<
      ServerMessage,
      { type: 'snapshot' }
    >;
    expect(snap.tags.map((t) => t.name)).toEqual(['Conveyor1/Count']); // unknown tags ignored
    const upd = (await next((m) => m.type === 'update')) as Extract<
      ServerMessage,
      { type: 'update' }
    >;
    expect(upd.tags.every((t) => t.name === 'Conveyor1/Count')).toBe(true);
    ws.close();
  });

  it('accepts writes with a correlated result and rejects garbage', async () => {
    const { ws, next } = await connect();
    ws.send(JSON.stringify({ type: 'write', id: '1', tag: 'Tank1/Setpoint', value: 61 }));
    expect(await next((m) => m.type === 'writeResult')).toMatchObject({ id: '1', ok: true });
    ws.send(JSON.stringify({ type: 'write', id: '2', tag: 'Tank1/Setpoint', value: 1000 }));
    expect(await next((m) => m.type === 'writeResult' && m.id === '2')).toMatchObject({
      ok: false,
    });
    ws.send('not json');
    expect(await next((m) => m.type === 'error')).toMatchObject({ message: 'Invalid JSON' });
    ws.send(JSON.stringify({ type: 'bogus' }));
    expect(await next((m) => m.type === 'error')).toMatchObject({
      message: 'Unknown message type',
    });
    ws.close();
  });
});

describe('non-loopback binding', () => {
  it('refuses writes until authentication exists', async () => {
    const s = await createServer({
      projectDir: demo,
      host: '0.0.0.0',
      port: 0,
      webRoot: '/nonexistent',
    });
    const { port } = await s.listen();
    try {
      expect(s.writesEnabled).toBe(false);
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/write`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tag: 'Tank1/Setpoint', value: 1 }),
      });
      expect(r.status).toBe(403);
    } finally {
      await s.close();
    }
  });
  it('classifies loopback addresses', () => {
    expect(isLoopback('127.0.0.1')).toBe(true);
    expect(isLoopback('::1')).toBe(true);
    expect(isLoopback('0.0.0.0')).toBe(false);
    expect(isLoopback('192.168.1.5')).toBe(false);
  });
});
