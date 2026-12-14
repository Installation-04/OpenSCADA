import net from 'node:net';
import {
  DataType,
  DataValue,
  Variant,
  VariantArrayType,
  StatusCodes,
  SecurityPolicy,
  MessageSecurityMode,
  type StatusCode,
} from 'node-opcua-client';
import { OPCUAServer } from 'node-opcua-server';
import { OPCUACertificateManager } from 'node-opcua-certificate-manager';

export async function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => res(p));
    });
  });
}

export interface TestServer {
  url: string;
  port: number;
  vars: {
    level: number;
    run: boolean;
    count: number;
    text: string;
    big: number;
    status: StatusCode;
  };
  stop(): Promise<void>;
}

export async function startServer(
  opts: { port?: number; users?: Record<string, string>; secure?: boolean } = {},
): Promise<TestServer> {
  const port = opts.port ?? (await freePort());
  const server = new OPCUAServer({
    port,
    resourcePath: '/UA/Test',
    buildInfo: { productName: 'OpenSCADA test server' },
    securityModes: opts.secure
      ? [MessageSecurityMode.None, MessageSecurityMode.SignAndEncrypt]
      : [MessageSecurityMode.None],
    securityPolicies: opts.secure
      ? [SecurityPolicy.None, SecurityPolicy.Basic256Sha256]
      : [SecurityPolicy.None],
    allowAnonymous: !opts.users,
    ...(opts.users
      ? {
          userManager: {
            isValidUser: (u: string, p: string) => opts.users?.[u] === p,
          },
        }
      : {}),
    serverCertificateManager: new OPCUACertificateManager({
      automaticallyAcceptUnknownCertificate: true,
      rootFolder: undefined as never,
    }),
  } as never);
  await server.initialize();
  const as = server.engine.addressSpace!;
  const ns = as.getOwnNamespace();
  const dev = ns.addObject({ organizedBy: as.rootFolder.objects, browseName: 'Plant' });
  const vars: TestServer['vars'] = {
    level: 12.5,
    run: false,
    count: 7,
    text: 'hello',
    big: 4294967296,
    status: StatusCodes.Good,
  };
  const add = (
    name: string,
    dataType: DataType,
    get: () => unknown,
    set?: (v: never) => void,
    extra = {},
  ) =>
    ns.addVariable({
      componentOf: dev,
      browseName: name,
      nodeId: `s=${name}`,
      dataType: DataType[dataType],
      minimumSamplingInterval: 50,
      value: {
        timestamped_get: () =>
          new DataValue({
            value: new Variant({
              dataType,
              arrayType: VariantArrayType.Scalar,
              value: get() as never,
            }),
            statusCode: vars.status && name === 'Flaky' ? vars.status : StatusCodes.Good,
            sourceTimestamp: new Date(),
          }),
        ...(set
          ? {
              set: (v: Variant) => {
                set(v.value as never);
                return StatusCodes.Good;
              },
            }
          : {}),
      },
      ...extra,
    });
  add(
    'Level',
    DataType.Double,
    () => vars.level,
    (v: number) => (vars.level = v),
  );
  add(
    'Run',
    DataType.Boolean,
    () => vars.run,
    (v: boolean) => (vars.run = v),
  );
  add(
    'Count',
    DataType.Int32,
    () => vars.count,
    (v: number) => (vars.count = v),
  );
  add(
    'Text',
    DataType.String,
    () => vars.text,
    (v: string) => (vars.text = v),
  );
  add('ReadOnly', DataType.Double, () => 1);
  add('Flaky', DataType.Double, () => 3.5);
  add('Big', DataType.Int64, () => [1, 0]);
  await server.start();
  return {
    url: `opc.tcp://127.0.0.1:${port}/UA/Test`,
    port,
    vars,
    stop: () => server.shutdown(0),
  };
}
