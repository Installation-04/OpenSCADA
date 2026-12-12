import { definePlugin, type DriverContext, type DriverFactory } from '@openscada/plugin-api';
import { Dnp3Driver, type Dnp3Options } from './driver.js';

export * from './dnp3.js';
export * from './client.js';
export * from './driver.js';

export const dnp3OptionsSchema = {
  type: 'object',
  required: ['host'],
  additionalProperties: false,
  properties: {
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 20000 },
    masterAddress: { type: 'integer', minimum: 0, maximum: 65519, default: 1 },
    outstationAddress: { type: 'integer', minimum: 0, maximum: 65519, default: 10 },
    timeoutMs: { type: 'integer', minimum: 100, default: 5000 },
    integrityPeriodS: { type: 'integer', minimum: 0, default: 60 },
    eventPollMs: { type: 'integer', minimum: 0, default: 1000 },
    disableUnsolicited: { type: 'boolean', default: true },
    selectBeforeOperate: { type: 'boolean', default: false },
  },
} as const;

export const dnp3Factory: DriverFactory = {
  protocol: 'dnp3',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: dnp3OptionsSchema,
  create(ctx: DriverContext, o: Record<string, unknown>) {
    return new Dnp3Driver(ctx, o as unknown as Dnp3Options);
  },
};

export default definePlugin({
  register(host) {
    host.registerDriver(dnp3Factory);
  },
});
