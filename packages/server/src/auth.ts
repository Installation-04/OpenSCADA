import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ConfirmationStore,
  LoginLimiter,
  ROLES,
  SessionStore,
  UserStore,
  auditToCsv,
  isRole,
  mapRole,
  resolveProjectPath,
  roleAtLeast,
  type AuditAction,
  type AuditStore,
  type AuthConfig,
  type AuthProviderDef,
  type Role,
  type Runtime,
  type Session,
} from '@openscada/core';
import type { AuthProvider, Logger } from '@openscada/plugin-api';
import type { AuthMe, WriteResponse } from '@openscada/protocol';

/** Who is making a request. */
export interface Principal {
  name: string;
  role: Role;
  /** True for the implicit local user (`auth.mode: none`) and for anonymous visitors. */
  implicit: boolean;
  /** Anonymous visitor allowed by `allowAnonymousRead`: read-only. */
  anonymous: boolean;
  session?: Session;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | undefined;
  }
}

export interface AuthOptions {
  config: AuthConfig;
  projectDir: string;
  loopbackBind: boolean;
  secure: boolean;
  runtime: Runtime;
  logger: Logger;
  env: NodeJS.ProcessEnv;
}

const BASE_COOKIE = 'openscada_session';
const OIDC_COOKIE = 'openscada_login';
const OIDC_PENDING_MS = 10 * 60_000;
const OIDC_PENDING_MAX = 500;

interface ExternalProvider {
  def: AuthProviderDef;
  provider: AuthProvider;
}
export const WRITES_DISABLED =
  'Writes are disabled: authentication is off, so writes are only accepted when the server listens on a loopback address (enable auth.mode: local)';

