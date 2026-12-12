import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client, InvalidCredentialsError, type Entry } from 'ldapts';
import type {
  AuthIdentity,
  AuthProviderContext,
  PasswordAuthProvider,
} from '@openscada/plugin-api';
import { fillFilter, firstRdnValue } from './filter.js';

export interface LdapOptions {
  url: string;
  startTls?: boolean;
  caFile?: string;
  rejectUnauthorized?: boolean;
  bindDn?: string;
  bindPasswordEnv?: string;
  baseDn: string;
  userFilter?: string;
  usernameAttribute?: string;
  displayNameAttribute?: string;
  groupSource?: 'memberOf' | 'search';
  groupBaseDn?: string;
  groupFilter?: string;
  groupNameAttribute?: string;
  timeoutMs?: number;
}

const asStrings = (v: unknown): string[] =>
  (Array.isArray(v) ? v : v === undefined ? [] : [v])
    .map((x) => (Buffer.isBuffer(x) ? x.toString('utf8') : typeof x === 'string' ? x : ''))
    .filter(Boolean);

/**
 * Logs in with a directory password: finds the user's entry with a service account (or
 * anonymously), then proves the password by binding **as that entry** on a separate connection.
 */
export class LdapProvider implements PasswordAuthProvider {
  readonly kind = 'password' as const;
  private readonly o: Required<
    Pick<
      LdapOptions,
      | 'userFilter'
      | 'usernameAttribute'
      | 'displayNameAttribute'
      | 'groupSource'
      | 'groupFilter'
      | 'groupNameAttribute'
      | 'timeoutMs'
    >
  > &
    LdapOptions;
  private readonly ca: Buffer | undefined;

  constructor(
    private readonly ctx: AuthProviderContext,
    options: LdapOptions,
  ) {
    this.o = {
      userFilter: '(&(objectClass=person)(uid={username}))',
      usernameAttribute: 'uid',
      displayNameAttribute: 'cn',
      groupSource: 'memberOf',
      groupFilter: '(&(objectClass=groupOfNames)(member={dn}))',
      groupNameAttribute: 'cn',
      timeoutMs: 5000,
      ...options,
    };
    this.ca = options.caFile
      ? readFileSync(path.resolve(ctx.projectDir, options.caFile))
      : undefined;
    if (options.url.startsWith('ldap://') && !options.startTls)
      ctx.logger.warn(
        'LDAP without TLS: passwords cross the network in clear text (use ldaps:// or startTls: true)',
        { provider: ctx.name },
      );
  }

  private client(): Client {
    return new Client({
      url: this.o.url,
      timeout: this.o.timeoutMs,
      connectTimeout: this.o.timeoutMs,
      strictDN: false,
      // tlsOptions make ldapts open a TLS socket at once, so only ldaps:// gets them
      // (StartTLS passes its options to startTLS() below)
      ...(this.o.url.startsWith('ldaps://')
        ? {
            tlsOptions: {
              ...(this.ca ? { ca: this.ca } : {}),
              rejectUnauthorized: this.o.rejectUnauthorized ?? true,
            },
          }
        : {}),
    });
  }

  private async open(): Promise<Client> {
    const c = this.client();
    try {
      if (this.o.startTls) {
        await c.startTLS({
          ...(this.ca ? { ca: this.ca } : {}),
          rejectUnauthorized: this.o.rejectUnauthorized ?? true,
        });
      }
      return c;
    } catch (err) {
      await c.unbind().catch(() => undefined);
      throw err;
    }
  }

  async authenticate(username: string, password: string): Promise<AuthIdentity | undefined> {
    // An empty password would be an "unauthenticated bind", which many servers accept.
    if (!username || !password || username.includes('\0') || password.includes('\0'))
      return undefined;

    const svc = await this.open();
    let entry: Entry | undefined;
    let groups: string[] = [];
    try {
      if (this.o.bindDn) {
        const pw = this.o.bindPasswordEnv ? this.ctx.env[this.o.bindPasswordEnv] : undefined;
        if (!pw)
          throw new Error(
            `the service account password is not set (environment variable ${this.o.bindPasswordEnv ?? '(bindPasswordEnv missing)'})`,
          );
        await svc.bind(this.o.bindDn, pw);
      }
      const found = await svc.search(this.o.baseDn, {
        scope: 'sub',
        filter: fillFilter(this.o.userFilter, { username }),
        attributes: [
          this.o.usernameAttribute,
          this.o.displayNameAttribute,
          ...(this.o.groupSource === 'memberOf' ? ['memberOf'] : []),
        ],
        sizeLimit: 2,
        timeLimit: Math.ceil(this.o.timeoutMs / 1000),
      });
      if (found.searchEntries.length === 0) return undefined;
      if (found.searchEntries.length > 1) {
        this.ctx.logger.warn('LDAP user filter matched several entries: login refused', {
          provider: this.ctx.name,
        });
        return undefined;
      }
      entry = found.searchEntries[0] as Entry;
    } finally {
      await svc.unbind().catch(() => undefined);
    }

    // Prove the password as the user, on its own connection.
    const usr = await this.open();
    let memberOf = asStrings(entry['memberOf']);
    try {
      try {
        await usr.bind(entry.dn, password);
      } catch (err) {
        if (err instanceof InvalidCredentialsError) return undefined;
        throw err;
      }
      // Some directories only let users read their own memberOf: ask again as the user.
      if (this.o.groupSource === 'memberOf' && memberOf.length === 0) {
        const own = await usr.search(entry.dn, {
          scope: 'base',
          filter: '(objectClass=*)',
          attributes: ['memberOf'],
          sizeLimit: 1,
        });
        memberOf = asStrings(own.searchEntries[0]?.['memberOf']);
      }
    } finally {
      await usr.unbind().catch(() => undefined);
    }

    if (this.o.groupSource === 'memberOf') {
      for (const dn of memberOf) {
        groups.push(dn);
        const cn = firstRdnValue(dn);
        if (cn) groups.push(cn);
      }
    } else {
      groups = await this.searchGroups(entry.dn);
    }
    const uid = asStrings(entry[this.o.usernameAttribute])[0] ?? username;
    const display = asStrings(entry[this.o.displayNameAttribute])[0];
    return {
      name: uid,
      groups: [...new Set(groups)],
      ...(display ? { displayName: display } : {}),
    };
  }

  private async searchGroups(userDn: string): Promise<string[]> {
    const c = await this.open();
    try {
      if (this.o.bindDn) {
        const pw = this.o.bindPasswordEnv ? this.ctx.env[this.o.bindPasswordEnv] : undefined;
        if (!pw) throw new Error('the service account password is not set');
        await c.bind(this.o.bindDn, pw);
      }
      const r = await c.search(this.o.groupBaseDn ?? this.o.baseDn, {
        scope: 'sub',
        filter: fillFilter(this.o.groupFilter, { dn: userDn }),
        attributes: [this.o.groupNameAttribute],
        sizeLimit: 500,
        timeLimit: Math.ceil(this.o.timeoutMs / 1000),
      });
      return r.searchEntries.flatMap((e) => [e.dn, ...asStrings(e[this.o.groupNameAttribute])]);
    } finally {
      await c.unbind().catch(() => undefined);
    }
  }
}
