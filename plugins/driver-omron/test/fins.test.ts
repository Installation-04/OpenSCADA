import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readRequest, writeRequest } from '../src/index.js';
import { FinsSim } from './sim.js';

/** Independent client: the `fins` Python package. Set OPENSCADA_TEST_FINS_PYTHON to a python that has it. */
const python = process.env.OPENSCADA_TEST_FINS_PYTHON;
const script = fileURLToPath(new URL('./fins.py', import.meta.url));
const route = { dna: 0, da1: 10, da2: 0, sna: 0, sa1: 20, sa2: 0 };

describe.skipIf(!python)(
  'FINS frames and simulator against the `fins` Python client (independent)',
  () => {
    it('builds byte-identical request frames', () => {
      const ref = JSON.parse(
        execFileSync(python!, ['-I', script, 'frames'], { encoding: 'utf8' }),
      ) as string[];
      const mine = [
        readRequest(route, 7, 0x82, 100, 0, 3),
        readRequest(route, 7, 0xb0, 10, 0, 1),
        readRequest(route, 7, 0xa1, 5, 0, 2),
        writeRequest(route, 7, 0x82, 300, 0, 2, Buffer.from('1234abcd', 'hex')),
        writeRequest(route, 7, 0x31, 5, 3, 1, Buffer.from([1])),
      ].map((b) => b.toString('hex'));
      expect(mine).toEqual(ref);
    });

    describe.each([['udp'], ['tcp']] as const)('simulator over %s', (transport) => {
      let sim: FinsSim;
      beforeAll(async () => {
        sim = new FinsSim();
        await sim.start();
        (sim.mem.get(0x82) as Uint16Array).set([11, 22, 33], 100);
      });
      afterAll(() => sim.stop());
      it('serves a real FINS client', async () => {
        const run = promisify(execFile);
        const r = await run(python!, ['-I', script, 'client', transport, String(sim.port)], {
          encoding: 'utf8',
        });
        const res = JSON.parse(r.stdout) as Record<string, string>;
        expect(res.read).toBe('000b00160021');
        expect(res.end).toBe('0000');
        expect(res.wend).toBe('0000');
        expect(res.read2).toBe('0007fff8012c');
        expect(res.bit).toBe('0020');
        expect(res.bad).toBe('1103');
      });
    });
  },
);
