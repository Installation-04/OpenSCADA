import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type {
  AuthIdentity,
  AuthProviderContext,
  RedirectAuthProvider,
} from '@openscada/plugin-api';

export interface OidcOptions {
  issuer: string;
  clientId: string;
  clientSecretEnv?: string;
  scopes?: string[];
  usernameClaim?: string;
  groupsClaim?: string;
  /** Also read the claims from the userinfo endpoint (some providers keep groups there). */
  userinfo?: boolean;
  /** Redirect URI as registered at the provider; default: this server's callback URL. */
  redirectUri?: string;
  /** Accept `http://` endpoints (development only). */
  allowInsecureHttp?: boolean;
  clockToleranceSec?: number;
  timeoutMs?: number;
}

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
}

interface Pending {
  nonce: string;
  verifier: string;
}

const b64u = (b: Buffer) => b.toString('base64url');
const DISCOVERY_TTL_MS = 60 * 60_000;

/** Value at a dotted path (`realm_access.roles`), as a list of strings. */
export function claimValues(claims: Record<string, unknown>, claim: string): string[] {
  let v: unknown = claims[claim];
  if (v === undefined) {
    v = claim
      .split('.')
      .reduce<unknown>(
        (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
        claims,
      );
  }
  return (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
    .filter((x): x is string | number => typeof x === 'string' || typeof x === 'number')
    .map(String);
}

/**
 * OpenID Connect "authorization code with PKCE" for a confidential or public client. The ID
 * token's signature, issuer, audience, expiry and nonce are all checked; the server never sees
 * the user's password.
 */
export class OidcProvider implements RedirectAuthProvider {
  readonly kind = 'redirect' as const;
  readonly label: string;
  private disc: { value: Discovery; fetchedAt: number } | undefined;
  private jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

  constructor(
    private readonly ctx: AuthProviderContext,
    private readonly o: OidcOptions,
  ) {
    this.label = ctx.name;
    if (!o.allowInsecureHttp && !o.issuer.startsWith('https://'))
      throw new Error(
        'the OIDC issuer must be an https:// URL (allowInsecureHttp: true is for development only)',
      );
  }

  private secret(): string | undefined {
    if (!this.o.clientSecretEnv) return undefined;
    const v = this.ctx.env[this.o.clientSecretEnv];
    if (!v)
      throw new Error(
        `the client secret is not set (environment variable ${this.o.clientSecretEnv})`,
      );
    return v;
  }

  private async getJson(url: string, init?: RequestInit): Promise<unknown> {
    const res = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(this.o.timeoutMs ?? 5000),
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`${new URL(url).pathname}: HTTP ${res.status}`);
    return res.json();
  }

  private requireSecure(url: string, what: string): void {
    if (!this.o.allowInsecureHttp && !url.startsWith('https://'))
      throw new Error(`${what} is not an https:// URL`);
  }

  private async discovery(): Promise<Discovery> {
    if (this.disc && Date.now() - this.disc.fetchedAt < DISCOVERY_TTL_MS) return this.disc.value;
    const base = this.o.issuer.replace(/\/+$/, '');
    const d = (await this.getJson(
      `${base}/.well-known/openid-configuration`,
    )) as Partial<Discovery>;
    if (d.issuer !== this.o.issuer && d.issuer !== base)
      throw new Error(
        `the provider announces issuer "${String(d.issuer)}", expected "${this.o.issuer}"`,
      );
    for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
      if (typeof d[k] !== 'string') throw new Error(`discovery document has no ${k}`);
      this.requireSecure(d[k], k);
    }
    this.disc = { value: d as Discovery, fetchedAt: Date.now() };
    this.jwks = createRemoteJWKSet(new URL(d.jwks_uri as string), {
      timeoutDuration: this.o.timeoutMs ?? 5000,
    });
    return this.disc.value;
  }

  async begin(
    redirectUriDefault: string,
  ): Promise<{ url: string; state: string; pending: Pending }> {
    const d = await this.discovery();
    const state = b64u(randomBytes(32));
    const nonce = b64u(randomBytes(32));
    const verifier = b64u(randomBytes(48));
    const u = new URL(d.authorization_endpoint);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', this.o.clientId);
    u.searchParams.set('redirect_uri', this.o.redirectUri ?? redirectUriDefault);
    u.searchParams.set('scope', (this.o.scopes ?? ['openid', 'profile', 'email']).join(' '));
    u.searchParams.set('state', state);
    u.searchParams.set('nonce', nonce);
    u.searchParams.set('code_challenge', b64u(createHash('sha256').update(verifier).digest()));
    u.searchParams.set('code_challenge_method', 'S256');
    return { url: u.toString(), state, pending: { nonce, verifier } };
  }

  async complete(
    params: Record<string, string>,
    pending: unknown,
    redirectUriDefault: string,
  ): Promise<AuthIdentity> {
    const p = pending as Pending;
    if (params.error) throw new Error(`the provider refused the login: ${params.error}`);
    if (!params.code) throw new Error('no authorization code');
    const d = await this.discovery();
    const secret = this.secret();

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: this.o.redirectUri ?? redirectUriDefault,
      client_id: this.o.clientId,
      code_verifier: p.verifier,
    });
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    };
    if (secret) {
      const post = (d.token_endpoint_auth_methods_supported ?? ['client_secret_basic']).every(
        (m) => m === 'client_secret_post',
      );
      if (post) body.set('client_secret', secret);
      else
        headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(this.o.clientId)}:${encodeURIComponent(secret)}`).toString('base64')}`;
    }
    const tok = (await this.getJson(d.token_endpoint, { method: 'POST', headers, body })) as {
      id_token?: string;
      access_token?: string;
    };
    if (!tok.id_token) throw new Error('the provider returned no ID token');

    const { payload } = await jwtVerify(tok.id_token, this.jwks!, {
      issuer: d.issuer,
      audience: this.o.clientId,
      clockTolerance: this.o.clockToleranceSec ?? 60,
      algorithms: [
        'RS256',
        'RS384',
        'RS512',
        'PS256',
        'PS384',
        'PS512',
        'ES256',
        'ES384',
        'ES512',
        'EdDSA',
      ],
    });
    if (payload.nonce !== p.nonce) throw new Error('the ID token nonce does not match this login');
    if (!payload.sub) throw new Error('the ID token has no subject');

    let claims: Record<string, unknown> = { ...(payload as JWTPayload) };
    if (this.o.userinfo && d.userinfo_endpoint && tok.access_token) {
      this.requireSecure(d.userinfo_endpoint, 'userinfo_endpoint');
      const ui = (await this.getJson(d.userinfo_endpoint, {
        headers: { authorization: `Bearer ${tok.access_token}` },
      })) as Record<string, unknown>;
      if (ui.sub !== payload.sub) throw new Error('userinfo subject does not match the ID token');
      claims = { ...ui, ...claims }; // the ID token wins
    }

    const nameClaim = this.o.usernameClaim ?? 'preferred_username';
    const raw = claimValues(claims, nameClaim)[0] ?? payload.sub;
    // control characters (they could forge audit lines or log entries) are dropped
    const name = [...raw]
      .filter((ch) => ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f)
      .join('')
      .trim()
      .slice(0, 64);
    if (!name) throw new Error(`the ID token has no usable "${nameClaim}"`);
    const display = typeof claims.name === 'string' ? claims.name : undefined;
    return {
      name,
      groups: claimValues(claims, this.o.groupsClaim ?? 'groups'),
      ...(display ? { displayName: display } : {}),
    };
  }
}
