import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/** Python with python-snap7 (an independent S7 server: the Snap7 C library), or undefined. */
export function findSnap7Python(): string | undefined {
  const candidates = [process.env['OPENSCADA_TEST_SNAP7_PYTHON'], 'python3', 'python'].filter(
    (c): c is string => !!c,
  );
  for (const py of candidates) {
    const r = spawnSync(py, ['-c', 'import snap7.server'], { stdio: 'ignore' });
    if (r.status === 0) return py;
  }
  return undefined;
}

const SERVER = `
import sys, time, ctypes
import snap7
from snap7.type import SrvArea
port = int(sys.argv[1])
srv = snap7.server.Server()
db1 = (ctypes.c_ubyte * 512)()
db2 = (ctypes.c_ubyte * 64)()
mk = (ctypes.c_ubyte * 64)()
inp = (ctypes.c_ubyte * 16)()
out = (ctypes.c_ubyte * 16)()
srv.register_area(SrvArea.DB, 1, db1)
srv.register_area(SrvArea.DB, 2, db2)
srv.register_area(SrvArea.MK, 0, mk)
srv.register_area(SrvArea.PE, 0, inp)
srv.register_area(SrvArea.PA, 0, out)
srv.start(tcp_port=port)
print("ready", flush=True)
while True:
    time.sleep(0.5)
`;

export interface Snap7Server {
  port: number;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

export async function startSnap7(python: string): Promise<Snap7Server> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-snap7-'));
  const file = path.join(dir, 'server.py');
  writeFileSync(file, SERVER);
  const port = await freePort();
  const child: ChildProcess = spawn(python, [file, String(port)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('snap7 server did not start')), 15000);
    child.stdout?.on('data', (d: Buffer) => {
      if (d.toString().includes('ready')) {
        clearTimeout(t);
        resolve();
      }
    });
    child.on('exit', () => reject(new Error('snap7 server exited')));
  });
  return {
    port,
    stop: async () => {
      child.kill();
      await new Promise((r) => child.once('exit', r));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Runs python-snap7 *client* code against the server: an independent check of what the driver wrote/read. */
export function pyClient(python: string, port: number, body: string): string {
  const code = `import snap7, json\nc = snap7.client.Client()\nc.connect('127.0.0.1', 0, 1, ${port})\n${body}\n`;
  const r = spawnSync(python, ['-c', code], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`python-snap7 client failed: ${r.stderr}`);
  return r.stdout.trim();
}
