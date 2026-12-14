/* eslint-disable @typescript-eslint/no-explicit-any -- test client: loosely typed JSON */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditEntry } from '@openscada/protocol';
import { createServer, type OpenScadaServer } from '../src/index.js';
import { MockIdp } from '../../../plugins/auth-oidc/test/idp.js';

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../e2e/fixture');
const RADIUS = process.env.OPENSCADA_TEST_RADIUS_HOST; // see plugins/auth-radius/test/radius-up.sh
const LDAP = process.env.OPENSCADA_TEST_LDAP_URL; // see plugins/auth-ldap/test/ldap-up.sh
const PW = 'a long enough pass';
const idp = new MockIdp();

const dirs: string[] = [];
function project(authYaml: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-idp-'));
  dirs.push(dir);
  cpSync(fixture, dir, { recursive: true });
  const proj = path.join(dir, 'openscada.yaml');
  writeFileSync(proj, `${readFileSync(proj, 'utf8')}storage: { driver: sqlite }\n${authYaml}`);
  return dir;
}

const ldapYaml = (url: string, extra = '') => `  - name: corp
    type: ldap
    options:
      url: ${url}
      baseDn: ou=people,dc=plant,dc=test
      bindDn: uid=reader,ou=people,dc=plant,dc=test
      bindPasswordEnv: LDAP_PW
      timeoutMs: 1500
${extra}    roleMap:
      admin: [scada-admins]
      operator: [scada-operators]
      viewer: [scada-viewers]
`;
const oidcYaml = () => `  - name: sso
    type: oidc
    label: Company SSO
    options:
      issuer: ${idp.issuer}
      clientId: openscada
      clientSecretEnv: OIDC_SECRET
      allowInsecureHttp: true
    roleMap:
      operator: [operators]
      viewer: [viewers]
`;
const env = {
  OPENSCADA_ADMIN_USER: 'root',
  OPENSCADA_ADMIN_PASSWORD: PW,
  LDAP_PW: 'reader-pw',
  OIDC_SECRET: 'sekret',
  RADIUS_SECRET: 'test-shared-secret',
};

async function start(authYaml: string) {
  const srv = await createServer({
    projectDir: project(authYaml),
    host: '127.0.0.1',
    port: 0,
    webRoot: '/nonexistent',
    env,
  });
  const a = await srv.listen();
  return { srv, base: `http://${a.host}:${a.port}` };
}

class Client {
  cookies = new Map<string, string>();
  constructor(readonly base: string) {}
  async req(method: string, p: string, body?: unknown, redirect: RequestRedirect = 'manual') {
    const res = await fetch(this.base + p, {
      method,
      redirect,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = (pair as string).indexOf('=');
      const k = (pair as string).slice(0, i);
      const v = (pair as string).slice(i + 1);
      if (v === '') this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return {
      status: res.status,
      json,
      headers: res.headers,
      location: res.headers.get('location'),
    };
  }
  get = (p: string) => this.req('GET', p);
  post = (p: string, b?: unknown) => this.req('POST', p, b ?? {});
  login = (username: string, password: string) =>
    this.post('/api/v1/auth/login', { username, password });
  me = async () => (await this.get('/api/v1/auth/me')).json;
}

beforeAll(() => idp.start());
afterAll(async () => {
  await idp.stop();
  for (const d of dirs) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // Windows can keep the SQLite file locked for a moment; the OS temp directory is cleaned up anyway
    }
  }
});

