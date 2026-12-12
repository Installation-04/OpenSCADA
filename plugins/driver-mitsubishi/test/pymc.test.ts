import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_ROUTE, readRequest, writeRequest, packBits } from '../src/index.js';
import { McSim } from './sim.js';

/** Independent client: pymcprotocol. Set OPENSCADA_TEST_PYMC_PYTHON to a python that has it. */
const python = process.env.OPENSCADA_TEST_PYMC_PYTHON;
const script = fileURLToPath(new URL('./pymc.py', import.meta.url));
const route = { ...DEFAULT_ROUTE, timer: 4 };

const w = (...n: number[]) => {
  const b = Buffer.alloc(n.length * 2);
  n.forEach((v, i) => b.writeUInt16LE(v, i * 2));
  return b;
};

describe.skipIf(!python)(
  'MC frames and simulator against pymcprotocol (independent client)',
  () => {
    it('builds byte-identical requests (Q and iQ-R)', () => {
      const ref = JSON.parse(
        execFileSync(python!, ['-I', script, 'frames'], { encoding: 'utf8' }),
      ) as Record<string, string[]>;
      const mine = (s: 'q' | 'iqr') =>
        [
          readRequest(route, s, 'D', 100, 3),
          readRequest(route, s, 'M', 10, 5),
          readRequest(route, s, 'W', 0x1a0, 2),
          writeRequest(route, s, 'D', 300, 2, w(1, 65535)),
          writeRequest(route, s, 'M', 20, 3, Buffer.from([1, 0, 1])),
        ].map((b) => b.toString('hex'));
      expect(mine('q')).toEqual(ref.Q);
      expect(mine('iqr')).toEqual(ref['iQ-R']);
      expect(packBits(Buffer.from([1, 0, 1, 1]))).toEqual(Buffer.from([0x10, 0x11]));
    });

    describe.each([['q'], ['iqr']] as const)('simulator series %s', (series) => {
      let sim: McSim;
      beforeAll(async () => {
        sim = new McSim(series);
        await sim.start();
        (sim.words.get('D') as Uint16Array).set([11, 22, 33], 100);
        (sim.bits.get('M') as Uint8Array).set([1, 0, 1, 1, 0], 10);
      });
      afterAll(() => sim.stop());
      it('serves a real MC client', async () => {
        const run = promisify(execFile);
        const r = await run(
          python!,
          ['-I', script, 'client', String(sim.port), ...(series === 'iqr' ? ['iqr'] : [])],
          { encoding: 'utf8' },
        );
        const res = JSON.parse(r.stdout) as Record<string, unknown>;
        expect(res.words).toEqual([11, 22, 33]);
        expect(res.bits).toEqual([1, 0, 1, 1, 0]);
        expect(res.words2).toEqual([7, -8, 300]);
        expect(res.bits2).toEqual([1, 0, 1, 1]);
        expect(String(res.err)).toMatch(/C056/i);
      });
    });
  },
);
