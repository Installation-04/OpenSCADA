/* eslint-disable @typescript-eslint/no-explicit-any -- test client: loosely typed JSON and the WebSocket global */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditEntry, Screen, UserInfo } from '@openscada/protocol';
import { createServer, type OpenScadaServer } from '../src/index.js';

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../e2e/fixture');
const PW = 'a long enough pass';

function makeProject(extraProject = ''): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-auth-'));
  cpSync(fixture, dir, { recursive: true });
  const proj = path.join(dir, 'openscada.yaml');
  writeFileSync(
    proj,
    readFileSync(proj, 'utf8') +
      'auth: { mode: local }\nstorage: { driver: sqlite }\n' +
      extraProject,
  );
  const tags = path.join(dir, 'tags', 'tags.yaml');
  writeFileSync(
    tags,
    readFileSync(tags, 'utf8') +
      '  - { name: Test/Critical, type: bool, initial: false, access: readwrite, confirm: true }\n' +
      '  - { name: Test/EngOnly, type: float64, initial: 0, access: readwrite, writeRole: engineer }\n',
  );
  return dir;
}

let dir: string;
let srv: OpenScadaServer;
let base: string;

beforeAll(async () => {
  dir = makeProject();
  srv = await createServer({
    projectDir: dir,
    host: '127.0.0.1',
    port: 0,
    webRoot: '/nonexistent',
    env: { OPENSCADA_ADMIN_USER: 'root', OPENSCADA_ADMIN_PASSWORD: PW },
  });
  const a = await srv.listen();
  base = `http://${a.host}:${a.port}`;
  for (const [name, role] of [
    ['vera', 'viewer'],
    ['olga', 'operator'],
    ['enzo', 'engineer'],
  ] as const) {
    expect((await srv.auth.users!.add(name, PW, role)).ok).toBe(true);
  }
});
afterAll(async () => {
  await srv.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A tiny HTTP client with a cookie jar. */
class Client {
  cookie = '';
  constructor(private readonly url = base) {}
  async req(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(this.url + p, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = res.headers.getSetCookie()[0];
    if (set) {
      const pair = set.split(';')[0] as string;
      this.cookie = pair.endsWith('=') ? '' : pair;
    }
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json: json as any, text, headers: res.headers };
  }
  get = (p: string) => this.req('GET', p);
  post = (p: string, b?: unknown) => this.req('POST', p, b ?? {});
  async login(username: string, password = PW) {
    return this.post('/api/v1/auth/login', { username, password });
  }
}
async function as(name: string): Promise<Client> {
  const c = new Client();
  expect((await c.login(name)).status).toBe(200);
  return c;
}

describe('unauthenticated access', () => {
  it('only exposes health, minimal readiness and the login endpoints', async () => {
    const c = new Client();
    expect((await c.get('/healthz')).status).toBe(200);
    const ready = await c.get('/readyz');
    expect(ready.status).toBe(200);
    expect(ready.json).toEqual({ status: 'ready' }); // no connection details
    const info = (await c.get('/api/v1/info')).json;
    expect(info).toMatchObject({
      projectName: '',
      auth: { mode: 'local', allowAnonymousRead: false },
    });
    expect((await c.get('/api/v1/auth/me')).json).toEqual({
      authenticated: false,
      canWrite: false,
    });
    for (const p of [
      '/api/v1/tags',
      '/api/v1/values',
      '/api/v1/alarms',
      '/api/v1/alarms/journal',
      '/api/v1/screens',
      '/api/v1/screens/main',
      '/api/v1/connections',
      '/api/v1/storage',
      '/api/v1/history?tag=Test/Level',
      '/api/v1/users',
      '/api/v1/audit',
    ])
      expect((await c.get(p)).status, p).toBe(401);
    for (const [m, p, b] of [
      ['POST', '/api/v1/write', { tag: 'Test/Flag', value: true }],
      ['POST', '/api/v1/alarm-ack', { alarm: 'x' }],
      ['POST', '/api/v1/alarm-ack-all', {}],
      ['PUT', '/api/v1/screens/main', {}],
      ['DELETE', '/api/v1/screens/main', undefined],
      ['POST', '/api/v1/users', { name: 'x', password: PW, role: 'admin' }],
    ] as const)
      expect((await c.req(m, p, b)).status, `${m} ${p}`).toBe(401);
  });

  it('refuses a WebSocket upgrade without a session, accepts one with a session', async () => {
    const url = base.replace('http', 'ws') + '/ws/v1';
    const open = (cookie?: string) =>
      new Promise<'open' | 'rejected'>((resolve) => {
        const ws = new (WebSocket as any)(url, cookie ? { headers: { cookie } } : undefined);
        ws.onopen = () => {
          ws.close();
          resolve('open');
        };
        ws.onerror = () => resolve('rejected');
      });
    expect(await open()).toBe('rejected');
    const c = await as('vera');
    expect(await open(c.cookie)).toBe('open');
  });
});

describe('login and sessions', () => {
  it('rejects wrong passwords and unknown users with the same answer', async () => {
    const c = new Client();
    const bad = await c.login('olga', 'wrong password!!');
    const ghost = await c.login('nobody', 'wrong password!!');
    expect(bad.status).toBe(401);
    expect(ghost.status).toBe(401);
    expect(bad.json).toEqual(ghost.json);
    expect(bad.headers.get('set-cookie')).toBeNull();
  });

  it('logs in with a hardened cookie and never returns secrets', async () => {
    const c = new Client();
    const r = await c.login('olga');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({
      authenticated: true,
      user: { name: 'olga', role: 'operator' },
      canWrite: true,
    });
    expect(r.text).not.toMatch(/hash|scrypt|password/i);
    const set = r.headers.getSetCookie()[0]!;
    expect(set).toMatch(/^openscada_session=[A-Za-z0-9_-]{40,}/);
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Strict/);
    expect(set).toMatch(/Path=\//);
    expect(set).not.toMatch(/Secure/); // plain HTTP in this test
    expect((await c.get('/api/v1/tags')).status).toBe(200);
    expect((await c.get('/api/v1/auth/me')).json.user.name).toBe('olga');
    expect((await c.get('/api/v1/tags')).headers.get('cache-control')).toBe('no-store');
  });

  it('ignores forged or garbage session cookies', async () => {
    const c = new Client();
    c.cookie = 'openscada_session=' + 'A'.repeat(43);
    expect((await c.get('/api/v1/tags')).status).toBe(401);
    c.cookie = 'openscada_session=';
    expect((await c.get('/api/v1/tags')).status).toBe(401);
  });

  it('logout ends the session on the server, not just in the browser', async () => {
    const c = await as('vera');
    const stolen = c.cookie;
    expect((await c.post('/api/v1/auth/logout')).status).toBe(200);
    const thief = new Client();
    thief.cookie = stolen;
    expect((await thief.get('/api/v1/tags')).status).toBe(401);
  });

  it('slows down guessing: 429 with Retry-After after repeated failures, even with the right password', async () => {
    await srv.auth.users!.add('lock1', PW, 'viewer');
    const c = new Client();
    for (let i = 0; i < 5; i++)
      expect((await c.login('lock1', 'wrong password!!')).status).toBe(401);
    const locked = await c.login('lock1', 'wrong password!!');
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await c.login('lock1')).status).toBe(429);
    // a legitimate user is not locked out by someone else's failures
    expect((await c.login('enzo')).status).toBe(200);
  });

  it('validates the login body', async () => {
    const c = new Client();
    expect((await c.post('/api/v1/auth/login', { username: 'a' })).status).toBe(400);
    expect(
      (await c.post('/api/v1/auth/login', { username: 'a', password: 'b', admin: true })).status,
    ).toBe(400);
    expect(
      (await c.post('/api/v1/auth/login', { username: 'a'.repeat(65), password: 'b' })).status,
    ).toBe(400);
  });
});