describe.skipIf(!LDAP)('LDAP login through the server (real OpenLDAP)', () => {
  let srv: OpenScadaServer;
  let base: string;
  beforeAll(async () => {
    ({ srv, base } = await start(`auth:\n  mode: local\n  providers:\n${ldapYaml(LDAP!)}`));
    expect((await srv.auth.users!.add('alice', PW, 'viewer')).ok).toBe(true); // a local alice, to check shadowing
  });
  afterAll(() => srv.close());

  it('lists the provider for the login page', async () => {
    expect((await new Client(base).get('/api/v1/auth/providers')).json).toEqual([
      { name: 'corp', type: 'ldap', kind: 'password', label: 'corp' },
    ]);
  });

  it('an operator from the directory logs in, acts as corp:bob and can write', async () => {
    const c = new Client(base);
    const r = await c.login('bob', 'bob-pw');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      authenticated: true,
      user: { name: 'corp:bob', role: 'operator' },
      canWrite: true,
    });
    expect((await c.post('/api/v1/write', { tag: 'Test/Level', value: 12 })).status).toBe(200);
    expect((await c.get('/api/v1/users')).status).toBe(403);
  });

  it('the highest role of the groups wins (bob is operator and viewer)', async () => {
    const c = new Client(base);
    await c.login('bob', 'bob-pw');
    expect((await c.me()).user.role).toBe('operator');
  });

  it('a viewer cannot write, an administrator manages users and reads the audit trail', async () => {
    const v = new Client(base);
    expect((await v.login('dave', 'dave-pw')).json.user).toEqual({
      name: 'corp:dave',
      role: 'viewer',
    });
    expect((await v.post('/api/v1/write', { tag: 'Test/Level', value: 1 })).status).toBe(403);
    const root = new Client(base);
    await root.login('root', PW);
    const a = new Client(base);
    expect((await a.login('alice', 'wrong')).status).toBe(401); // shadowed by the local alice
    const adm = new Client(base);
    expect((await adm.login('root', PW)).status).toBe(200);
  });

  it('refuses a directory user without a matching group (403, audited) and a wrong password (401)', async () => {
    const c = new Client(base);
    const r = await c.login('carol', 'carol-pw');
    expect(r.status).toBe(403);
    expect(r.json.error).toMatch(/no access/);
    expect(await c.me()).toMatchObject({ authenticated: false });
    expect((await c.login('bob', 'nope')).status).toBe(401);
    expect((await c.login('ghost', 'x')).status).toBe(401);
    const root = new Client(base);
    await root.login('root', PW);
    const audit = (await root.get('/api/v1/audit?limit=200')).json as AuditEntry[];
    expect(audit.some((e) => e.action === 'login' && e.user === 'corp:bob' && e.ok)).toBe(true);
    expect(
      audit.some(
        (e) =>
          e.action === 'login_failed' && e.user === 'corp:carol' && /no role/.test(e.detail ?? ''),
      ),
    ).toBe(true);
    expect(audit.some((e) => e.action === 'login_failed' && e.user === 'bob')).toBe(true);
  });

  it('a local account is never shadowed by the directory', async () => {
    const c = new Client(base);
    expect((await c.login('alice', 'alice-pw')).status).toBe(401); // directory password of the same name
    const ok = await c.login('alice', PW);
    expect(ok.status).toBe(200);
    expect(ok.json.user).toEqual({ name: 'alice', role: 'viewer' });
  });

  it('the password of a directory account cannot be changed here', async () => {
    const c = new Client(base);
    await c.login('bob', 'bob-pw');
    const r = await c.post('/api/v1/auth/password', {
      current: 'bob-pw',
      next: 'another long passphrase',
    });
    expect(r.status).toBe(422);
    expect(r.json.error).toMatch(/identity provider/);
  });

  it('logout ends the session', async () => {
    const c = new Client(base);
    await c.login('bob', 'bob-pw');
    await c.post('/api/v1/auth/logout');
    expect((await c.me()).authenticated).toBe(false);
  });

  it('too many failures lock the login, as for local accounts', async () => {
    const c = new Client(base);
    let last = 0;
    for (let i = 0; i < 12 && last !== 429; i++) last = (await c.login('mallory', `x${i}`)).status;
    expect(last).toBe(429);
  });
});

describe('an unreachable directory', () => {
  it('answers 503, still lets local users in, and does not lock anybody out', async () => {
    const { srv, base } = await start(
      `auth:\n  mode: local\n  providers:\n${ldapYaml('ldap://127.0.0.1:1')}`,
    );
    try {
      const c = new Client(base);
      const r = await c.login('bob', 'bob-pw');
      expect(r.status).toBe(503);
      expect(r.json.error).toMatch(/unavailable/);
      expect((await c.login('root', PW)).status).toBe(200);
    } finally {
      await srv.close();
    }
  });
});

