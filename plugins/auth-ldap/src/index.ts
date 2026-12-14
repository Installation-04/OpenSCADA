import { definePlugin, type AuthProviderFactory } from '@openscada/plugin-api';
import { LdapProvider, type LdapOptions } from './provider.js';

export * from './filter.js';
export * from './provider.js';

export const ldapOptionsSchema = {
  type: 'object',
  required: ['url', 'baseDn'],
  additionalProperties: false,
  properties: {
    url: {
      type: 'string',
      pattern: '^ldaps?://',
      description: 'ldaps://host:636 (or ldap://host:389 with startTls)',
    },
    startTls: { type: 'boolean', default: false },
    caFile: {
      type: 'string',
      minLength: 1,
      description: 'PEM CA bundle, relative to the project directory',
    },
    rejectUnauthorized: { type: 'boolean', default: true },
    bindDn: {
      type: 'string',
      description: 'Service account used to find the user (omit for an anonymous search)',
    },
    bindPasswordEnv: {
      type: 'string',
      pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
      description: 'Environment variable holding the service account password',
    },
    baseDn: { type: 'string', minLength: 1 },
    userFilter: {
      type: 'string',
      description: 'Search filter; {username} is replaced by the escaped login name',
    },
    usernameAttribute: { type: 'string', default: 'uid' },
    displayNameAttribute: { type: 'string', default: 'cn' },
    groupSource: { enum: ['memberOf', 'search'], default: 'memberOf' },
    groupBaseDn: { type: 'string' },
    groupFilter: {
      type: 'string',
      description: 'Group search filter; {dn} is replaced by the escaped user DN',
    },
    groupNameAttribute: { type: 'string', default: 'cn' },
    timeoutMs: { type: 'integer', minimum: 500, maximum: 60000, default: 5000 },
  },
} as const;

export const ldapFactory: AuthProviderFactory = {
  type: 'ldap',
  optionsSchema: ldapOptionsSchema as unknown as Record<string, unknown>,
  create: (ctx, options) => new LdapProvider(ctx, options as unknown as LdapOptions),
};

export default definePlugin({
  register(host) {
    host.registerAuthProvider(ldapFactory);
  },
});
