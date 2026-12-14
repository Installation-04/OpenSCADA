import { definePlugin, type DriverContext, type DriverFactory } from '@openscada/plugin-api';
import { Iec104Driver, type Iec104Options } from './driver.js';

export * from './address.js';
export * from './apdu.js';
export * from './client.js';
export * from './driver.js';

export const iec104OptionsSchema = {
  type: 'object',
  required: ['host'],
  additionalProperties: false,
  properties: {
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 2404 },
    commonAddresses: {
      type: 'array',
      items: { type: 'integer', minimum: 1, maximum: 65534 },
      minItems: 1,
      default: [1],
    },
    originator: { type: 'integer', minimum: 0, maximum: 255, default: 0 },
    t0Ms: { type: 'integer', minimum: 1000, default: 30000 },
    t1Ms: { type: 'integer', minimum: 1000, default: 15000 },
    t2Ms: { type: 'integer', minimum: 500, default: 10000 },
    t3Ms: { type: 'integer', minimum: 1000, default: 20000 },
    k: { type: 'integer', minimum: 1, maximum: 32767, default: 12 },
    w: { type: 'integer', minimum: 1, maximum: 32767, default: 8 },
    interrogation: { type: 'boolean', default: true },
    interrogationPeriodS: { type: 'integer', minimum: 0, default: 600 },
    interrogationTimeoutMs: { type: 'integer', minimum: 1000, default: 30000 },
    commandTimeoutMs: { type: 'integer', minimum: 500, default: 10000 },
    selectBeforeOperate: { type: 'boolean', default: false },
    timeTags: { enum: ['utc', 'local'], default: 'utc' },
  },
} as const;

export const iec104Factory: DriverFactory = {
  protocol: 'iec104',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: iec104OptionsSchema,
  create(ctx: DriverContext, o: Record<string, unknown>) {
    return new Iec104Driver(ctx, o as unknown as Iec104Options);
  },
};

export default definePlugin({
  register(host) {
    host.registerDriver(iec104Factory);
  },
});
