import { definePlugin, type DriverContext, type DriverFactory } from '@openscada/plugin-api';
import { SparkplugDriver, type SparkplugOptions } from './driver.js';

export * from './codec.js';
export * from './driver.js';

export const sparkplugOptionsSchema = {
  type: 'object',
  required: ['url', 'groupId'],
  additionalProperties: false,
  properties: {
    url: { type: 'string', pattern: '^(mqtt|mqtts|ws|wss)://' },
    groupId: {
      description: 'Sparkplug group to follow (no "/", "+" or "#").',
      type: 'string',
      pattern: '^[^/+#]+$',
    },
    hostId: {
      description: 'Host application id for the STATE topic.',
      type: 'string',
      pattern: '^[^/+#]+$',
      default: 'openscada',
    },
    primaryHost: {
      description:
        'Announce this server as a Sparkplug primary host (retained STATE message, with a will).',
      type: 'boolean',
      default: true,
    },
    clientId: { type: 'string', minLength: 1, maxLength: 128 },
    username: { type: 'string' },
    passwordEnv: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]*$' },
    qos: { enum: [0, 1], default: 1 },
    keepaliveS: { type: 'integer', minimum: 1, maximum: 3600, default: 30 },
    connectTimeoutMs: { type: 'integer', minimum: 100, default: 5000 },
    rejectUnauthorized: { type: 'boolean', default: true },
    caFile: { type: 'string' },
    certFile: { type: 'string' },
    keyFile: { type: 'string' },
  },
} as const;

export const sparkplugFactory: DriverFactory = {
  protocol: 'sparkplug-b',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: sparkplugOptionsSchema,
  create(ctx: DriverContext, o: Record<string, unknown>) {
    return new SparkplugDriver(ctx, o as unknown as SparkplugOptions);
  },
};

export default definePlugin({
  register(host) {
    host.registerDriver(sparkplugFactory);
  },
});
