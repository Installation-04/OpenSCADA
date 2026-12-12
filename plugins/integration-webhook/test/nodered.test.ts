import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { FakeTags, waitFor } from '../../integration-mqtt/test/fake.js';
import { WebhookExporter } from '../src/index.js';

// A real Node-RED (an independent HTTP-in endpoint). OPENSCADA_TEST_NODERED_DIR = a directory
// where `npm i node-red` was run.
const base = process.env['OPENSCADA_TEST_NODERED_DIR'];
const bin = base ? path.join(base, 'node_modules', '.bin', 'node-red') : '';
const run = base && existsSync(bin) ? describe : describe.skip;

const freePort = () =>
  new Promise<number>((res) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => res(p));
    });
  });

let proc: ChildProcess | undefined;
let dir = '';
afterAll(() => {
  proc?.kill('SIGTERM');
  if (dir) rmSync(dir, { recursive: true, force: true });
});

run('webhook against a real Node-RED (HTTP in -> file)', () => {
  it('delivers tag changes and alarm events that Node-RED parses as JSON', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-nr-'));
    const out = path.join(dir, 'received.log');
    writeFileSync(
      path.join(dir, 'flows.json'),
      JSON.stringify([
        { id: 'tab', type: 'tab', label: 'f' },
        {
          id: 'hin',
          type: 'http in',
          z: 'tab',
          url: '/openscada',
          method: 'post',
          wires: [['tostr', 'hres']],
        },
        {
          id: 'tostr',
          type: 'json',
          z: 'tab',
          action: 'str',
          property: 'payload',
          wires: [['fout']],
        },
        {
          id: 'fout',
          type: 'file',
          z: 'tab',
          filename: out,
          appendNewline: true,
          createDir: true,
          overwriteFile: 'false',
          encoding: 'none',
          wires: [[]],
        },
        { id: 'hres', type: 'http response', z: 'tab', statusCode: '200', wires: [] },
      ]),
    );
    const port = await freePort();
    let log = '';
    proc = spawn(bin, ['-u', dir, '-p', String(port), 'flows.json'], {
      cwd: base,
      env: { ...process.env, NODE_RED_ENABLE_PROJECTS: 'false' },
    });
    proc.stdout?.on('data', (d) => (log += d));
    proc.stderr?.on('data', (d) => (log += d));
    await waitFor(() => /Started flows/.test(log), 60000);

    const tags = new FakeTags();
    tags.add({ name: 'Tank/Level', type: 'float32', unit: 'm', groups: [] });
    const ctx = tags.context('nr');
    const listeners: Array<(e: object) => void> = [];
    (ctx as { alarms: unknown }).alarms = {
      onEvent: (cb: (e: object) => void) => (listeners.push(cb), () => undefined),
    };
    const ex = new WebhookExporter(
      ctx,
      {
        url: `http://127.0.0.1:${port}/openscada`,
        alarms: true,
        tokenEnv: 'T',
        hmacEnv: 'K',
        flushIntervalMs: 50,
      },
      { T: 'tok', K: 'key' },
    );
    await ex.start();
    tags.set('Tank/Level', 12.5);
    listeners.forEach((l) =>
      l({ id: 1, time: 1, alarm: 'Tank.High', event: 'activate', priority: 'high' }),
    );
    await waitFor(() => existsSync(out) && readFileSync(out, 'utf8').includes('Tank.High'), 20000);
    expect(ex.diagnostics()).toMatchObject({ state: 'connected', details: { failures: 0 } });
    await ex.stop();
    const lines = readFileSync(out, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const items = lines.flatMap((l) => l.items);
    expect(items).toContainEqual(
      expect.objectContaining({ type: 'tag', name: 'Tank/Level', value: 12.5, unit: 'm' }),
    );
    expect(items).toContainEqual(expect.objectContaining({ type: 'alarm', alarm: 'Tank.High' }));
  }, 120000);

  it('the example flow (examples/nodered) loads and answers 200', async () => {
    const d2 = mkdtempSync(path.join(os.tmpdir(), 'openscada-nr2-'));
    const flow = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../examples/nodered/nodered/flow.json',
    );
    writeFileSync(path.join(d2, 'flows.json'), readFileSync(flow));
    const port = await freePort();
    let log = '';
    const p = spawn(bin, ['-u', d2, '-p', String(port), 'flows.json'], { cwd: base });
    p.stdout?.on('data', (d) => (log += d));
    p.stderr?.on('data', (d) => (log += d));
    try {
      await waitFor(() => /Started flows/.test(log), 60000);
      const r = await fetch(`http://127.0.0.1:${port}/openscada`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: 'x', sent: 1, items: [] }),
      });
      expect(r.status).toBe(200);
      expect(log).not.toMatch(/\[error\]|Error:/);
    } finally {
      p.kill('SIGTERM');
      rmSync(d2, { recursive: true, force: true });
    }
  }, 120000);
});