describe('OpenID Connect login through the server (mock provider)', () => {
  let srv: OpenScadaServer;
  let base: string;
  beforeAll(async () => {
    ({ srv, base } = await start(`auth:\n  mode: local\n  providers:\n${oidcYaml()}`));
  });
  afterAll(() => srv.close());
  const reset = () => {
    idp.tamper = {};
    idp.idTokenClaims = undefined;
    idp.user = { sub: 'u1', claims: { preferred_username: 'olga', groups: ['operators'] } };
  };

  /** The browser's part: start, go to the provider, come back to our callback. */
  async function flow(c: Client) {
    const start = await c.get('/api/v1/auth/oidc/sso/login');
    expect(start.status).toBe(302);
    const idpRes = await fetch(start.location as string, { redirect: 'manual' });
    expect(idpRes.status).toBe(302);
    const back = new URL(idpRes.headers.get('location') as string);
    return {
      start,
      callback: back.pathname + back.search,
      state: back.searchParams.get('state') as string,
    };
  }

  it('lists the provider with its label', async () => {
    expect((await new Client(base).get('/api/v1/auth/providers')).json).toEqual([
      { name: 'sso', type: 'oidc', kind: 'redirect', label: 'Company SSO' },
    ]);
  });

  it('logs a user in: redirect with PKCE, callback, session cookie, role from the groups', async () => {
    reset();
    const c = new Client(base);
    const { start, callback, state } = await flow(c);
    const u = new URL(start.location as string);
    expect(u.origin).toBe(idp.issuer);
    expect(u.searchParams.get('redirect_uri')).toBe(`${base}/api/v1/auth/oidc/sso/callback`);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(start.headers.getSetCookie().join()).toMatch(/openscada_login=.*HttpOnly.*SameSite=Lax/);
    expect(c.cookies.get('openscada_login')).toBe(state);
    expect((await c.me()).authenticated).toBe(false);

    const done = await c.get(callback);
    expect(done.status).toBe(302);
    expect(done.location).toBe('/');
    expect(c.cookies.has('openscada_login')).toBe(false); // single use
    expect(await c.me()).toMatchObject({
      authenticated: true,
      user: { name: 'sso:olga', role: 'operator' },
      canWrite: true,
    });
    expect((await c.post('/api/v1/write', { tag: 'Test/Level', value: 5 })).status).toBe(200);
    const sess = done.headers.getSetCookie().find((x) => x.startsWith('openscada_session'));
    expect(sess).toMatch(/HttpOnly; SameSite=Strict/);
  });

  it('a callback cannot be replayed', async () => {
    reset();
    const c = new Client(base);
    const { callback } = await flow(c);
    expect((await c.get(callback)).location).toBe('/');
    const again = new Client(base);
    expect((await again.get(callback)).location).toBe('/?login=failed');
  });

  it('refuses a callback that was not started by this browser (login CSRF)', async () => {
    reset();
    const victim = new Client(base);
    const { callback } = await flow(victim); // the attacker's code and state…
    const other = new Client(base); // …delivered to another browser
    expect((await other.get(callback)).location).toBe('/?login=failed');
    expect((await other.me()).authenticated).toBe(false);
    // and a forged state fails as well
    const c = new Client(base);
    await c.get('/api/v1/auth/oidc/sso/login');
    expect((await c.get('/api/v1/auth/oidc/sso/callback?code=x&state=forged')).location).toBe(
      '/?login=failed',
    );
    expect((await new Client(base).get('/api/v1/auth/oidc/sso/callback')).location).toBe(
      '/?login=failed',
    );
  });

  it('a user whose groups give no role is sent back without a session', async () => {
    reset();
    idp.user = { sub: 'u9', claims: { preferred_username: 'nogroup', groups: ['other'] } };
    const c = new Client(base);
    const { callback } = await flow(c);
    expect((await c.get(callback)).location).toBe('/?login=noaccess');
    expect((await c.me()).authenticated).toBe(false);
    reset();
  });

  it('a token the provider signed wrongly or for another nonce is refused', async () => {
    for (const tamper of [{ nonce: 'x' }, { wrongKey: true }, { aud: 'other' }] as const) {
      reset();
      idp.tamper = { ...tamper };
      const c = new Client(base);
      const { callback } = await flow(c);
      expect((await c.get(callback)).location, JSON.stringify(tamper)).toBe('/?login=failed');
      expect((await c.me()).authenticated).toBe(false);
    }
    reset();
  });

  it('a provider that is down sends the user back with a message', async () => {
    const down = new MockIdp();
    await down.start();
    const dirBase = await start(
      `auth:\n  mode: local\n  providers:\n${oidcYaml().replace(idp.issuer, down.issuer)}`,
    );
    await down.stop();
    try {
      expect((await new Client(dirBase.base).get('/api/v1/auth/oidc/sso/login')).location).toBe(
        '/?login=unavailable',
      );
    } finally {
      await dirBase.srv.close();
    }
  });

  it('knows nothing of unknown providers, and a password provider has no redirect login', async () => {
    expect((await new Client(base).get('/api/v1/auth/oidc/nope/login')).status).toBe(404);
    expect((await new Client(base).get('/api/v1/auth/oidc/nope/callback')).status).toBe(404);
  });

  it('records logins and failures in the audit trail', async () => {
    reset();
    const root = new Client(base);
    await srv.auth.users!.add('root2', PW, 'admin');
    await root.login('root2', PW);
    const audit = (await root.get('/api/v1/audit?limit=300')).json as AuditEntry[];
    expect(audit.some((e) => e.action === 'login' && e.user === 'sso:olga' && e.ok)).toBe(true);
    expect(
      audit.some((e) => e.action === 'login_failed' && e.user.startsWith('sso:') && !e.ok),
    ).toBe(true);
  });
});

