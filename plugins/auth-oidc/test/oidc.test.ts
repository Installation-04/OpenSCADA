import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import type { AuthProviderContext } from '@openscada/plugin-api';
import { OidcProvider, claimValues, type OidcOptions } from '../src/index.js';
import { MockIdp } from './idp.js';

const idp = new MockIdp();
beforeAll(() => idp.start());
afterAll(() => idp.stop());
beforeEach(() => {
  idp.tamper = {};
  idp.clientSecret = 'sekret';
  idp.authMethods = undefined;
  idp.user = {
    sub: 'u1',
    claims: { preferred_username: 'olga', name: 'Olga O', groups: ['operators', 'plant-ops'] },
  };
  idp.log = [];
  idp.idTokenClaims = undefined;
  idp.userinfoSub = undefined;
});

const REDIRECT = 'http://scada.test/api/v1/auth/oidc/sso/callback';
const ctx = (env: NodeJS.ProcessEnv = { OIDC_SECRET: 'sekret' }): AuthProviderContext => ({
  name: 'sso',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  env,
  projectDir: '/',
});
const make = (o: Partial<OidcOptions> = {}, env?: NodeJS.ProcessEnv) =>
  new OidcProvider(ctx(env), {
    issuer: idp.issuer,
    clientId: 'openscada',
    clientSecretEnv: 'OIDC_SECRET',
    allowInsecureHttp: true,
    ...o,
  });

/** What the browser does: follow the authorization URL, get redirected back with code and state. */
async function browse(url: string): Promise<Record<string, string>> {
  const res = await fetch(url, { redirect: 'manual' });
  expect(res.status).toBe(302);
  const back = new URL(res.headers.get('location') as string);
  return Object.fromEntries(back.searchParams);
}

async function login(p: OidcProvider) {
  const b = await p.begin(REDIRECT);
  const params = await browse(b.url);
  expect(params.state).toBe(b.state);
  return p.complete(params, b.pending, REDIRECT);
}

describe('claimValues', () => {
  it('reads strings, lists and dotted paths', () => {
    expect(claimValues({ groups: ['a', 'b'] }, 'groups')).toEqual(['a', 'b']);
    expect(claimValues({ role: 'x' }, 'role')).toEqual(['x']);
    expect(claimValues({ realm_access: { roles: ['r1', 'r2'] } }, 'realm_access.roles')).toEqual([
      'r1',
      'r2',
    ]);
    expect(claimValues({ 'a.b': 'literal', a: { b: 'nested' } }, 'a.b')).toEqual(['literal']);
    expect(claimValues({}, 'groups')).toEqual([]);
    expect(claimValues({ groups: [1, { x: 1 }, 'ok'] }, 'groups')).toEqual(['1', 'ok']);
  });
});

