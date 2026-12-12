import { definePlugin, type AuthProviderFactory } from '@openscada/plugin-api';
import { RadiusProvider, type RadiusOptions } from './provider.js';

export * from './radius.js';
export * from './provider.js';

export const radiusOptionsSchema = {
  type: 'object',
  required: ['host', 'secretEnv'],
  additionalProperties: false,
  properties: {
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 1812 },
    secretEnv: {
      type: 'string',
      pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
      description: 'Environment variable holding the shared secret',
    },
    timeoutMs: { type: 'integer', minimum: 200, maximum: 60000, default: 3000 },
    retries: { type: 'integer', minimum: 0, maximum: 5, default: 2 },
    nasIdentifier: { type: 'string', minLength: 1, maxLength: 253 },
    groupAttribute: {
      enum: ['Filter-Id', 'Class', 'Reply-Message'],
      default: 'Filter-Id',
      description: 'Reply attribute that carries the groups, one value per group',
    },
  },
} as const;

export const radiusFactory: AuthProviderFactory = {
  type: 'radius',
  optionsSchema: radiusOptionsSchema as unknown as Record<string, unknown>,
  create: (ctx, options) => new RadiusProvider(ctx, options as unknown as RadiusOptions),
};

export default definePlugin({
  register(host) {
    host.registerAuthProvider(radiusFactory);
  },
});