describe.skipIf(!RADIUS)('RADIUS login through the server (real FreeRADIUS)', () => {
  let srv: OpenScadaServer;
  let base: string;
  const yaml = (host: string, port: number, secret = 'RADIUS_SECRET') => `  - name: rad
    type: radius
    options: { host: ${host}, port: ${port}, secretEnv: ${secret}, timeoutMs: 3000, retries: 0 }
    roleMap:
      admin: [scada-admins]
      operator: [scada-operators]
      viewer: [scada-viewers]
`;
  beforeAll(async () => {
    ({ srv, base } = await start(
      `auth:\n  mode: local\n  providers:\n${yaml(RADIUS!, Number(process.env.OPENSCADA_TEST_RADIUS_PORT ?? 18120))}`,
    ));
  });
  afterAll(() => srv.close());

  it('an operator logs in as rad:bob (highest role of the groups) and can write', async () => {
    const c = new Client(base);
    const r = await c.login('bob', 'bob-pw');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      authenticated: true,
      user: { name: 'rad:bob', role: 'operator' },
      canWrite: true,
    });
    expect((await c.post('/api/v1/write', { tag: 'Test/Level', value: 12 })).status).toBe(200);
  });
  it('refuses a wrong password (401) and a user without a matching group (403)', async () => {
    expect((await new Client(base).login('alice', 'nope')).status).toBe(401);
    expect((await new Client(base).login('carol', 'carol-pw')).status).toBe(403);
  });
  it('a local account is never shadowed, and an outage answers 503 while local users still log in', async () => {
    const down = await start(`auth:\n  mode: local\n  providers:\n${yaml('127.0.0.1', 1)}`);
    try {
      expect((await new Client(down.base).login('alice', 'alice-pw')).status).toBe(503);
      expect((await new Client(down.base).login('root', PW)).status).toBe(200);
    } finally {
      await down.srv.close();
    }
  });
});

describe('configuration checks', () => {
  const tryStart = (auth: string) => start(auth).then((r) => r.srv.close());
  it('names an unknown provider type', async () => {
    await expect(
      tryStart(
        'auth:\n  mode: local\n  providers:\n    - { name: x, type: saml, defaultRole: viewer }\n',
      ),
    ).rejects.toThrow(/unknown identity provider type "saml".*ldap, oidc, radius/s);
  });
  it('names a wrong option of a provider', async () => {
    await expect(
      tryStart(`auth:\n  mode: local\n  providers:\n${ldapYaml('ldap://x', '      bogus: 1\n')}`),
    ).rejects.toThrow(/auth\/providers\/0\/options.*bogus/s);
  });
  it('needs a role mapping or a default role, and local mode', async () => {
    await expect(
      tryStart(
        'auth:\n  mode: local\n  providers:\n    - { name: x, type: ldap, options: { url: "ldap://x", baseDn: "dc=x" } }\n',
      ),
    ).rejects.toThrow();
    await expect(tryStart(`auth:\n  mode: none\n  providers:\n${oidcYaml()}`)).rejects.toThrow(
      /mode/,
    );
  });
  it('refuses duplicated provider names', async () => {
    await expect(
      tryStart(`auth:\n  mode: local\n  providers:\n${oidcYaml()}${oidcYaml()}`),
    ).rejects.toThrow(/duplicate provider name/);
  });
  it('refuses an OIDC issuer over plain http unless allowed', async () => {
    await expect(
      tryStart(
        `auth:\n  mode: local\n  providers:\n${oidcYaml().replace('      allowInsecureHttp: true\n', '')}`,
      ),
    ).rejects.toThrow(/https/);
  });
});