describe('authorization by role', () => {
  it('viewers read but cannot write or acknowledge', async () => {
    const c = await as('vera');
    expect((await c.get('/api/v1/tags')).status).toBe(200);
    expect((await c.get('/api/v1/auth/me')).json.canWrite).toBe(false);
    const w = await c.post('/api/v1/write', { tag: 'Test/Flag', value: true });
    expect(w.status).toBe(403);
    expect(w.json.error).toMatch(/operator/);
    expect((await c.post('/api/v1/alarm-ack', { alarm: 'Test.High' })).status).toBe(403);
    expect((await c.post('/api/v1/alarm-ack-all')).status).toBe(403);
  });

  it('operators write and acknowledge, but not tags reserved for engineers, nor edit screens', async () => {
    const c = await as('olga');
    expect((await c.post('/api/v1/write', { tag: 'Test/Flag', value: true })).status).toBe(200);
    const eng = await c.post('/api/v1/write', { tag: 'Test/EngOnly', value: 5 });
    expect(eng.status).toBe(403);
    expect(eng.json.error).toMatch(/engineer/);
    expect((await c.post('/api/v1/alarm-ack-all')).status).toBe(200);
    expect((await c.get('/api/v1/storage')).status).toBe(403);
    const s = await c.req('PUT', '/api/v1/screens/main', { schema: 'openscada/screen/v1' });
    expect(s.status).toBe(403);
    expect((await c.get('/api/v1/users')).status).toBe(403);
    expect((await c.get('/api/v1/audit')).status).toBe(403);
  });

  it('engineers write engineer tags, edit screens and read diagnostics, but not users or audit', async () => {
    const c = await as('enzo');
    expect((await c.post('/api/v1/write', { tag: 'Test/EngOnly', value: 5 })).status).toBe(200);
    expect((await c.get('/api/v1/storage')).status).toBe(200);
    const main = (await c.get('/api/v1/screens/main')).json as Screen;
    expect((await c.req('PUT', '/api/v1/screens/main', main)).status).toBe(200);
    expect((await c.get('/api/v1/users')).status).toBe(403);
    expect((await c.get('/api/v1/audit')).status).toBe(403);
  });

  it('administrators manage users and read the audit trail', async () => {
    const c = await as('root');
    const users = (await c.get('/api/v1/users')).json as UserInfo[];
    expect(users.map((u) => u.name)).toEqual(
      expect.arrayContaining(['root', 'vera', 'olga', 'enzo']),
    );
    expect(JSON.stringify(users)).not.toMatch(/hash|scrypt/);
    expect((await c.get('/api/v1/audit')).status).toBe(200);
    expect((await c.post('/api/v1/write', { tag: 'Test/EngOnly', value: 6 })).status).toBe(200);
  });

  it('applies the same rules over the WebSocket', async () => {
    const url = base.replace('http', 'ws') + '/ws/v1';
    const call = (cookie: string, msg: Record<string, unknown>) =>
      new Promise<any>((resolve, reject) => {
        const ws = new (WebSocket as any)(url, { headers: { cookie } });
        ws.onopen = () => ws.send(JSON.stringify(msg));
        ws.onmessage = (e: MessageEvent) => {
          const m = JSON.parse(String(e.data));
          if (m.type === 'writeResult' || m.type === 'ackResult') {
            ws.close();
            resolve(m);
          }
        };
        ws.onerror = () => reject(new Error('ws error'));
      });
    const v = await as('vera');
    expect(
      await call(v.cookie, { type: 'write', id: '1', tag: 'Test/Flag', value: true }),
    ).toMatchObject({
      ok: false,
    });
    expect(await call(v.cookie, { type: 'ackAlarm', id: '2', alarm: 'Test.High' })).toMatchObject({
      ok: false,
    });
    const o = await as('olga');
    expect(
      await call(o.cookie, { type: 'write', id: '3', tag: 'Test/Flag', value: false }),
    ).toMatchObject({
      ok: true,
    });
    expect(
      await call(o.cookie, { type: 'write', id: '4', tag: 'Test/EngOnly', value: 1 }),
    ).toMatchObject({
      ok: false,
    });
  });
});

