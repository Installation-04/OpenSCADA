import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/** Python with the `c104` module (Python bindings of lib60870-C, an independent IEC 104 stack), or undefined. */
export function findC104Python(): string | undefined {
  const candidates = [process.env['OPENSCADA_TEST_C104_PYTHON'], 'python3', 'python'].filter(
    (c): c is string => !!c,
  );
  for (const py of candidates) {
    if (spawnSync(py, ['-c', 'import c104'], { stdio: 'ignore' }).status === 0) return py;
  }
  return undefined;
}

/**
 * Outstation: station 1 with single/double/step/bitstring/normalized/scaled/float points (one with a
 * CP56Time2a time tag), station 2 with one point, commands that update their related point, a command
 * the outstation refuses (405) and a select-and-execute command (406). Lines on stdin: `set <ioa> <value>`.
 */
const SERVER = `
import sys, time, threading, datetime, c104
port = int(sys.argv[1])
srv = c104.Server(ip="127.0.0.1", port=port, select_timeout_ms=3000)
st = srv.add_station(common_address=1)
st2 = srv.add_station(common_address=2)
def mon(ioa, typ, val, s=st):
    p = s.add_point(io_address=ioa, type=typ)
    p.value = val
    return p
sp = mon(100, c104.Type.M_SP_NA_1, True)
dp = mon(101, c104.Type.M_DP_NA_1, c104.Double.ON)
sptb = mon(103, c104.Type.M_SP_TB_1, False)
me_na = mon(200, c104.Type.M_ME_NA_1, c104.NormalizedFloat(0.5))
me_nb = mon(201, c104.Type.M_ME_NB_1, c104.Int16(1234))
me_nc = mon(202, c104.Type.M_ME_NC_1, 12.5)
st_pos = st.add_point(io_address=203, type=c104.Type.M_ST_NA_1)
st_pos.info = c104.StepInfo(state=c104.Int7(-5))
me_tf = st.add_point(io_address=204, type=c104.Type.M_ME_TF_1)
me_tf.info = c104.ShortInfo(3.25, recorded_at=datetime.datetime(2026,3,4,5,6,7,123000,tzinfo=datetime.timezone.utc))
bo = mon(205, c104.Type.M_BO_NA_1, c104.Byte32(0xDEADBEEF))
other = mon(100, c104.Type.M_ME_NB_1, c104.Int16(77), st2)

def on_cmd(point: c104.Point, previous_info: c104.Information, message: c104.IncomingMessage) -> c104.ResponseState:
    print("CMD", point.type, point.io_address, point.value, flush=True)
    rel = point.related_io_address
    if rel:
        r = st.get_point(rel)
        r.value = point.value
        r.transmit(cause=c104.Cot.SPONTANEOUS)
    return c104.ResponseState.SUCCESS
def on_fail(point: c104.Point, previous_info: c104.Information, message: c104.IncomingMessage) -> c104.ResponseState:
    return c104.ResponseState.FAILURE

c1 = st.add_point(io_address=400, type=c104.Type.C_SC_NA_1, related_io_address=100)
c1.on_receive(on_cmd)
c2 = st.add_point(io_address=402, type=c104.Type.C_SE_NC_1, related_io_address=202)
c2.on_receive(on_cmd)
c3 = st.add_point(io_address=401, type=c104.Type.C_SE_NB_1, related_io_address=201)
c3.on_receive(on_cmd)
c4 = st.add_point(io_address=405, type=c104.Type.C_SC_NA_1)
c4.on_receive(on_fail)
c5 = st.add_point(io_address=406, type=c104.Type.C_SC_NA_1, related_io_address=100, command_mode=c104.CommandMode.SELECT_AND_EXECUTE)
c5.on_receive(on_cmd)
srv.start()
print("ready", flush=True)
for line in sys.stdin:
    parts = line.split()
    if parts[0] == "set":
        p = st.get_point(int(parts[1]))
        p.value = float(parts[2]) if '.' in parts[2] else int(parts[2])
        p.transmit(cause=c104.Cot.SPONTANEOUS)
    elif parts[0] == "quit":
        break
srv.stop()
`;

export interface C104Server {
  port: number;
  /** Changes a point of station 1 and reports it spontaneously. */
  set(ioa: number, value: number): void;
  /** Commands the outstation received, as printed by its handler. */
  commands(): string[];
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

export async function startC104(python: string, port?: number): Promise<C104Server> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-c104-'));
  const file = path.join(dir, 'server.py');
  writeFileSync(file, SERVER);
  const p = port ?? (await freePort());
  const child: ChildProcess = spawn(python, [file, String(p)], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const cmds: string[] = [];
  await new Promise<void>((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('c104 server did not start')), 15000);
    child.stdout?.on('data', (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (line === 'ready') {
          clearTimeout(t);
          resolve();
        } else if (line.startsWith('CMD ')) cmds.push(line.slice(4));
      }
    });
    child.on('exit', () => reject(new Error('c104 server exited')));
  });
  return {
    port: p,
    set: (ioa, value) => void child.stdin?.write(`set ${ioa} ${value}\n`),
    commands: () => cmds,
    stop: () =>
      new Promise((resolve) => {
        const done = () => {
          rmSync(dir, { recursive: true, force: true });
          resolve();
        };
        if (child.exitCode !== null || child.signalCode !== null) return done();
        child.once('exit', done);
        child.kill('SIGKILL');
      }),
  };
}
