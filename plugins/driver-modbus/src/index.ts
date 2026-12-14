import { definePlugin, type DriverContext, type DriverFactory } from '@openscada/plugin-api';
import { ModbusDriver, type ModbusCommon } from './driver.js';
import {
  RtuTransport,
  TcpTransport,
  interFrameMs,
  openSerialStream,
  openTcpStream,
  type SerialSettings,
} from './transport.js';

export * from './codec.js';
export * from './address.js';
export * from './transport.js';
export * from './driver.js';

const common = {
  unitId: { type: 'integer', minimum: 0, maximum: 247, default: 1 },
  byteOrder: { enum: ['ABCD', 'CDAB', 'BADC', 'DCBA'], default: 'ABCD' },
  timeoutMs: { type: 'integer', minimum: 50, maximum: 60000, default: 2000 },
  retries: { type: 'integer', minimum: 0, maximum: 5 },
  maxRegistersPerRead: { type: 'integer', minimum: 1, maximum: 125, default: 100 },
  maxGap: { type: 'integer', minimum: 0, maximum: 125, default: 4 },
  bitWrite: { enum: ['read-modify-write', 'mask'], default: 'read-modify-write' },
  writeMultiple: { enum: ['auto', 'always'], default: 'auto' },
} as const;

function commonOf(o: Record<string, unknown>, defaultRetries: number): ModbusCommon {
  return {
    unitId: (o.unitId as number | undefined) ?? 1,
    byteOrder: (o.byteOrder as ModbusCommon['byteOrder'] | undefined) ?? 'ABCD',
    retries: (o.retries as number | undefined) ?? defaultRetries,
    maxRegistersPerRead: (o.maxRegistersPerRead as number | undefined) ?? 100,
    maxGap: (o.maxGap as number | undefined) ?? 4,
    bitWrite: (o.bitWrite as ModbusCommon['bitWrite'] | undefined) ?? 'read-modify-write',
    writeMultiple: (o.writeMultiple as ModbusCommon['writeMultiple'] | undefined) ?? 'auto',
  };
}

export const modbusTcpFactory: DriverFactory = {
  protocol: 'modbus-tcp',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: {
    type: 'object',
    required: ['host'],
    additionalProperties: false,
    properties: {
      host: { type: 'string', minLength: 1 },
      port: { type: 'integer', minimum: 1, maximum: 65535, default: 502 },
      connectTimeoutMs: { type: 'integer', minimum: 100, default: 5000 },
      ...common,
    },
  },
  create(ctx: DriverContext, o: Record<string, unknown>) {
    const host = o.host as string;
    const port = (o.port as number | undefined) ?? 502;
    const t = new TcpTransport({
      host,
      port,
      timeoutMs: (o.timeoutMs as number | undefined) ?? 2000,
      connectTimeoutMs: (o.connectTimeoutMs as number | undefined) ?? 5000,
    });
    return new ModbusDriver(ctx, 'modbus-tcp', commonOf(o, 0), t, `${host}:${port}`, t.counters);
  },
};

export const modbusRtuFactory: DriverFactory = {
  protocol: 'modbus-rtu',
  workerEntry: import.meta.url,
  defaultIsolation: 'worker',
  optionsSchema: {
    type: 'object',
    required: ['transport'],
    additionalProperties: false,
    properties: {
      transport: {
        description:
          'RTU framing over a serial port, or over a TCP socket to a serial gateway ("RTU over TCP").',
        oneOf: [
          {
            type: 'object',
            required: ['type', 'path'],
            additionalProperties: false,
            properties: {
              type: { const: 'serial' },
              path: { type: 'string', minLength: 1 },
              baudRate: { type: 'integer', minimum: 300, default: 19200 },
              dataBits: { enum: [5, 6, 7, 8], default: 8 },
              stopBits: { enum: [1, 2], default: 1 },
              parity: { enum: ['none', 'even', 'odd'], default: 'even' },
            },
          },
          {
            type: 'object',
            required: ['type', 'host', 'port'],
            additionalProperties: false,
            properties: {
              type: { const: 'tcp' },
              host: { type: 'string', minLength: 1 },
              port: { type: 'integer', minimum: 1, maximum: 65535 },
              connectTimeoutMs: { type: 'integer', minimum: 100, default: 5000 },
            },
          },
        ],
      },
      ...common,
    },
  },
  create(ctx: DriverContext, o: Record<string, unknown>) {
    const tr = o.transport as Record<string, unknown>;
    const timeoutMs = (o.timeoutMs as number | undefined) ?? 2000;
    let t: RtuTransport;
    let target: string;
    if (tr.type === 'serial') {
      const s: SerialSettings = {
        path: tr.path as string,
        baudRate: (tr.baudRate as number | undefined) ?? 19200,
        dataBits: (tr.dataBits as SerialSettings['dataBits'] | undefined) ?? 8,
        stopBits: (tr.stopBits as SerialSettings['stopBits'] | undefined) ?? 1,
        parity: (tr.parity as SerialSettings['parity'] | undefined) ?? 'even',
      };
      target = `${s.path} ${s.baudRate} 8${s.parity[0]?.toUpperCase()}${s.stopBits}`;
      t = new RtuTransport({
        timeoutMs,
        interFrameMs: interFrameMs(s.baudRate),
        open: () => openSerialStream(s),
      });
    } else {
      const host = tr.host as string;
      const port = tr.port as number;
      target = `rtu-over-tcp ${host}:${port}`;
      t = new RtuTransport({
        timeoutMs,
        interFrameMs: 5,
        open: () =>
          openTcpStream({
            host,
            port,
            connectTimeoutMs: (tr.connectTimeoutMs as number | undefined) ?? 5000,
          }),
      });
    }
    return new ModbusDriver(ctx, 'modbus-rtu', commonOf(o, 1), t, target, t.counters);
  },
};

export default definePlugin({
  register(host) {
    host.registerDriver(modbusTcpFactory);
    host.registerDriver(modbusRtuFactory);
  },
});
