import { describe, expect, it } from 'vitest';
import type { AuthProviderContext } from '@openscada/plugin-api';
import {
  LdapProvider,
  escapeFilterValue,
  fillFilter,
  firstRdnValue,
  type LdapOptions,
} from '../src/index.js';

const URL_ = process.env.OPENSCADA_TEST_LDAP_URL; // ldap://127.0.0.1:3389  (see test/ldap-up.sh)
const LDAPS = process.env.OPENSCADA_TEST_LDAPS_URL; // ldaps://localhost:3636
const CA = process.env.OPENSCADA_TEST_LDAP_CA; // CA certificate of that server

const warnings: string[] = [];
const ctx = (env: NodeJS.ProcessEnv = { LDAP_PW: 'reader-pw' }): AuthProviderContext => ({
  name: 'corp',
  logger: { debug() {}, info() {}, warn: (m) => void warnings.push(m), error() {} },
  env,
  projectDir: '/',
});

describe('filter escaping (RFC 4515)', () => {
  it('escapes every filter metacharacter', () => {
    expect(escapeFilterValue('a*b(c)d\\e\0f')).toBe('a\\2ab\\28c\\29d\\5ce\\00f');
    expect(escapeFilterValue('alice')).toBe('alice');
    expect(escapeFilterValue('é ü')).toBe('é ü');
  });
  it('fills placeholders with escaped values and leaves unknown ones', () => {
    expect(fillFilter('(&(uid={username})(x={other}))', { username: '*)(uid=*' })).toBe(
      '(&(uid=\\2a\\29\\28uid=\\2a)(x={other}))',
    );
  });
  it('reads the first RDN of a DN', () => {
    expect(firstRdnValue('cn=scada-admins,ou=groups,dc=plant,dc=test')).toBe('scada-admins');
    expect(firstRdnValue('CN=Plant\\, Operators,OU=Groups,DC=corp')).toBe('Plant, Operators');
    expect(firstRdnValue('nonsense')).toBeUndefined();
  });
});

const base: LdapOptions = {
  url: URL_ ?? '',
  baseDn: 'ou=people,dc=plant,dc=test',
  bindDn: 'uid=reader,ou=people,dc=plant,dc=test',
  bindPasswordEnv: 'LDAP_PW',
  timeoutMs: 4000,
};
const make = (o: Partial<LdapOptions> = {}, env?: NodeJS.ProcessEnv) =>
  new LdapProvider(ctx(env), { ...base, ...o });

describe.skipIf(!URL_)('LDAP provider against a real OpenLDAP', () => {
  it('logs in a user and returns the groups as names and as DNs (memberOf)', async () => {
    const id = await make().authenticate('alice', 'alice-pw');
    expect(id?.name).toBe('alice');
    expect(id?.displayName).toBe('Alice Admin');
    expect(id?.groups).toContain('scada-admins');
    expect(id?.groups).toContain('cn=scada-admins,ou=groups,dc=plant,dc=test');
    const bob = await make().authenticate('bob', 'bob-pw');
    expect(bob?.groups.filter((g) => !g.includes('=')).sort()).toEqual([
      'scada-operators',
      'scada-viewers',
    ]);
  });

  it('reads the groups by searching the group entries as well', async () => {
    const id = await make({
      groupSource: 'search',
      groupBaseDn: 'ou=groups,dc=plant,dc=test',
    }).authenticate('dave', 'dave-pw');
    expect(id?.groups).toContain('scada-viewers');
    expect(id?.groups).not.toContain('scada-admins');
  });

  it('a user without groups logs in with no groups', async () => {
    const id = await make().authenticate('carol', 'carol-pw');
    expect(id).toMatchObject({ name: 'carol', groups: [] });
  });

  it('refuses a wrong password, an unknown user and an empty password', async () => {
    const p = make();
    expect(await p.authenticate('alice', 'wrong')).toBeUndefined();
    expect(await p.authenticate('nobody', 'x')).toBeUndefined();
    expect(await p.authenticate('alice', '')).toBeUndefined(); // would be an anonymous bind
    expect(await p.authenticate('', 'alice-pw')).toBeUndefined();
    expect(await p.authenticate('alice\0', 'alice-pw')).toBeUndefined();
  });

  it('is not fooled by filter injection', async () => {
    const p = make();
    for (const u of ['*', 'a*', '*)(uid=*', 'alice)(|(uid=*', 'alice)(uid=alice', '\\2a']) {
      expect(await p.authenticate(u, 'alice-pw'), u).toBeUndefined();
      expect(await p.authenticate(u, 'bob-pw'), u).toBeUndefined();
    }
  });

  it('refuses a login whose filter matches several entries', async () => {
    warnings.length = 0;
    expect(
      await make({ userFilter: '(objectClass=inetOrgPerson)' }).authenticate('alice', 'alice-pw'),
    ).toBeUndefined();
    expect(warnings.join()).toContain('several entries');
  });

  it('an anonymous search of a directory that hides its entries is a configuration error', async () => {
    const anon: LdapOptions = { url: base.url, baseDn: base.baseDn, timeoutMs: 4000 };
    await expect(new LdapProvider(ctx(), anon).authenticate('alice', 'alice-pw')).rejects.toThrow();
  });

  it('reports a broken setup as an error, not as a wrong password', async () => {
    await expect(
      make({}, { LDAP_PW: 'wrong' }).authenticate('alice', 'alice-pw'),
    ).rejects.toThrow();
    await expect(make({}, {}).authenticate('alice', 'alice-pw')).rejects.toThrow(/LDAP_PW/);
    await expect(
      make({ url: 'ldap://127.0.0.1:1', timeoutMs: 1000 }).authenticate('alice', 'alice-pw'),
    ).rejects.toThrow();
  });

  it('warns about a clear-text connection', () => {
    warnings.length = 0;
    make();
    expect(warnings.join()).toContain('without TLS');
    warnings.length = 0;
    make({ startTls: true });
    expect(warnings).toEqual([]);
  });
});

describe.skipIf(!LDAPS || !CA)('LDAP provider over TLS', () => {
  const tls = (o: Partial<LdapOptions>) => make({ url: LDAPS!, ...o });
  it('ldaps:// works when the CA is given', async () => {
    expect((await tls({ caFile: CA! }).authenticate('bob', 'bob-pw'))?.name).toBe('bob');
  });
  it('StartTLS works when the CA is given', async () => {
    const id = await make({
      url: URL_!.replace('127.0.0.1', 'localhost'),
      startTls: true,
      caFile: CA!,
    }).authenticate('alice', 'alice-pw');
    expect(id?.name).toBe('alice');
  });
  it('refuses an untrusted certificate by default, and accepts it only when told to', async () => {
    await expect(tls({}).authenticate('bob', 'bob-pw')).rejects.toThrow();
    expect((await tls({ rejectUnauthorized: false }).authenticate('bob', 'bob-pw'))?.name).toBe(
      'bob',
    );
  });
  it('refuses a certificate for another host name', async () => {
    await expect(
      tls({ url: LDAPS!.replace('localhost', '127.0.0.1'), caFile: CA! }).authenticate(
        'bob',
        'bob-pw',
      ),
    ).rejects.toThrow();
  });
});