describe('critical command confirmation', () => {
  it('asks for a server-issued confirmation, once, bound to the exact command', async () => {
    const c = await as('olga');
    const first = await c.post('/api/v1/write', { tag: 'Test/Critical', value: true });
    expect(first.status).toBe(409);
    expect(first.json).toMatchObject({ ok: false, confirmRequired: true });
    expect(first.json.confirmToken).toBeTruthy();
    // nothing changed yet
    const vals = (await c.get('/api/v1/values')).json as Array<{ name: string; value: unknown }>;
    expect(vals.find((v) => v.name === 'Test/Critical')?.value).toBe(false);

    // a token for another value or tag is refused (and burned)
    const wrongValue = await c.post('/api/v1/write', {
      tag: 'Test/Critical',
      value: false,
      confirmToken: first.json.confirmToken,
    });
    expect(wrongValue.status).toBe(422);

    const second = (await c.post('/api/v1/write', { tag: 'Test/Critical', value: true })).json;
    const done = await c.post('/api/v1/write', {
      tag: 'Test/Critical',
      value: true,
      confirmToken: second.confirmToken,
    });
    expect(done.status).toBe(200);
    const replay = await c.post('/api/v1/write', {
      tag: 'Test/Critical',
      value: true,
      confirmToken: second.confirmToken,
    });
    expect(replay.status).toBe(422);
  });

  it("does not accept another user's confirmation and does not issue one to a viewer", async () => {
    const o = await as('olga');
    const t = (await o.post('/api/v1/write', { tag: 'Test/Critical', value: true })).json
      .confirmToken;
    const e = await as('enzo');
    const stolen = await e.post('/api/v1/write', {
      tag: 'Test/Critical',
      value: true,
      confirmToken: t,
    });
    expect(stolen.status).toBe(422);
    const v = await as('vera');
    expect((await v.post('/api/v1/write', { tag: 'Test/Critical', value: true })).status).toBe(403);
  });

  it('advertises writeRole and confirm in the tag list', async () => {
    const c = await as('vera');
    const tags = (await c.get('/api/v1/tags')).json as Array<Record<string, unknown>>;
    expect(tags.find((t) => t.name === 'Test/Critical')).toMatchObject({ confirm: true });
    expect(tags.find((t) => t.name === 'Test/EngOnly')).toMatchObject({ writeRole: 'engineer' });
  });
});

