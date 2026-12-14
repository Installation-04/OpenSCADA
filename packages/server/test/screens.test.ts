import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Screen } from '@openscada/protocol';
import { createServer, type OpenScadaServer } from '../src/index.js';

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../e2e/fixture');
let dir: string;
let srv: OpenScadaServer;
let base: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-screens-'));
  cpSync(fixture, dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'screens', 'yamlscreen.yaml'),
    'schema: openscada/screen/v1\nname: yamlscreen\nwidth: 400\nheight: 300\nwidgets: []\n',
  );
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
  rmSync(dir, { recursive: true, force: true });
});

const put = (name: string, body: unknown) =>
  fetch(`${base}/api/v1/screens/${name}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const screen = (over: Partial<Screen> = {}): Screen => ({
  schema: 'openscada/screen/v1',
  name: 'edited',
  title: 'Edited',
  width: 800,
  height: 600,
  widgets: [{ id: 'v1', type: 'value', x: 10, y: 10, w: 200, h: 60, props: { tag: 'Test/Level' } }],
  ...over,
});

describe('screen editor API', () => {
  it('creates a screen: file on disk, listed, readable', async () => {
    const r = await put('edited', screen());
    expect(r.status).toBe(200);
    const file = path.join(dir, 'screens', 'edited.json');
    expect(JSON.parse(readFileSync(file, 'utf8')).widgets).toHaveLength(1);
    const list = (await (await fetch(`${base}/api/v1/screens`)).json()) as Array<{ name: string }>;
    expect(list.map((s) => s.name)).toContain('edited');
    const got = (await (await fetch(`${base}/api/v1/screens/edited`)).json()) as Screen;
    expect(got.widgets[0]?.id).toBe('v1');
  });

  it('updates an existing screen in place (same file)', async () => {
    const r = await put('main', screen({ name: 'main', widgets: [] }));
    expect(r.status).toBe(200);
    const file = path.join(dir, 'screens', 'main.json');
    expect(JSON.parse(readFileSync(file, 'utf8')).widgets).toEqual([]);
    const got = (await (await fetch(`${base}/api/v1/screens/main`)).json()) as Screen;
    expect(got.widgets).toEqual([]);
  });

  it('leaves no temp file behind', () => {
    const left = ['edited', 'main'].flatMap((n) =>
      existsSync(path.join(dir, 'screens', `${n}.json.${process.pid}.tmp`)) ? [n] : [],
    );
    expect(left).toEqual([]);
  });

  it('is reloadable by the config loader (saved file is valid)', async () => {
    const { loadProject } = await import('@openscada/core');
    const p = loadProject(dir, {});
    expect(p.screens.map((s) => s.name)).toContain('edited');
  });

  it('rejects invalid screens with readable errors and writes nothing', async () => {
    const bad = screen({
      name: 'bad',
      widgets: [
        { id: 'a', type: 'value', x: 0, y: 0, w: 0, h: 10, props: {} },
        { id: 'a', type: 'value', x: 0, y: 0, w: 10, h: 10, props: { tag: 'Nope/Tag' } },
      ],
    });
    const r = await put('bad', bad);
    expect(r.status).toBe(422);
    const body = (await r.json()) as { errors: string[] };
    expect(body.errors.join('\n')).toMatch(/\/widgets\/0\/w/);
    expect(existsSync(path.join(dir, 'screens', 'bad.json'))).toBe(false);

    const r2 = await put(
      'bad',
      screen({ name: 'bad', widgets: [bad.widgets[1]!, bad.widgets[1]!] }),
    );
    const e2 = ((await r2.json()) as { errors: string[] }).errors.join('\n');
    expect(e2).toMatch(/duplicate widget id "a"/);
    expect(e2).toMatch(/unknown tag "Nope\/Tag"/);
  });

  it('rejects name mismatch, unsafe names, unknown properties and YAML screens', async () => {
    expect((await put('other', screen({ name: 'edited' }))).status).toBe(422);
    expect((await put('x', screen({ name: '../evil' }))).status).toBe(422);
    expect((await put('..%2Fevil', screen({ name: '../evil' }))).status).toBe(422);
    expect(existsSync(path.join(dir, '..', 'evil.json'))).toBe(false);
    expect((await put('x', { ...screen({ name: 'x' }), extra: 1 })).status).toBe(422);
    const y = await put('yamlscreen', screen({ name: 'yamlscreen' }));
    expect(y.status).toBe(422);
    expect(((await y.json()) as { errors: string[] }).errors[0]).toMatch(/YAML/);
    expect((await put('x', '{not json')).status).toBe(400);
  });

  it('deletes a screen (file and list)', async () => {
    expect((await fetch(`${base}/api/v1/screens/edited`, { method: 'DELETE' })).status).toBe(200);
    expect(existsSync(path.join(dir, 'screens', 'edited.json'))).toBe(false);
    expect((await fetch(`${base}/api/v1/screens/edited`)).status).toBe(404);
    expect((await fetch(`${base}/api/v1/screens/edited`, { method: 'DELETE' })).status).toBe(404);
  });
});

describe('screen editor API on a non-loopback bind', () => {
  it('refuses writes until authentication exists', async () => {
    const s2 = await createServer({
      projectDir: dir,
      host: '0.0.0.0',
      port: 0,
      webRoot: '/nonexistent',
    });
    const a = await s2.listen();
    try {
      const r = await fetch(`http://127.0.0.1:${a.port}/api/v1/screens/main`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(screen({ name: 'main' })),
      });
      expect(r.status).toBe(403);
      expect(
        (await fetch(`http://127.0.0.1:${a.port}/api/v1/screens/main`, { method: 'DELETE' }))
          .status,
      ).toBe(403);
    } finally {
      await s2.close();
    }
  });
});
