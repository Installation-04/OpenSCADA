import { definePlugin, type DriverContext, type DriverFactory } from '@openscada/plugin-api';
import { FinsDriver, type FinsOptions } from './driver.js';

export * from './fins.js';
export * from './client.js';
export * from './driver.js';

export const finsOptionsSchema = {
  type: 'object',
  required: ['host'],
  additionalProperties: false,
  properties: {
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 9600 },
    transport: { enum: ['udp', 'tcp'], default: 'udp' },
    destNode: { type: 'integer', minimum: 0, maximum: 254 },
    sourceNode: { type: 'integer', minimum: 0, maximum: 254 },
    destNetwork: { type: 'integer', minimum: 0, maximum: 127, default: 0 },
    destUnit: { type: 'integer', minimum: 0, maximum: 255, default: 0 },
    timeoutMs: { type: 'integer', minimum: 100, default: 2000 },
    retries: { type: 'integer', minimum: 0, maximum: 5, default: 1 },
    wordOrder: { enum: ['low-first', 'high-first'], default: 'low-first' },
    maxGap: { type: 'integer', minimum: 0, maximum: 960, default: 8 },
  },
} as const;

export const finsFactory: DriverFactory = {
  protocol: 'omron-fins',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: finsOptionsSchema,
  create(ctx: DriverContext, o: Record<string, unknown>) {
    return new FinsDriver(ctx, o as unknown as FinsOptions);
  },
};

export default definePlugin({
  register(host) {
    host.registerDriver(finsFactory);
  },
});