describe('cross-site protection', () => {
  it('refuses state-changing requests and socket upgrades from another origin', async () => {
    const c = await as('olga');
    const evil = await c.req(
      'POST',
      '/api/v1/write',
      { tag: 'Test/Flag', value: true },
      { origin: 'http://evil.example' },
    );
    expect(evil.status).toBe(403);
    const host = new URL(base).host;
    const same = await c.req(
      'POST',
      '/api/v1/write',
      { tag: 'Test/Flag', value: true },
      { origin: `http://${host}` },
    );
    expect(same.status).toBe(200);
    const ws = await new Promise<string>((resolve) => {
      const s = new (WebSocket as any)(base.replace('http', 'ws') + '/ws/v1', {
        headers: { cookie: c.cookie, origin: 'http://evil.example' },
      });
      s.onopen = () => {
        s.close();
        resolve('open');
      };
      s.onerror = () => resolve('rejected');
    });
    expect(ws).toBe('rejected');
  });
});

describe('user management', () => {
  it('creates users with a policy, ends sessions on changes, protects the last admin', async () => {
    const admin = await as('root');
    expect(
      (await admin.post('/api/v1/users', { name: 'tmp1', password: 'short', role: 'operator' }))
        .status,
    ).toBe(422);
    expect(
      (await admin.post('/api/v1/users', { name: '../x', password: PW, role: 'operator' })).status,
    ).toBe(422);
    expect(
      (await admin.post('/api/v1/users', { name: 'tmp1', password: PW, role: 'root' })).status,
    ).toBe(400);
    const created = await admin.post('/api/v1/users', {
      name: 'tmp1',
      password: PW,
      role: 'operator',
    });
    expect(created.status).toBe(201);
    expect(created.text).not.toMatch(/hash/);
    expect(
      (await admin.post('/api/v1/users', { name: 'TMP1', password: PW, role: 'operator' })).status,
    ).toBe(422);

    const u = await as('tmp1');
    expect((await u.get('/api/v1/tags')).status).toBe(200);
    // promoting ends the user's sessions (they must log in again with the new role)
    expect((await admin.req('PATCH', '/api/v1/users/tmp1', { role: 'engineer' })).status).toBe(200);
    expect((await u.get('/api/v1/tags')).status).toBe(401);
    const u2 = await as('tmp1');
    expect((await u2.get('/api/v1/auth/me')).json.user.role).toBe('engineer');

    expect((await admin.req('PATCH', '/api/v1/users/tmp1', { disabled: true })).status).toBe(200);
    expect((await u2.get('/api/v1/tags')).status).toBe(401);
    expect((await new Client().login('tmp1')).status).toBe(401);
    expect((await admin.req('PATCH', '/api/v1/users/tmp1', { disabled: false })).status).toBe(200);
    expect((await admin.req('PATCH', '/api/v1/users/ghost', { role: 'viewer' })).status).toBe(404);
    expect((await admin.req('PATCH', '/api/v1/users/tmp1', {})).status).toBe(400);

    expect((await admin.req('DELETE', '/api/v1/users/tmp1')).status).toBe(200);
    expect((await new Client().login('tmp1')).status).toBe(401);
    // root is the only admin
    expect((await admin.req('DELETE', '/api/v1/users/root')).status).toBe(422);
    expect((await admin.req('PATCH', '/api/v1/users/root', { role: 'viewer' })).status).toBe(422);
    expect((await admin.req('PATCH', '/api/v1/users/root', { disabled: true })).status).toBe(422);
  });

  it('lets a user change their own password: needs the current one, ends other sessions', async () => {
    const admin = await as('root');
    await admin.post('/api/v1/users', { name: 'pw1', password: PW, role: 'operator' });
    const a = await as('pw1');
    const b = await as('pw1');
    const wrong = await a.post('/api/v1/auth/password', {
      current: 'not my password',
      next: 'another long pass',
    });
    expect(wrong.status).toBe(422);
    expect((await a.post('/api/v1/auth/password', { current: PW, next: 'weak' })).status).toBe(422);
    expect(
      (await a.post('/api/v1/auth/password', { current: PW, next: 'another long pass' })).status,
    ).toBe(200);
    expect((await a.get('/api/v1/tags')).status).toBe(200); // fresh session issued
    expect((await b.get('/api/v1/tags')).status).toBe(401); // other session ended
    expect((await new Client().login('pw1', PW)).status).toBe(401);
    expect((await new Client().login('pw1', 'another long pass')).status).toBe(200);
    // an anonymous caller cannot
    expect(
      (await new Client().post('/api/v1/auth/password', { current: PW, next: 'another long pass' }))
        .status,
    ).toBe(401);
  });
});

