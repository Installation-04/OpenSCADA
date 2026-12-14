import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import dgram from 'node:dgram';
import os from 'node:os';
import path from 'node:path';

/** Python with `bacpypes3` (an independent BACnet stack), or undefined. */
export function findBacnetPython(): string | undefined {
  const candidates = [process.env['OPENSCADA_TEST_BACNET_PYTHON'], 'python3', 'python'].filter(
    (c): c is string => !!c,
  );
  for (const py of candidates) {
    if (spawnSync(py, ['-c', 'import bacpypes3'], { stdio: 'ignore' }).status === 0) return py;
  }
  return undefined;
}

/**
 * A BACnet/IP device (device 1234) built with bacpypes3: AI1 Level 12.5, AV2 Setpoint 50, BV3 Pump,
 * MSV4 Mode (state 2 of 3), AI5 Faulty (fault flag), AI6 OutOfService, CSV7 Label, IV8 Count, AI100..AI159.
 * Lines on stdin: `set <objecttype,instance> <value>`.
 */
const DEVICE = `
import asyncio, sys
from bacpypes3.app import Application
from bacpypes3.local.device import DeviceObject
from bacpypes3.local.networkport import NetworkPortObject
from bacpypes3.local.analog import AnalogInputObject, AnalogValueObject
from bacpypes3.local.binary import BinaryValueObject
from bacpypes3.local.multistate import MultiStateValueObject
from bacpypes3.object import CharacterStringValueObject, IntegerValueObject
from bacpypes3.basetypes import EngineeringUnits, StatusFlags
from bacpypes3.primitivedata import ObjectIdentifier

async def main():
    port = int(sys.argv[1])
    objs = [
        DeviceObject(objectIdentifier=("device", 1234), objectName="TestDevice", vendorIdentifier=999),
        NetworkPortObject(f"127.0.0.1:{port}", objectIdentifier=("network-port", 1), objectName="NP"),
        AnalogInputObject(objectIdentifier=("analog-input", 1), objectName="Level", presentValue=12.5, units=EngineeringUnits("percent")),
        AnalogValueObject(objectIdentifier=("analog-value", 2), objectName="Setpoint", presentValue=50.0, units=EngineeringUnits("percent")),
        BinaryValueObject(objectIdentifier=("binary-value", 3), objectName="Pump", presentValue="inactive"),
        MultiStateValueObject(objectIdentifier=("multi-state-value", 4), objectName="Mode", presentValue=2, numberOfStates=3),
        AnalogInputObject(objectIdentifier=("analog-input", 5), objectName="Faulty", presentValue=1.0, reliability="unreliable-other"),
        AnalogInputObject(objectIdentifier=("analog-input", 6), objectName="OutOfService", presentValue=2.0, outOfService=True, statusFlags=StatusFlags([0,0,0,1])),
        CharacterStringValueObject(objectIdentifier=("characterstring-value", 7), objectName="Label", presentValue="Tank A"),
        IntegerValueObject(objectIdentifier=("integer-value", 8), objectName="Count", presentValue=-42),
    ]
    for i in range(100, 160):
        objs.append(AnalogInputObject(objectIdentifier=("analog-input", i), objectName=f"Bulk{i}", presentValue=float(i), units=EngineeringUnits("percent")))
    app = Application.from_object_list(objs)
    print("ready", flush=True)
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    while True:
        line = await reader.readline()
        if not line:
            break
        parts = line.decode().split()
        if parts and parts[0] == "set":
            o = app.get_object_id(ObjectIdentifier(parts[1]))
            if o is not None:
                o.presentValue = float(parts[2]) if "." in parts[2] else int(parts[2])
        elif parts and parts[0] == "quit":
            break
asyncio.run(main())
`;

export interface BacnetDevice {
  port: number;
  set(object: string, value: number): void;
  stop(): Promise<void>;
}

async function freeUdpPort(): Promise<number> {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.bind(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

export async function startBacnetDevice(python: string, port?: number): Promise<BacnetDevice> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-bacnet-'));
  const file = path.join(dir, 'device.py');
  writeFileSync(file, DEVICE);
  const p = port ?? (await freeUdpPort());
  const child: ChildProcess = spawn(python, [file, String(p)], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('bacpypes3 device did not start')), 15000);
    child.stdout?.on('data', (d: Buffer) => {
      buf += d.toString();
      if (buf.includes('ready')) {
        clearTimeout(t);
        resolve();
      }
    });
    child.on('exit', () => reject(new Error('bacpypes3 device exited')));
  });
  return {
    port: p,
    set: (object, value) => void child.stdin?.write(`set ${object} ${value}\n`),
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
