import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair, type JWK, type KeyLike } from 'jose';

export interface MockUser {
  sub: string;
  claims: Record<string, unknown>;
}

export interface Tamper {
  nonce?: string;
  aud?: string;
  iss?: string;
  expiresIn?: string;
  /** Sign with a key that is not in the JWKS. */
  wrongKey?: boolean;
  /** Return no id_token at all. */
  noIdToken?: boolean;
  /** Omit the subject. */
  noSub?: boolean;
}

/**
 * A small OpenID Connect provider: discovery, JWKS, authorization endpoint (approves at once),
 * token endpoint (PKCE S256, one-time codes, client authentication) and userinfo.
 */
export class MockIdp {
  private server!: http.Server;
  private key!: KeyLike;
  private otherKey!: KeyLike;
  private jwk!: JWK;
  private readonly codes = new Map<
    string,
    { user: MockUser; nonce: string; challenge: string; redirectUri: string; clientId: string }
  >();
  readonly tokens = new Map<string, MockUser>();
  issuer = '';
  user: MockUser = { sub: 'u1', claims: { preferred_username: 'olga', groups: ['operators'] } };
  tamper: Tamper = {};
  clientId = 'openscada';
  clientSecret: string | undefined = 'sekret';
  authMethods: string[] | undefined;
  /** Claims of the ID token when they differ from those of userinfo. */
  idTokenClaims: Record<string, unknown> | undefined;
  /** Subject answered by userinfo when it must differ from the ID token's. */
  userinfoSub: string | undefined;
  log: Array<{ path: string; body?: string; auth?: string }> = [];

  async start(): Promise<void> {
    const kp = await generateKeyPair('RS256', { extractable: true });
    this.key = kp.privateKey;
    this.jwk = { ...(await exportJWK(kp.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    this.otherKey = (await generateKeyPair('RS256', { extractable: true })).privateKey;
    this.server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): Promise<void> {
    return new Promise((r) => this.server.close(() => r()));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.issuer);
    let body = '';
    for await (const c of req) body += (c as Buffer).toString();
    this.log.push({
      path: url.pathname,
      ...(body ? { body } : {}),
      ...(req.headers.authorization ? { auth: req.headers.authorization } : {}),
    });
    const json = (code: number, o: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (url.pathname === '/.well-known/openid-configuration')
      return json(200, {
        issuer: this.tamper.iss === undefined ? this.issuer : this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        jwks_uri: `${this.issuer}/jwks`,
        userinfo_endpoint: `${this.issuer}/userinfo`,
        ...(this.authMethods ? { token_endpoint_auth_methods_supported: this.authMethods } : {}),
      });
    if (url.pathname === '/jwks') return json(200, { keys: [this.jwk] });
    if (url.pathname === '/authorize') {
      const q = url.searchParams;
      if (
        q.get('response_type') !== 'code' ||
        q.get('code_challenge_method') !== 'S256' ||
        !q.get('code_challenge') ||
        q.get('client_id') !== this.clientId
      )
        return json(400, { error: 'invalid_request' });
      const code = randomBytes(16).toString('hex');
      this.codes.set(code, {
        user: this.user,
        nonce: q.get('nonce') ?? '',
        challenge: q.get('code_challenge') as string,
        redirectUri: q.get('redirect_uri') ?? '',
        clientId: q.get('client_id') as string,
      });
      const back = new URL(q.get('redirect_uri') as string);
      back.searchParams.set('code', code);
      back.searchParams.set('state', q.get('state') ?? '');
      res.writeHead(302, { location: back.toString() });
      return void res.end();
    }
    if (url.pathname === '/token') {
      const f = new URLSearchParams(body);
      const entry = this.codes.get(f.get('code') ?? '');
      this.codes.delete(f.get('code') ?? ''); // one-time
      const basic = req.headers.authorization?.startsWith('Basic ')
        ? Buffer.from(req.headers.authorization.slice(6), 'base64').toString()
        : undefined;
      const secretOk =
        this.clientSecret === undefined ||
        basic === `${encodeURIComponent(this.clientId)}:${encodeURIComponent(this.clientSecret)}` ||
        f.get('client_secret') === this.clientSecret;
      if (!secretOk) return json(401, { error: 'invalid_client' });
      if (!entry || f.get('grant_type') !== 'authorization_code')
        return json(400, { error: 'invalid_grant' });
      if (f.get('redirect_uri') !== entry.redirectUri || f.get('client_id') !== entry.clientId)
        return json(400, { error: 'invalid_grant' });
      const challenge = createHash('sha256')
        .update(f.get('code_verifier') ?? '')
        .digest('base64url');
      if (challenge !== entry.challenge)
        return json(400, { error: 'invalid_grant', error_description: 'PKCE' });
      const access = randomBytes(16).toString('hex');
      this.tokens.set(access, entry.user);
      if (this.tamper.noIdToken) return json(200, { access_token: access, token_type: 'Bearer' });
      const jwt = new SignJWT({
        ...(this.idTokenClaims ?? entry.user.claims),
        nonce: this.tamper.nonce ?? entry.nonce,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(this.tamper.iss ?? this.issuer)
        .setAudience(this.tamper.aud ?? this.clientId)
        .setIssuedAt()
        .setExpirationTime(this.tamper.expiresIn ?? '5m');
      if (!this.tamper.noSub) jwt.setSubject(entry.user.sub);
      const idToken = await jwt.sign(this.tamper.wrongKey ? this.otherKey : this.key);
      return json(200, { id_token: idToken, access_token: access, token_type: 'Bearer' });
    }
    if (url.pathname === '/userinfo') {
      const u = this.tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
      return u
        ? json(200, { ...u.claims, sub: this.userinfoSub ?? u.sub })
        : json(401, { error: 'invalid_token' });
    }
    json(404, {});
  }
}