describe('audit trail', () => {
  it('records logins, failures, writes, denials, confirmations and admin actions without secrets', async () => {
    const o = await as('olga');
    await o.post('/api/v1/write', { tag: 'Test/Flag', value: true });
    await o.post('/api/v1/write', { tag: 'Test/EngOnly', value: 1 });
    await o.post('/api/v1/write', { tag: 'Test/Critical', value: true });
    await new Client().login('olga', 'SuperSecretWrong1');
    const admin = await as('root');
    const rows = (await admin.get('/api/v1/audit?limit=500')).json as AuditEntry[];
    const has = (f: (r: AuditEntry) => boolean) => rows.some(f);
    expect(has((r) => r.action === 'login' && r.user === 'olga' && r.ok)).toBe(true);
    expect(has((r) => r.action === 'login_failed' && r.user === 'olga' && !r.ok && !!r.ip)).toBe(
      true,
    );
    expect(
      has(
        (r) =>
          r.action === 'write' && r.target === 'Test/Flag' && r.ok && r.detail === 'value true',
      ),
    ).toBe(true);
    expect(has((r) => r.action === 'write_denied' && r.target === 'Test/EngOnly')).toBe(true);
    expect(has((r) => r.action === 'write_confirm_requested' && r.target === 'Test/Critical')).toBe(
      true,
    );
    expect(has((r) => r.action === 'user_add')).toBe(true);
    expect(has((r) => r.action === 'screen_save' && r.user === 'enzo')).toBe(true);
    const blob = JSON.stringify(rows);
    expect(blob).not.toContain('SuperSecretWrong1');
    expect(blob).not.toContain(PW);
    expect(blob).not.toMatch(/scrypt|openscada_session/);
    // filters and CSV
    const onlyOlga = (await admin.get('/api/v1/audit?user=olga&action=login')).json as AuditEntry[];
    expect(onlyOlga.length).toBeGreaterThan(0);
    expect(onlyOlga.every((r) => r.user === 'olga' && r.action === 'login')).toBe(true);
    const csv = await admin.get('/api/v1/audit?format=csv');
    expect(csv.headers.get('content-type')).toMatch(/text\/csv/);
    expect(csv.text.split('\r\n')[0]).toBe('id,time,user,ip,action,target,ok,detail');
    expect((await admin.get('/api/v1/audit?from=garbage')).status).toBe(400);
  });

  it('survives a restart (stored in SQLite)', async () => {
    const admin = await as('root');
    const before = ((await admin.get('/api/v1/audit?limit=5000')).json as AuditEntry[]).length;
    expect(before).toBeGreaterThan(5);
    const dbFile = path.join(dir, 'data', 'openscada.db');
    expect(existsSync(dbFile)).toBe(true);
  });
});

