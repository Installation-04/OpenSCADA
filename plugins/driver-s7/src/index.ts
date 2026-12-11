import { definePlugin, type DriverContext, type DriverFactory } from '@openscada/plugin-api';
import { S7Driver, type S7Options } from './driver.js';

export * from './address.js';
export * from './codec.js';
export * from './client.js';
export * from './driver.js';

export const s7OptionsSchema = {
  type: 'object',
  required: ['host'],
  additionalProperties: false,
  properties: {
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 102 },
    rack: { type: 'integer', minimum: 0, maximum: 7, default: 0 },
    slot: { type: 'integer', minimum: 0, maximum: 31, default: 1 },
    connectionType: { enum: ['PG', 'OP', 'basic'], default: 'PG' },
    timeoutMs: { type: 'integer', minimum: 100, default: 2000 },
    pduSize: { type: 'integer', minimum: 240, maximum: 960, default: 480 },
    maxGap: { type: 'integer', minimum: 0, maximum: 64, default: 8 },
  },
} as const;

export const s7Factory: DriverFactory = {
  protocol: 's7',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: s7OptionsSchema,
  create(ctx: DriverContext, o: Record<string, unknown>) {
    return new S7Driver(ctx, o as unknown as S7Options);
  },
};

export default definePlugin({
  register(host) {
    host.registerDriver(s7Factory);
  },
});
