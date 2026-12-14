import { definePlugin, type DriverContext, type DriverFactory } from '@openscada/plugin-api';
import { EnipDriver, type EnipOptions } from './driver.js';

export * from './cip.js';
export * from './client.js';
export * from './driver.js';

export const enipOptionsSchema = {
  type: 'object',
  required: ['host'],
  additionalProperties: false,
  properties: {
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 44818 },
    slot: { type: 'integer', minimum: 0, maximum: 255, default: 0 },
    route: { type: 'boolean', default: true },
    timeoutMs: { type: 'integer', minimum: 100, default: 2000 },
    maxBatch: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
  },
} as const;

export const enipFactory: DriverFactory = {
  protocol: 'ethernet-ip',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: enipOptionsSchema,
  create(ctx: DriverContext, o: Record<string, unknown>) {
    return new EnipDriver(ctx, o as unknown as EnipOptions);
  },
};

export default definePlugin({
  register(host) {
    host.registerDriver(enipFactory);
  },
});