describe('OpenID Connect login (authorization code + PKCE)', () => {
  it('logs a user in and returns the name, display name and groups', async () => {
    const id = await login(make());
    expect(id).toEqual({ name: 'olga', displayName: 'Olga O', groups: ['operators', 'plant-ops'] });
  });

  it('asks for PKCE S256, a state and a nonce, with the redirect URI and client id', async () => {
    const b = await make().begin(REDIRECT);
    const u = new URL(b.url);
    expect(u.origin + u.pathname).toBe(`${idp.issuer}/authorize`);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get('client_id')).toBe('openscada');
    expect(u.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(u.searchParams.get('scope')).toBe('openid profile email');
    expect(u.searchParams.get('state')).toBe(b.state);
    expect(u.searchParams.get('nonce')).toBeTruthy();
    const b2 = await make().begin(REDIRECT);
    expect(b2.state).not.toBe(b.state);
  });

  it('sends the client secret with HTTP Basic, or in the body when the provider only supports that', async () => {
    await login(make());
    expect(idp.log.find((l) => l.path === '/token')?.auth).toMatch(/^Basic /);
    idp.log = [];
    idp.authMethods = ['client_secret_post'];
    await login(make());
    const t = idp.log.find((l) => l.path === '/token');
    expect(t?.auth).toBeUndefined();
    expect(t?.body).toContain('client_secret=sekret');
  });

  it('a wrong client secret fails, and a missing environment variable says which one', async () => {
    await expect(login(make({}, { OIDC_SECRET: 'nope' }))).rejects.toThrow(/401/);
    await expect(login(make({}, {}))).rejects.toThrow(/OIDC_SECRET/);
  });

  it('works as a public client (PKCE only)', async () => {
    idp.clientSecret = undefined;
    expect((await login(make({ clientSecretEnv: undefined as never }))).name).toBe('olga');
  });

  it('uses the configured claims for the name and the groups (dotted paths)', async () => {
    idp.user = {
      sub: 'u2',
      claims: { email: 'pat@plant.test', realm_access: { roles: ['scada-admin'] } },
    };
    const id = await login(make({ usernameClaim: 'email', groupsClaim: 'realm_access.roles' }));
    expect(id).toMatchObject({ name: 'pat@plant.test', groups: ['scada-admin'] });
  });

  it('falls back to the subject when the name claim is missing, and cleans control characters', async () => {
    idp.user = { sub: 'subject-9', claims: {} };
    expect((await login(make())).name).toBe('subject-9');
    idp.user = { sub: 'x', claims: { preferred_username: 'ev\u0000il\nname' } };
    expect((await login(make())).name).toBe('evilname');
  });

  it('reads extra claims from the userinfo endpoint when asked, and checks its subject', async () => {
    idp.user = { sub: 'u3', claims: { preferred_username: 'quinn', groups: ['from-userinfo'] } };
    idp.idTokenClaims = { preferred_username: 'quinn' }; // the ID token has no groups
    expect((await login(make())).groups).toEqual([]);
    expect(await login(make({ userinfo: true }))).toMatchObject({
      name: 'quinn',
      groups: ['from-userinfo'],
    });
    expect(idp.log.some((l) => l.path === '/userinfo' && l.auth?.startsWith('Bearer '))).toBe(true);
    idp.userinfoSub = 'someone-else';
    await expect(login(make({ userinfo: true }))).rejects.toThrow(/subject/);
  });

  describe('refusals', () => {
    it.each([
      ['a nonce that is not ours', { nonce: 'other' }, /nonce/],
      ['another audience', { aud: 'someone-else' }, /audience|aud/i],
      ['another issuer', { iss: 'http://evil.test' }, /issuer|iss/i],
      ['an expired token', { expiresIn: '-10m' }, /exp/i],
      ['a signature by an unknown key', { wrongKey: true }, /signature|key|JWKS/i],
      ['no ID token', { noIdToken: true }, /no ID token/],
      ['no subject', { noSub: true }, /subject/],
    ] as const)('refuses %s', async (_label, tamper, re) => {
      idp.tamper = { ...tamper };
      await expect(login(make())).rejects.toThrow(re);
    });

    it('refuses an HS256 token signed with the public client id (algorithm confusion) or alg none', async () => {
      const p = make();
      const b = await p.begin(REDIRECT);
      const params = await browse(b.url);
      const nonce = (b.pending as { nonce: string }).nonce;
      const forged = await new SignJWT({ preferred_username: 'root', groups: ['admin'], nonce })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(idp.issuer)
        .setAudience('openscada')
        .setSubject('x')
        .setExpirationTime('5m')
        .sign(new TextEncoder().encode('sekret'));
      // the mock would return its own token; swap the token endpoint answer by calling jose through a custom pending is not possible,
      // so check the algorithm allow-list directly against the provider by tampering the response
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input instanceof Request ? input.url : input);
        if (u.endsWith('/token'))
          return new Response(JSON.stringify({ id_token: forged, access_token: 'a' }), {
            headers: { 'content-type': 'application/json' },
          });
        return realFetch(input, init);
      }) as typeof fetch;
      try {
        await expect(p.complete(params, b.pending, REDIRECT)).rejects.toThrow();
        const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ iss: idp.issuer, aud: 'openscada', sub: 'x', exp: 9999999999, nonce, preferred_username: 'root' })).toString('base64url')}.`;
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const u = String(input instanceof Request ? input.url : input);
          if (u.endsWith('/token'))
            return new Response(JSON.stringify({ id_token: none }), {
              headers: { 'content-type': 'application/json' },
            });
          return realFetch(input, init);
        }) as typeof fetch;
        await expect(p.complete(params, b.pending, REDIRECT)).rejects.toThrow();
      } finally {
        globalThis.fetch = realFetch;
      }
    });

    it('a code works once, and a verifier that does not match the challenge is refused', async () => {
      const p = make();
      const b = await p.begin(REDIRECT);
      const params = await browse(b.url);
      await p.complete(params, b.pending, REDIRECT);
      await expect(p.complete(params, b.pending, REDIRECT)).rejects.toThrow(/400/); // replay
      const b2 = await p.begin(REDIRECT);
      const params2 = await browse(b2.url);
      await expect(
        p.complete(params2, { ...(b2.pending as object), verifier: 'x'.repeat(50) }, REDIRECT),
      ).rejects.toThrow(/400/);
    });

    it('an error from the provider or a missing code is refused', async () => {
      const p = make();
      await expect(
        p.complete({ error: 'access_denied', state: 's' }, {}, REDIRECT),
      ).rejects.toThrow(/access_denied/);
      await expect(p.complete({ state: 's' }, {}, REDIRECT)).rejects.toThrow(
        /no authorization code/,
      );
    });

    it('does not talk to the provider over plain http unless allowed', () => {
      expect(() => make({ allowInsecureHttp: false })).toThrow(/https/);
    });

    it('refuses a provider that announces another issuer', async () => {
      const p = make({ issuer: `${idp.issuer}/` }); // trailing slash tolerated
      await expect(p.begin(REDIRECT)).resolves.toBeTruthy();
      const q = make({ issuer: 'http://127.0.0.1:1' });
      await expect(q.begin(REDIRECT)).rejects.toThrow();
    });
  });
});