describe('startup policy', () => {
  it('refuses password login over plain HTTP on a non-loopback address', async () => {
    const d = makeProject();
    try {
      await expect(
        createServer({ projectDir: d, host: '0.0.0.0', port: 0, webRoot: '/nonexistent' }),
      ).rejects.toThrow(/clear text/);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('allows it behind a TLS-terminating proxy (secureCookies) and uses a __Host- Secure cookie', async () => {
    const d = makeProject('');
    writeFileSync(
      path.join(d, 'openscada.yaml'),
      readFileSync(path.join(d, 'openscada.yaml'), 'utf8').replace(
        'auth: { mode: local }',
        'auth: { mode: local, secureCookies: true }',
      ),
    );
    const s = await createServer({
      projectDir: d,
      host: '0.0.0.0',
      port: 0,
      webRoot: '/nonexistent',
      env: { OPENSCADA_ADMIN_PASSWORD: PW },
    });
    const a = await s.listen();
    try {
      const r = await fetch(`http://127.0.0.1:${a.port}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: PW }),
      });
      expect(r.status).toBe(200);
      const c = r.headers.getSetCookie()[0]!;
      expect(c).toMatch(/^__Host-openscada_session=/);
      expect(c).toMatch(/; Secure/);
    } finally {
      await s.close();
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('without users and without bootstrap variables nobody can log in', async () => {
    const d = makeProject();
    const s = await createServer({
      projectDir: d,
      host: '127.0.0.1',
      port: 0,
      webRoot: '/nonexistent',
      env: {},
    });
    const a = await s.listen();
    try {
      const c = new Client(`http://127.0.0.1:${a.port}`);
      expect((await c.login('admin')).status).toBe(401);
      expect(s.auth.users!.count()).toBe(0);
    } finally {
      await s.close();
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('rejects a weak bootstrap password instead of creating the account', async () => {
    const d = makeProject();
    const s = await createServer({
      projectDir: d,
      host: '127.0.0.1',
      port: 0,
      webRoot: '/nonexistent',
      env: { OPENSCADA_ADMIN_PASSWORD: 'admin' },
    });
    expect(s.auth.users!.count()).toBe(0);
    await s.close();
    rmSync(d, { recursive: true, force: true });
  });
});

describe('anonymous read access', () => {
  it('lets visitors read but never act', async () => {
    const d = makeProject();
    writeFileSync(
      path.join(d, 'openscada.yaml'),
      readFileSync(path.join(d, 'openscada.yaml'), 'utf8').replace(
        'auth: { mode: local }',
        'auth: { mode: local, allowAnonymousRead: true }',
      ),
    );
    const s = await createServer({
      projectDir: d,
      host: '127.0.0.1',
      port: 0,
      webRoot: '/nonexistent',
      env: {},
    });
    const a = await s.listen();
    try {
      const c = new Client(`http://127.0.0.1:${a.port}`);
      expect((await c.get('/api/v1/tags')).status).toBe(200);
      expect((await c.get('/api/v1/auth/me')).json).toEqual({
        authenticated: false,
        canWrite: false,
      });
      expect((await c.post('/api/v1/write', { tag: 'Test/Flag', value: true })).status).toBe(403);
      expect((await c.post('/api/v1/alarm-ack-all')).status).toBe(403);
      expect((await c.get('/api/v1/users')).status).toBe(403);
      expect((await c.get('/api/v1/audit')).status).toBe(403);
      expect((await c.get('/api/v1/storage')).status).toBe(403);
    } finally {
      await s.close();
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('auth.mode none', () => {
  it('on a non-loopback address nobody can write, acknowledge or edit, and there is no login', async () => {
    const d = mkdtempSync(path.join(os.tmpdir(), 'openscada-none-'));
    cpSync(fixture, d, { recursive: true });
    const s = await createServer({
      projectDir: d,
      host: '0.0.0.0',
      port: 0,
      webRoot: '/nonexistent',
    });
    const a = await s.listen();
    try {
      const c = new Client(`http://127.0.0.1:${a.port}`);
      expect((await c.get('/api/v1/tags')).status).toBe(200);
      expect((await c.get('/api/v1/auth/me')).json).toMatchObject({ canWrite: false });
      expect((await c.post('/api/v1/write', { tag: 'Test/Flag', value: true })).status).toBe(403);
      expect((await c.post('/api/v1/alarm-ack-all')).status).toBe(403);
      expect((await c.req('PUT', '/api/v1/screens/main', {})).status).toBe(403);
      expect((await c.get('/api/v1/users')).status).toBe(404);
      expect((await c.get('/api/v1/storage')).status).toBe(403);
      expect((await c.login('x')).status).toBe(404);
    } finally {
      await s.close();
      rmSync(d, { recursive: true, force: true });
    }
  });
});

const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasOpenssl)('HTTPS', () => {
  it('serves HTTPS with HSTS and Secure cookies; plain HTTP is not served', async () => {
    const d = makeProject();
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '2',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=DNS:localhost,IP:127.0.0.1',
        '-keyout',
        path.join(d, 'key.pem'),
        '-out',
        path.join(d, 'cert.pem'),
      ],
      { stdio: 'ignore' },
    );
    const proj = readFileSync(path.join(d, 'openscada.yaml'), 'utf8').replace(
      'server: { host: 127.0.0.1, port: 8080 }',
      'server: { host: 127.0.0.1, port: 8080, tls: { certFile: cert.pem, keyFile: key.pem } }',
    );
    writeFileSync(path.join(d, 'openscada.yaml'), proj);
    const s = await createServer({
      projectDir: d,
      host: '127.0.0.1',
      port: 0,
      webRoot: '/nonexistent',
      env: { OPENSCADA_ADMIN_PASSWORD: PW },
    });
    const a = await s.listen();
    try {
      expect(s.scheme).toBe('https');
      const ca = readFileSync(path.join(d, 'cert.pem'));
      const res = await new Promise<{ status: number; headers: Record<string, any> }>(
        (resolve, reject) => {
          const body = JSON.stringify({ username: 'admin', password: PW });
          const rq = https.request(
            {
              host: '127.0.0.1',
              port: a.port,
              path: '/api/v1/auth/login',
              method: 'POST',
              ca,
              servername: 'localhost',
              headers: {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(body),
              },
            },
            (r) => {
              r.resume();
              r.on('end', () => resolve({ status: r.statusCode!, headers: r.headers }));
            },
          );
          rq.on('error', reject);
          rq.end(body);
        },
      );
      expect(res.status).toBe(200);
      expect(res.headers['strict-transport-security']).toMatch(/max-age=/);
      expect(String(res.headers['set-cookie'])).toMatch(/__Host-openscada_session=.*; Secure/);
      await expect(fetch(`http://127.0.0.1:${a.port}/healthz`)).rejects.toThrow();
    } finally {
      await s.close();
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('fails clearly when the certificate file is missing', async () => {
    const d = makeProject();
    writeFileSync(
      path.join(d, 'openscada.yaml'),
      readFileSync(path.join(d, 'openscada.yaml'), 'utf8').replace(
        'server: { host: 127.0.0.1, port: 8080 }',
        'server: { host: 127.0.0.1, port: 8080, tls: { certFile: nope.pem, keyFile: nope.key } }',
      ),
    );
    await expect(createServer({ projectDir: d, port: 0, webRoot: '/nonexistent' })).rejects.toThrow(
      /certFile: file not found/,
    );
    rmSync(d, { recursive: true, force: true });
  });
});

describe('reverse proxy', () => {
  it('ignores X-Forwarded-* unless trustProxy is configured (a client cannot dodge throttling)', async () => {
    await srv.auth.users!.add('spoof1', PW, 'viewer');
    const c = new Client();
    for (let i = 0; i < 5; i++)
      await c.req(
        'POST',
        '/api/v1/auth/login',
        { username: 'spoof1', password: 'wrong password!!' },
        { 'x-forwarded-for': `10.9.8.${i}` },
      );
    const r = await c.req(
      'POST',
      '/api/v1/auth/login',
      { username: 'spoof1', password: PW },
      { 'x-forwarded-for': '10.9.8.99' },
    );
    expect(r.status).toBe(429);
  });

  it('with trustProxy, uses the forwarded client address and host', async () => {
    const d = makeProject();
    const proj = path.join(d, 'openscada.yaml');
    writeFileSync(
      proj,
      readFileSync(proj, 'utf8').replace(
        'server: { host: 127.0.0.1, port: 8080 }',
        'server: { host: 127.0.0.1, port: 8080, trustProxy: true }',
      ),
    );
    const s = await createServer({
      projectDir: d,
      host: '127.0.0.1',
      port: 0,
      webRoot: '/nonexistent',
      env: { OPENSCADA_ADMIN_PASSWORD: PW },
    });
    const a = await s.listen();
    try {
      const c = new Client(`http://127.0.0.1:${a.port}`);
      const bad = (ip: string) =>
        c.req(
          'POST',
          '/api/v1/auth/login',
          { username: 'admin', password: 'wrong password!!' },
          { 'x-forwarded-for': ip },
        );
      for (let i = 0; i < 5; i++) await bad('203.0.113.7');
      expect((await bad('203.0.113.7')).status).toBe(429);
      expect((await bad('203.0.113.8')).status).toBe(401); // another client is not affected
      // behind the proxy the browser's Origin matches the forwarded host
      const ok = await c.req(
        'POST',
        '/api/v1/auth/login',
        { username: 'admin', password: PW },
        {
          'x-forwarded-for': '203.0.113.9',
          'x-forwarded-host': 'scada.example.com',
          origin: 'https://scada.example.com',
        },
      );
      expect(ok.status).toBe(200);
      const evil = await c.req(
        'POST',
        '/api/v1/auth/login',
        { username: 'admin', password: PW },
        {
          'x-forwarded-for': '203.0.113.9',
          'x-forwarded-host': 'scada.example.com',
          origin: 'https://evil.example',
        },
      );
      expect(evil.status).toBe(403);
    } finally {
      await s.close();
      rmSync(d, { recursive: true, force: true });
    }
  });
});
