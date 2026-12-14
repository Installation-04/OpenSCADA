import { describe, expect, it } from 'vitest';
import type { AuthProviderContext } from '@openscada/plugin-api';
import { OidcProvider } from '../src/index.js';

const ISSUER = process.env.OPENSCADA_TEST_KEYCLOAK_ISSUER; // http://127.0.0.1:8180/realms/plant (see keycloak-up.sh)
const REDIRECT = 'http://localhost:8080/api/v1/auth/oidc/kc/callback';

const ctx: AuthProviderContext = {
  name: 'kc',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  env: { KC_SECRET: 'kc-client-secret' },
  projectDir: '/',
};
const make = (o: Record<string, unknown> = {}) =>
  new OidcProvider(ctx, {
    issuer: ISSUER!,
    clientId: 'openscada',
    clientSecretEnv: 'KC_SECRET',
    allowInsecureHttp: true,
    ...o,
  });

/** A browser with a cookie jar that stops at the redirect back to the application. */
async function browserLogin(
  url: string,
  user: string,
  password: string,
): Promise<Record<string, string> | 'failed'> {
  const jar = new Map<string, string>();
  const send = async (u: string, init: RequestInit = {}) => {
    const res = await fetch(u, {
      ...init,
      redirect: 'manual',
      headers: {
        ...(init.headers as Record<string, string>),
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
      },
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = (pair as string).indexOf('=');
      jar.set((pair as string).slice(0, i), (pair as string).slice(i + 1));
    }
    return res;
  };
  let res = await send(url);
  for (let hops = 0; hops < 10 && res.status >= 300 && res.status < 400; hops++) {
    const loc = new URL(res.headers.get('location') as string, url).toString();
    if (loc.startsWith(REDIRECT)) return Object.fromEntries(new URL(loc).searchParams);
    res = await send(loc);
  }
  const html = await res.text();
  const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/
    .exec(html)?.[1]
    ?.replace(/&amp;/g, '&');
  if (!action) throw new Error('Keycloak login form not found');
  res = await send(action, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: user, password, credentialId: '' }).toString(),
  });
  for (let hops = 0; hops < 10; hops++) {
    if (res.status === 200) return 'failed'; // the form again: wrong credentials
    const loc = new URL(res.headers.get('location') as string, url).toString();
    if (loc.startsWith(REDIRECT)) return Object.fromEntries(new URL(loc).searchParams);
    res = await send(loc);
  }
  throw new Error('too many redirects');
}

describe.skipIf(!ISSUER)('OIDC provider against a real Keycloak', () => {
  it('logs an administrator in and receives the groups through the groups mapper', async () => {
    const p = make();
    const b = await p.begin(REDIRECT);
    const params = await browserLogin(b.url, 'alice', 'alice-pw');
    expect(params).not.toBe('failed');
    const id = await p.complete(params as Record<string, string>, b.pending, REDIRECT);
    expect(id.name).toBe('alice');
    expect(id.groups).toEqual(['scada-admins']);
    expect(id.displayName).toBe('Alice Admin');
  });

  it('the state returned by Keycloak is the one we sent, and a user without groups has none', async () => {
    const p = make();
    const b = await p.begin(REDIRECT);
    const params = (await browserLogin(b.url, 'carol', 'carol-pw')) as Record<string, string>;
    expect(params.state).toBe(b.state);
    expect((await p.complete(params, b.pending, REDIRECT)).groups).toEqual([]);
  });

  it('reads the groups from userinfo too', async () => {
    const p = make({ userinfo: true });
    const b = await p.begin(REDIRECT);
    const params = (await browserLogin(b.url, 'bob', 'bob-pw')) as Record<string, string>;
    expect((await p.complete(params, b.pending, REDIRECT)).groups).toEqual(['scada-operators']);
  });

  it('wrong password: Keycloak shows the form again and no code is issued', async () => {
    const b = await make().begin(REDIRECT);
    expect(await browserLogin(b.url, 'alice', 'wrong')).toBe('failed');
  });

  it('refuses a code obtained for another login (PKCE verifier mismatch)', async () => {
    const p = make();
    const b1 = await p.begin(REDIRECT);
    const b2 = await p.begin(REDIRECT);
    const params = (await browserLogin(b1.url, 'alice', 'alice-pw')) as Record<string, string>;
    await expect(p.complete(params, b2.pending, REDIRECT)).rejects.toThrow();
  });

  it('refuses a wrong client secret and a redirect URI that is not registered', async () => {
    const b = await make().begin(REDIRECT);
    const params = (await browserLogin(b.url, 'alice', 'alice-pw')) as Record<string, string>;
    const badSecret = new OidcProvider(
      { ...ctx, env: { KC_SECRET: 'wrong' } },
      {
        issuer: ISSUER!,
        clientId: 'openscada',
        clientSecretEnv: 'KC_SECRET',
        allowInsecureHttp: true,
      },
    );
    await expect(badSecret.complete(params, b.pending, REDIRECT)).rejects.toThrow();
    const other = await make().begin('http://localhost:8080/elsewhere');
    const res = await fetch(other.url, { redirect: 'manual' });
    expect(res.status === 200 || res.status >= 400).toBe(true); // Keycloak shows "Invalid parameter: redirect_uri"
    expect(res.headers.get('location') ?? '').not.toContain('elsewhere');
  });
});
