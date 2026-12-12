import { definePlugin, type DriverContext, type DriverFactory } from '@openscada/plugin-api';
import { BacnetDriver, type BacnetOptions } from './driver.js';

export * from './bacnet.js';
export * from './client.js';
export * from './driver.js';

export const bacnetOptionsSchema = {
  type: 'object',
  required: ['host'],
  additionalProperties: false,
  properties: {
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 47808 },
    localPort: { type: 'integer', minimum: 0, maximum: 65535, default: 0 },
    deviceInstance: { type: 'integer', minimum: 0, maximum: 4194302 },
    timeoutMs: { type: 'integer', minimum: 100, default: 3000 },
    retries: { type: 'integer', minimum: 0, maximum: 5, default: 1 },
    maxObjects: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
    readMultiple: { enum: ['auto', 'always', 'never'], default: 'auto' },
    writePriority: { type: 'integer', minimum: 1, maximum: 16 },
  },
} as const;

export const bacnetFactory: DriverFactory = {
  protocol: 'bacnet-ip',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: bacnetOptionsSchema,
  create(ctx: DriverContext, o: Record<string, unknown>) {
    return new BacnetDriver(ctx, o as unknown as BacnetOptions);
  },
};

export default definePlugin({
  register(host) {
    host.registerDriver(bacnetFactory);
  },
});
