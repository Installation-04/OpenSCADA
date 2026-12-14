import net from 'node:net';
import { Aedes } from 'aedes';

export interface TestBroker {
  url: string;
  port: number;
  aedes: Aedes;
  /** Drops every client connection (the broker stays up). */
  kickAll(): void;
  close(): Promise<void>;
}

/** In-process MQTT broker (aedes) on a free loopback port. */
export async function startBroker(
  opts: { user?: string; password?: string; port?: number } = {},
): Promise<TestBroker> {
  const aedes = await Aedes.createBroker();
  if (opts.user !== undefined) {
    aedes.authenticate = (_client, username, password, done) => {
      const ok = username === opts.user && password?.toString() === opts.password;
      done(ok ? null : Object.assign(new Error('bad credentials'), { returnCode: 4 as const }), ok);
    };
  }
  const sockets = new Set<net.Socket>();
  const server = net.createServer((s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    aedes.handle(s);
  });
  await new Promise<void>((r) => server.listen(opts.port ?? 0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    url: `mqtt://127.0.0.1:${port}`,
    port,
    aedes,
    kickAll: () => sockets.forEach((s) => s.destroy()),
    close: async () => {
      sockets.forEach((s) => s.destroy());
      await new Promise<void>((r) => server.close(() => r()));
      await new Promise<void>((r) => aedes.close(() => r()));
    },
  };
}
