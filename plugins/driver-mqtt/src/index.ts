import { definePlugin, type DriverContext, type DriverFactory } from '@openscada/plugin-api';
import { MqttDriver, type MqttOptions } from './driver.js';

export * from './payload.js';
export * from './driver.js';

export const mqttOptionsSchema = {
  type: 'object',
  required: ['url'],
  additionalProperties: false,
  properties: {
    url: {
      description: 'Broker URL: mqtt://host:1883, mqtts://host:8883, ws:// or wss://.',
      type: 'string',
      pattern: '^(mqtt|mqtts|ws|wss)://',
    },
    clientId: { type: 'string', minLength: 1, maxLength: 128 },
    username: { type: 'string' },
    passwordEnv: {
      description: 'Name of the environment variable that holds the password.',
      type: 'string',
      pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
    },
    protocolVersion: { enum: [4, 5], default: 4 },
    keepaliveS: { type: 'integer', minimum: 1, maximum: 3600, default: 30 },
    qos: { enum: [0, 1, 2], default: 1 },
    connectTimeoutMs: { type: 'integer', minimum: 100, default: 5000 },
    rejectUnauthorized: { type: 'boolean', default: true },
    caFile: { type: 'string' },
    certFile: { type: 'string' },
    keyFile: { type: 'string' },
    writeRetain: { type: 'boolean', default: false },
    writeFormat: { enum: ['raw', 'json'], default: 'raw' },
  },
} as const;

export const mqttFactory: DriverFactory = {
  protocol: 'mqtt',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: mqttOptionsSchema,
  create(ctx: DriverContext, o: Record<string, unknown>) {
    return new MqttDriver(ctx, o as unknown as MqttOptions);
  },
};

export default definePlugin({
  register(host) {
    host.registerDriver(mqttFactory);
  },
});
