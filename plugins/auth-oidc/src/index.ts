import { definePlugin, type AuthProviderFactory } from '@openscada/plugin-api';
import { OidcProvider, type OidcOptions } from './provider.js';

export * from './provider.js';

export const oidcOptionsSchema = {
  type: 'object',
  required: ['issuer', 'clientId'],
  additionalProperties: false,
  properties: {
    issuer: {
      type: 'string',
      pattern: '^https?://',
      description: 'Issuer URL (the provider publishes /.well-known/openid-configuration there)',
    },
    clientId: { type: 'string', minLength: 1 },
    clientSecretEnv: {
      type: 'string',
      pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
      description: 'Environment variable holding the client secret (omit for a public client)',
    },
    scopes: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1 },
    usernameClaim: { type: 'string', default: 'preferred_username' },
    groupsClaim: {
      type: 'string',
      default: 'groups',
      description: 'Claim with the groups or roles; a dotted path works (realm_access.roles)',
    },
    userinfo: { type: 'boolean', default: false },
    redirectUri: { type: 'string', pattern: '^https?://' },
    allowInsecureHttp: { type: 'boolean', default: false },
    clockToleranceSec: { type: 'integer', minimum: 0, maximum: 600, default: 60 },
    timeoutMs: { type: 'integer', minimum: 500, maximum: 60000, default: 5000 },
  },
} as const;

export const oidcFactory: AuthProviderFactory = {
  type: 'oidc',
  optionsSchema: oidcOptionsSchema as unknown as Record<string, unknown>,
  create: (ctx, options) => new OidcProvider(ctx, options as unknown as OidcOptions),
};

export default definePlugin({
  register(host) {
    host.registerAuthProvider(oidcFactory);
  },
});