const NOT_LOGGED_IN = { error: 'Authentication required' };

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export class Auth {
  readonly mode: 'none' | 'local';
  readonly users: UserStore | undefined;
  readonly sessions: SessionStore;
  readonly confirmations = new ConfirmationStore();
  private readonly limiter = new LoginLimiter();
  private readonly cookieName: string;
  private readonly audit: AuditStore;
  private readonly external: ExternalProvider[] = [];
  /** Redirect logins in progress, by `state`. */
  private readonly pendingLogins = new Map<
    string,
    { provider: string; pending: unknown; redirectUri: string; expires: number }
  >();

  constructor(private readonly o: AuthOptions) {
    this.mode = o.config.mode;
    this.cookieName = (o.secure ? '__Host-' : '') + BASE_COOKIE;
    this.audit = o.runtime.audit;
    this.sessions = new SessionStore(o.config.sessionIdleMs, o.config.sessionMaxMs);
    if (this.mode === 'local') {
      this.users = new UserStore(resolveProjectPath(o.projectDir, o.config.usersFile, o.env));
      for (const def of o.config.providers) {
        const factory = o.runtime.pluginRegistry.authProvider(def.type);
        if (!factory) throw new Error(`Unknown identity provider type "${def.type}"`);
        this.external.push({
          def,
          provider: factory.create(
            { name: def.name, logger: o.logger, env: o.env, projectDir: o.projectDir },
            def.options,
          ),
        });
      }
    }
  }

  /** Creates the first administrator from the environment when there is none (containers). */
  async bootstrap(): Promise<void> {
    if (!this.users || this.users.count() > 0) return;
    const pw = this.o.env.OPENSCADA_ADMIN_PASSWORD;
    if (pw) {
      const name = this.o.env.OPENSCADA_ADMIN_USER || 'admin';
      const r = await this.users.add(name, pw, 'admin');
      if (r.ok)
        this.o.logger.info('created the first administrator from the environment', { user: name });
      else this.o.logger.error(`OPENSCADA_ADMIN_PASSWORD was not accepted: ${r.error}`);
    } else {
      this.o.logger.warn(
        `no users yet: nobody can log in. Create an administrator with "openscada user add <project> <name> --role admin"`,
      );
    }
  }

  close(): void {
    this.sessions.close();
    for (const e of this.external)
      void e.provider.close?.().catch((err: unknown) =>
        this.o.logger.warn('identity provider close failed', {
          provider: e.def.name,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
  }

  // ---- principals ----

  private principalOf(req: FastifyRequest): Principal | undefined {
    if (this.mode === 'none') {
      return {
        name: 'anonymous',
        role: this.o.loopbackBind ? 'admin' : 'viewer',
        implicit: true,
        anonymous: !this.o.loopbackBind,
      };
    }
    const s = this.sessions.get(parseCookies(req.headers.cookie)[this.cookieName]);
    if (s) return { name: s.user, role: s.role, implicit: false, anonymous: false, session: s };
    if (this.o.config.allowAnonymousRead)
      return { name: 'anonymous', role: 'viewer', implicit: true, anonymous: true };
    return undefined;
  }

  me(req: FastifyRequest): AuthMe {
    const p = req.principal;
    return {
      authenticated: !!p && !p.anonymous,
      ...(p && !p.anonymous ? { user: { name: p.name, role: p.role } } : {}),
      canWrite: !!p && !p.anonymous && roleAtLeast(p.role, 'operator'),
    };
  }

  /** The name recorded as the actor of a change (journal, driver, audit). */
  actor(p: Principal, ip: string): string {
    return p.implicit ? `${p.name}@${ip}` : p.name;
  }

  // ---- audit ----

  record(
    p: Principal | undefined,
    ip: string,
    action: AuditAction,
    ok: boolean,
    target?: string,
    detail?: string,
    userOverride?: string,
  ): void {
    const entry = {
      time: Date.now(),
      user: userOverride ?? p?.name ?? 'anonymous',
      ip,
      action,
      ok,
      ...(target ? { target: target.slice(0, 200) } : {}),
      ...(detail ? { detail: detail.slice(0, 300) } : {}),
    };
    this.audit.append(entry).catch((err: unknown) =>
      this.o.logger.error('audit write failed', {
        error: err instanceof Error ? err.message : String(err),
        action,
      }),
    );
  }

  // ---- hooks and routes ----

  install(app: FastifyInstance): void {
    app.decorateRequest('principal', undefined);

    app.addHook('onRequest', async (req, reply) => {
      const url = req.url.split('?')[0] ?? '';
      const api = url.startsWith('/api/') || url.startsWith('/ws/');
      if (!api && url !== '/readyz') return;

      // Cross-site protection: browsers always send Origin on WebSocket upgrades and on
      // cross-origin writes. SameSite=Strict on the session cookie is the second layer.
      const origin = req.headers.origin;
      if (origin && (req.method !== 'GET' || url.startsWith('/ws/'))) {
        let ok = false;
        try {
          ok = new URL(origin).host === req.host;
        } catch {
          /* malformed Origin */
        }
        if (!ok) return this.reject(req, reply, 403, { error: 'Cross-origin request refused' });
      }

      req.principal = this.principalOf(req);
      const open =
        url === '/readyz' ||
        url === '/api/v1/info' ||
        url === '/api/v1/auth/login' ||
        url === '/api/v1/auth/providers' ||
        url.startsWith('/api/v1/auth/oidc/') ||
        url === '/api/v1/auth/me' ||
        url === '/api/v1/auth/logout';
      if (!open && !req.principal) return this.reject(req, reply, 401, NOT_LOGGED_IN);
    });

    app.addHook('onSend', async (req, reply) => {
      if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    });

    app.get('/api/v1/auth/me', async (req) => this.me(req));
    app.get('/api/v1/auth/providers', async () =>
      this.external.map((e) => ({
        name: e.def.name,
        type: e.def.type,
        kind: e.provider.kind,
        label: e.def.label ?? e.def.name,
      })),
    );

    if (this.mode !== 'local' || !this.users) return;
    const users = this.users;

    app.post(
      '/api/v1/auth/login',
      {
        schema: {
          body: {
            type: 'object',
            required: ['username', 'password'],
            additionalProperties: false,
            properties: {
              username: { type: 'string', minLength: 1, maxLength: 64 },
              password: { type: 'string', minLength: 1, maxLength: 256 },
            },
          },
        },
      },
      async (req, reply) => {
        const { username, password } = req.body as { username: string; password: string };
        const wait = this.limiter.retryAfterSec(req.ip, username);
        if (wait > 0) {
          this.record(
            undefined,
            req.ip,
            'login_failed',
            false,
            undefined,
            'too many attempts',
            username,
          );
          return reply
            .code(429)
            .header('Retry-After', String(wait))
            .send({ error: `Too many attempts, try again in ${wait} s` });
        }
        // A name that exists locally is only ever checked locally: an external directory can
        // neither shadow nor take over a local account.
        let who: { name: string; role: Role } | undefined;
        let unavailable = false;
        let refusedNoRole = false;
        if (users.get(username)) {
          who = await users.verify(username, password);
        } else {
          for (const e of this.external) {
            if (e.provider.kind !== 'password') continue;
            try {
              const id = await e.provider.authenticate(username, password);
              if (!id) continue;
              const role = mapRole(e.def, id.groups);
              if (!role) {
                refusedNoRole = true;
                this.record(
                  undefined,
                  req.ip,
                  'login_failed',
                  false,
                  undefined,
                  `${e.def.name}: no role for the user's groups`,
                  `${e.def.name}:${id.name}`,
                );
                break;
              }
              who = { name: `${e.def.name}:${id.name}`, role };
              break;
            } catch (err) {
              unavailable = true;
              this.o.logger.error('identity provider failed', {
                provider: e.def.name,
                error: err instanceof Error ? err.message : String(err),
              });
              this.record(
                undefined,
                req.ip,
                'login_failed',
                false,
                undefined,
                `${e.def.name}: identity provider unavailable`,
                username,
              );
            }
          }
        }
        if (!who) {
          if (refusedNoRole)
            return reply.code(403).send({ error: 'This account has no access to OpenSCADA' });
          if (unavailable) {
            return reply.code(503).send({ error: 'Identity provider unavailable' });
          }
          this.limiter.failure(req.ip, username);
          this.record(undefined, req.ip, 'login_failed', false, undefined, undefined, username);
          return reply.code(401).send({ error: 'Invalid user name or password' });
        }
        const user = who;
        this.limiter.success(req.ip, username);
        const { token, session } = this.sessions.create(user.name, user.role, req.ip);
        this.setCookie(reply, token);
        this.record({ ...this.sessionPrincipal(session) }, req.ip, 'login', true);
        req.principal = this.sessionPrincipal(session);
        return this.me(req);
      },
    );

    app.post('/api/v1/auth/logout', async (req, reply) => {
      const token = parseCookies(req.headers.cookie)[this.cookieName];
      const p = req.principal;
      this.sessions.destroy(token);
      this.clearCookie(reply);
      if (p && !p.anonymous) this.record(p, req.ip, 'logout', true);
      return { ok: true };
    });

    app.post(
      '/api/v1/auth/password',
      {
        schema: {
          body: {
            type: 'object',
            required: ['current', 'next'],
            additionalProperties: false,
            properties: {
              current: { type: 'string', minLength: 1, maxLength: 256 },
              next: { type: 'string', minLength: 1, maxLength: 256 },
            },
          },
        },
      },
      async (req, reply) => {
        const p = req.principal;
        if (!p || p.implicit) return reply.code(401).send(NOT_LOGGED_IN);
        if (p.name.includes(':'))
          return reply.code(422).send({
            ok: false,
            error: 'The password of this account is managed by its identity provider',
          });
        const { current, next } = req.body as { current: string; next: string };
        const wait = this.limiter.retryAfterSec(req.ip, p.name);
        if (wait > 0)
          return reply
            .code(429)
            .header('Retry-After', String(wait))
            .send({ error: `Too many attempts, try again in ${wait} s` });
        if (!(await users.verify(p.name, current))) {
          this.limiter.failure(req.ip, p.name);
          this.record(p, req.ip, 'password_change', false, p.name, 'wrong current password');
          return reply.code(422).send({ ok: false, error: 'Current password is incorrect' });
        }
        const r = await users.setPassword(p.name, next);
        if (!r.ok) return reply.code(422).send({ ok: false, error: r.error });
        // every session of this user ends; the caller immediately gets a fresh one
        this.sessions.destroyUser(p.name);
        const info = users.get(p.name);
        if (info) {
          const fresh = this.sessions.create(info.name, info.role, req.ip);
          this.setCookie(reply, fresh.token);
        }
        this.record(p, req.ip, 'password_change', true, p.name);
        return { ok: true };
      },
    );

    // ---- redirect providers (OpenID Connect) ----
    const redirectProvider = (name: string) => {
      const e = this.external.find((x) => x.def.name === name);
      return e && e.provider.kind === 'redirect' ? { def: e.def, provider: e.provider } : undefined;
    };
    const redirectUriOf = (req: FastifyRequest, name: string) =>
      `${req.protocol}://${req.host}/api/v1/auth/oidc/${name}/callback`;

    app.get('/api/v1/auth/oidc/:name/login', async (req, reply) => {
      const { name } = req.params as { name: string };
      const e = redirectProvider(name);
      if (!e) return reply.code(404).send({ error: 'Unknown identity provider' });
      const now = Date.now();
      for (const [k, v] of this.pendingLogins) if (v.expires < now) this.pendingLogins.delete(k);
      if (this.pendingLogins.size >= OIDC_PENDING_MAX)
        return reply
          .code(429)
          .header('Retry-After', '60')
          .send({ error: 'Too many logins in progress' });
      const redirectUri = redirectUriOf(req, name);
      try {
        const begin = await e.provider.begin(redirectUri);
        this.pendingLogins.set(begin.state, {
          provider: name,
          pending: begin.pending,
          redirectUri,
          expires: now + OIDC_PENDING_MS,
        });
        reply.header(
          'Set-Cookie',
          `${OIDC_COOKIE}=${begin.state}; Path=/api/v1/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=${OIDC_PENDING_MS / 1000}${this.o.secure ? '; Secure' : ''}`,
        );
        return reply.redirect(begin.url, 302);
      } catch (err) {
        this.o.logger.error('identity provider failed to start a login', {
          provider: name,
          error: err instanceof Error ? err.message : String(err),
        });
        this.record(
          undefined,
          req.ip,
          'login_failed',
          false,
          undefined,
          `${name}: unavailable`,
          `${name}:?`,
        );
        return reply.redirect('/?login=unavailable', 302);
      }
    });

    app.get('/api/v1/auth/oidc/:name/callback', async (req, reply) => {
      const { name } = req.params as { name: string };
      const e = redirectProvider(name);
      if (!e) return reply.code(404).send({ error: 'Unknown identity provider' });
      const params: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.query as Record<string, unknown>))
        if (typeof v === 'string') params[k] = v.slice(0, 4096);
      const state = params.state ?? '';
      const cookieState = parseCookies(req.headers.cookie)[OIDC_COOKIE];
      const entry = this.pendingLogins.get(state);
      this.pendingLogins.delete(state);
      reply.header(
        'Set-Cookie',
        `${OIDC_COOKIE}=; Path=/api/v1/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=0${this.o.secure ? '; Secure' : ''}`,
      );
      const fail = (why: string, user = `${name}:?`) => {
        this.record(undefined, req.ip, 'login_failed', false, undefined, `${name}: ${why}`, user);
        return reply.redirect('/?login=failed', 302);
      };
      if (!entry || entry.provider !== name || entry.expires < Date.now() || cookieState !== state)
        return fail('unknown or expired login');
      let id;
      try {
        id = await e.provider.complete(params, entry.pending, entry.redirectUri);
      } catch (err) {
        this.o.logger.warn('identity provider refused a login', {
          provider: name,
          error: err instanceof Error ? err.message : String(err),
        });
        return fail('login refused');
      }
      const role = mapRole(e.def, id.groups);
      if (!role) {
        this.record(
          undefined,
          req.ip,
          'login_failed',
          false,
          undefined,
          `${name}: no role for the user's groups`,
          `${name}:${id.name}`,
        );
        return reply.redirect('/?login=noaccess', 302);
      }
      const { token, session } = this.sessions.create(`${name}:${id.name}`, role, req.ip);
      this.setCookie(reply, token);
      this.record(this.sessionPrincipal(session), req.ip, 'login', true);
      return reply.redirect('/', 302);
    });

    // ---- user management (admin) ----
    const admin = async (req: FastifyRequest, reply: FastifyReply) => {
      if (this.need(req, reply, 'admin', 'denied', 'users')) return false;
      return true;
    };
    app.get('/api/v1/users', async (req, reply) =>
      (await admin(req, reply)) ? users.list() : reply,
    );
    app.post(
      '/api/v1/users',
      {
        schema: {
          body: {
            type: 'object',
            required: ['name', 'password', 'role'],
            additionalProperties: false,
            properties: {
              name: { type: 'string', maxLength: 64 },
              password: { type: 'string', maxLength: 256 },
              role: { enum: [...ROLES] },
            },
          },
        },
      },
      async (req, reply) => {
        if (!(await admin(req, reply))) return reply;
        const b = req.body as { name: string; password: string; role: Role };
        const r = await users.add(b.name, b.password, b.role);
        this.record(
          req.principal,
          req.ip,
          'user_add',
          r.ok,
          b.name,
          r.ok ? `role ${b.role}` : r.error,
        );
        return r.ok
          ? reply.code(201).send(r.value)
          : reply.code(422).send({ ok: false, error: r.error });
      },
    );
    app.patch(
      '/api/v1/users/:name',
      {
        schema: {
          body: {
            type: 'object',
            additionalProperties: false,
            minProperties: 1,
            properties: {
              role: { enum: [...ROLES] },
              disabled: { type: 'boolean' },
              password: { type: 'string', maxLength: 256 },
            },
          },
        },
      },
      async (req, reply) => {
        if (!(await admin(req, reply))) return reply;
        const { name } = req.params as { name: string };
        const b = req.body as { role?: Role; disabled?: boolean; password?: string };
        const before = users.get(name);
        if (!before) return reply.code(404).send({ ok: false, error: 'Unknown user' });
        const changes: string[] = [];
        let error: string | undefined;
        if (b.role !== undefined && isRole(b.role)) {
          const r = users.setRole(name, b.role);
          if (r.ok) changes.push(`role ${before.role}→${b.role}`);
          else error = r.error;
        }
        if (!error && b.disabled !== undefined) {
          const r = users.setDisabled(name, b.disabled);
          if (r.ok) changes.push(b.disabled ? 'disabled' : 'enabled');
          else error = r.error;
        }
        if (!error && b.password !== undefined) {
          const r = await users.setPassword(name, b.password);
          if (r.ok) changes.push('password reset');
          else error = r.error;
        }
        if (changes.length) this.sessions.destroyUser(name);
        this.record(
          req.principal,
          req.ip,
          'user_update',
          !error,
          name,
          error ?? changes.join(', '),
        );
        return error
          ? reply.code(422).send({ ok: false, error })
          : { ok: true, user: users.get(name) };
      },
    );
    app.delete('/api/v1/users/:name', async (req, reply) => {
      if (!(await admin(req, reply))) return reply;
      const { name } = req.params as { name: string };
      const r = users.remove(name);
      if (r.ok) this.sessions.destroyUser(name);
      this.record(req.principal, req.ip, 'user_remove', r.ok, name, r.ok ? undefined : r.error);
      return r.ok
        ? { ok: true }
        : reply.code(r.error === 'Unknown user' ? 404 : 422).send({ ok: false, error: r.error });
    });
  }

  /** Audit trail endpoint (JSON or CSV), admin only. */
  installAudit(app: FastifyInstance): void {
    app.get(
      '/api/v1/audit',
      {
        schema: {
          querystring: {
            type: 'object',
            properties: {
              from: { type: 'string', maxLength: 40 },
              to: { type: 'string', maxLength: 40 },
              user: { type: 'string', maxLength: 64 },
              action: { type: 'string', maxLength: 40 },
              limit: { type: 'integer', minimum: 1, maximum: 5000 },
              format: { enum: ['json', 'csv'] },
            },
          },
        },
      },
      async (req, reply) => {
        if (this.need(req, reply, 'admin', 'denied', 'audit')) return reply;
        const q = req.query as Record<string, string | number | undefined>;
        const t = (v: string | number | undefined) =>
          v === undefined ? undefined : /^\d+$/.test(String(v)) ? Number(v) : Date.parse(String(v));
        const from = t(q.from);
        const to = t(q.to);
        if (Number.isNaN(from) || Number.isNaN(to))
          return reply.code(400).send({ error: 'from/to must be ISO 8601 dates or epoch ms' });
        const rows = await this.audit.query({
          ...(from !== undefined ? { from } : {}),
          ...(to !== undefined ? { to } : {}),
          ...(q.user ? { user: String(q.user) } : {}),
          ...(q.action ? { action: String(q.action) as AuditAction } : {}),
          limit: Number(q.limit ?? (q.format === 'csv' ? 5000 : 200)),
        });
        if (q.format === 'csv') {
          return reply
            .type('text/csv; charset=utf-8')
            .header('content-disposition', 'attachment; filename="audit.csv"')
            .send(auditToCsv(rows));
        }
        return rows;
      },
    );
  }

  /**
   * Replies 403 and returns true when the caller lacks `min`. Denials are audited.
   * With auth off on a non-loopback bind every action beyond reading is refused.
   */
  need(
    req: FastifyRequest,
    reply: FastifyReply,
    min: Role,
    action: AuditAction,
    target?: string,
  ): boolean {
    const p = req.principal;
    if (p && roleAtLeast(p.role, min)) return false;
    this.record(p, req.ip, action, false, target, `requires ${min}`);
    if (this.mode === 'none') {
      reply.code(403).send({ ok: false, error: WRITES_DISABLED });
    } else {
      reply.code(403).send({ ok: false, error: `Forbidden: requires the ${min} role` });
    }
    return true;
  }

  /** Server-side write policy: role, per-tag role, confirmation. Returns the final outcome. */
  async write(
    p: Principal,
    ip: string,
    tag: string,
    value: unknown,
    confirmToken: string | undefined,
  ): Promise<{ status: number; body: WriteResponse }> {
    const rt = this.o.runtime;
    const refuse = (status: number, error: string, detail = error) => {
      this.record(p, ip, 'write_denied', false, tag, detail);
      return { status, body: { ok: false, error } };
    };
    if (!roleAtLeast(p.role, 'operator')) {
      return this.mode === 'none'
        ? refuse(403, WRITES_DISABLED)
        : refuse(403, 'Forbidden: requires the operator role', 'requires operator');
    }
    const def = rt.registry.def(tag);
    const need = def?.writeRole ?? 'operator';
    if (!roleAtLeast(p.role, need))
      return refuse(403, `Forbidden: this tag requires the ${need} role`, `requires ${need}`);

    if (def?.confirm) {
      if (!confirmToken) {
        const c = this.confirmations.issue(this.actor(p, ip), tag, value);
        this.record(p, ip, 'write_confirm_requested', true, tag, `value ${shortValue(value)}`);
        return {
          status: 409,
          body: {
            ok: false,
            error: 'Confirmation required',
            confirmRequired: true,
            confirmToken: c.token,
            expiresInSec: Math.round(c.expiresInMs / 1000),
          },
        };
      }
      if (!this.confirmations.consume(confirmToken, this.actor(p, ip), tag, value))
        return refuse(
          422,
          'Confirmation expired or invalid: repeat the command',
          'bad confirmation',
        );
    }

    const res = await rt.write(tag, value, this.actor(p, ip));
    this.record(
      p,
      ip,
      'write',
      res.ok,
      tag,
      res.ok
        ? `value ${shortValue(value)}`
        : `value ${shortValue(value)}: ${res.error ?? 'failed'}`,
    );
    return { status: res.ok ? 200 : 422, body: res };
  }

  // ---- helpers ----

  /** Answers an error; a refused WebSocket upgrade must also release its socket. */
  private reject(req: FastifyRequest, reply: FastifyReply, code: number, body: unknown) {
    if (req.headers.upgrade) {
      reply.header('Connection', 'close');
      const socket = req.raw.socket;
      reply.raw.once('finish', () => setImmediate(() => socket.destroy()));
      setTimeout(() => socket.destroy(), 2000).unref();
    }
    return reply.code(code).send(body);
  }

  private sessionPrincipal(s: Session): Principal {
    return { name: s.user, role: s.role, implicit: false, anonymous: false, session: s };
  }

  private setCookie(reply: FastifyReply, token: string): void {
    reply.header(
      'Set-Cookie',
      `${this.cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(
        this.o.config.sessionMaxMs / 1000,
      )}${this.o.secure ? '; Secure' : ''}`,
    );
  }

  private clearCookie(reply: FastifyReply): void {
    reply.header(
      'Set-Cookie',
      `${this.cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${this.o.secure ? '; Secure' : ''}`,
    );
  }
}

function shortValue(v: unknown): string {
  const s = typeof v === 'string' ? JSON.stringify(v) : String(v);
  return s.length > 80 ? `${s.slice(0, 77)}...` : s;
}
