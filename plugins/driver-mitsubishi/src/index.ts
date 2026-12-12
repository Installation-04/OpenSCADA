import { definePlugin, type DriverContext, type DriverFactory } from '@openscada/plugin-api';
import { McDriver, type McOptions } from './driver.js';

export * from './mc.js';
export * from './client.js';
export * from './driver.js';

export const mcOptionsSchema = {
  type: 'object',
  required: ['host'],
  additionalProperties: false,
  properties: {
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 5007 },
    series: { enum: ['q', 'iqr'], default: 'q' },
    networkNo: { type: 'integer', minimum: 0, maximum: 255, default: 0 },
    pcNo: { type: 'integer', minimum: 0, maximum: 255, default: 255 },
    moduleIo: { type: 'integer', minimum: 0, maximum: 65535, default: 1023 },
    moduleStation: { type: 'integer', minimum: 0, maximum: 255, default: 0 },
    monitoringTimer: { type: 'integer', minimum: 0, maximum: 65535, default: 4 },
    timeoutMs: { type: 'integer', minimum: 100, default: 2000 },
    maxGap: { type: 'integer', minimum: 0, maximum: 960, default: 8 },
  },
} as const;

export const mcFactory: DriverFactory = {
  protocol: 'mitsubishi-mc',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: mcOptionsSchema,
  create(ctx: DriverContext, o: Record<string, unknown>) {
    return new McDriver(ctx, o as unknown as McOptions);
  },
};

export default definePlugin({
  register(host) {
    host.registerDriver(mcFactory);
  },
});
