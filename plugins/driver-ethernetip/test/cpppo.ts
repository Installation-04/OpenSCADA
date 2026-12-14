import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import net from 'node:net';

/** Python with `cpppo` (an independent EtherNet/IP server and client), or undefined. */
export function findCpppoPython(): string | undefined {
  for (const py of [process.env['OPENSCADA_TEST_CPPPO_PYTHON'], 'python3', 'python']) {
    if (!py) continue;
    if (spawnSync(py, ['-c', 'import cpppo.server.enip'], { stdio: 'ignore' }).status === 0)
      return py;
  }
  return undefined;
}

export interface CpppoServer {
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

const canConnect = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => {
      s.destroy();
      resolve(true);
    });
    s.on('error', () => resolve(false));
  });

export async function startCpppo(python: string, tags: string[]): Promise<CpppoServer> {
  const port = await freePort();
  const child: ChildProcess = spawn(
    python,
    ['-m', 'cpppo.server.enip', '--address', `127.0.0.1:${port}`, '--no-udp', ...tags],
    { stdio: 'ignore' },
  );
  const t0 = Date.now();
  while (!(await canConnect(port))) {
    if (Date.now() - t0 > 15000) throw new Error('cpppo server did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    port,
    stop: async () => {
      child.kill();
      await new Promise((r) => child.once('exit', r));
    },
  };
}

/** Reads (`Tag`) or writes (`Tag=value`) with cpppo's own client; returns its printed summary. */
export function cpppoClient(python: string, port: number, ops: string[]): string {
  const r = spawnSync(
    python,
    ['-m', 'cpppo.server.enip.client', '--address', `127.0.0.1:${port}`, '--print', ...ops],
    {
      encoding: 'utf8',
    },
  );
  if (r.status !== 0) throw new Error(`cpppo client failed: ${r.stderr}`);
  return r.stdout;
}

/** `Tag == [value]: 'OK'` lines → map of tag to the printed value. */
export function parseClientOutput(out: string): Record<string, string> {
  const res: Record<string, string> = {};
  for (const m of out.matchAll(/^\s*(\S+?)(?:\[[^\]]*\]\+)?\s+(?:\d+\s+)?==\s+\[([^\]]*)\]/gm))
    res[m[1] as string] = m[2] as string;
  return res;
}
