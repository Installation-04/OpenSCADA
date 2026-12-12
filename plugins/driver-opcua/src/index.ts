import { definePlugin, type DriverFactory } from '@openscada/plugin-api';
import { OpcUaDriver, type OpcUaOptions } from './driver.js';

export * from './convert.js';
export { OpcUaDriver, type OpcUaOptions } from './driver.js';

export const opcUaFactory: DriverFactory = {
  protocol: 'opcua',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: {
    type: 'object',
    required: ['endpoint'],
    additionalProperties: false,
    properties: {
      endpoint: {
        type: 'string',
        pattern: '^opc\\.tcp://.+',
        description: 'e.g. opc.tcp://192.168.1.10:4840',
      },
      securityMode: { enum: ['None', 'Sign', 'SignAndEncrypt'], default: 'None' },
      securityPolicy: {
        enum: [
          'None',
          'Basic128Rsa15',
          'Basic256',
          'Basic256Sha256',
          'Aes128_Sha256_RsaOaep',
          'Aes256_Sha256_RsaPss',
        ],
        default: 'None',
      },
      auth: {
        description:
          'Anonymous, or user name + password. The password is read from an environment variable, never from the file.',
        oneOf: [
          {
            type: 'object',
            required: ['type'],
            additionalProperties: false,
            properties: { type: { const: 'anonymous' } },
          },
          {
            type: 'object',
            required: ['type', 'username', 'passwordEnv'],
            additionalProperties: false,
            properties: {
              type: { const: 'username' },
              username: { type: 'string', minLength: 1 },
              passwordEnv: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]*$' },
            },
          },
        ],
      },
      trustServerCertificate: { type: 'boolean', default: false },
      pkiDir: { type: 'string' },
      applicationName: { type: 'string' },
      sessionTimeoutMs: { type: 'integer', minimum: 5000 },
      requestTimeoutMs: { type: 'integer', minimum: 500 },
      queueSize: { type: 'integer', minimum: 1, maximum: 1000, default: 10 },
    },
  },
  create: (ctx, options) => new OpcUaDriver(ctx, options as unknown as OpcUaOptions),
};

export default definePlugin({
  register(host) {
    host.registerDriver(opcUaFactory);
  },
});
