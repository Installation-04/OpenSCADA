import { describe, expect, it } from 'vitest';
import { SimulatorDriver, type SimulatorOptions } from '../src/index.js';

function make(opts: SimulatorOptions, start = 1_000_000) {
  let now = start;
  const drv = new SimulatorDriver(
    {
      connectionName: 't',
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      now: () => now,
    },
    opts,
  );
  return { drv, advance: (ms: number) => (now += ms) };
}
const read = async (d: SimulatorDriver, a: string) => (await d.read([{ address: a }]))[0]!;

describe('simulator driver', () => {
  it('produces deterministic waveforms from the clock', async () => {
    const { drv, advance } = make({
      signals: {
        s: { kind: 'sine', amplitude: 10, offset: 50, period: '4s' },
        r: { kind: 'ramp', min: 0, max: 100, period: '10s' },
        q: { kind: 'square', period: '10s', duty: 0.3 },
        c: { kind: 'counter', everyMs: '1s' },
      },
    });
    await drv.connect();
    expect((await read(drv, 's')).value).toBeCloseTo(50);
    advance(1000);
    expect((await read(drv, 's')).value).toBeCloseTo(60);
    expect((await read(drv, 'r')).value).toBeCloseTo(10);
    expect((await read(drv, 'q')).value).toBe(true);
    advance(3000);
    expect((await read(drv, 'q')).value).toBe(false);
    expect((await read(drv, 'c')).value).toBe(4);
  });

  it('is reproducible with the same seed', async () => {
    const seq = async () => {
      const { drv } = make({ seed: 7, signals: { n: { kind: 'noise' } } });
      await drv.connect();
      return [(await read(drv, 'n')).value, (await read(drv, 'n')).value];
    };
    expect(await seq()).toEqual(await seq());
  });

  it('fills and drains a tank depending on a pump signal, clamped to its range', async () => {
    const { drv, advance } = make({
      signals: {
        pump: { kind: 'memory', initial: true },
        level: { kind: 'tank', pump: 'pump', initial: 50, fillRate: 4, drainRate: 2 },
      },
    });
    await drv.connect();
    await read(drv, 'level');
    advance(5000);
    expect((await read(drv, 'level')).value).toBeCloseTo(60); // +2/s for 5 s
    await drv.write({ address: 'pump' }, false);
    advance(10_000);
    expect((await read(drv, 'level')).value).toBeCloseTo(40); // -2/s for 10 s
    advance(1_000_000);
    expect((await read(drv, 'level')).value).toBe(0);
  });

  it('handles writes: memory only, unknown addresses are refused', async () => {
    const { drv } = make({ signals: { m: { kind: 'memory', initial: 1 }, s: { kind: 'sine' } } });
    await drv.connect();
    expect(await drv.write({ address: 'm' }, 42)).toEqual({ ok: true });
    expect((await read(drv, 'm')).value).toBe(42);
    expect((await drv.write({ address: 's' }, 1)).ok).toBe(false);
    expect((await drv.write({ address: 'zzz' }, 1)).ok).toBe(false);
  });

  it('reports unknown addresses as bad/config_error and simulates outages', async () => {
    const { drv, advance } = make({
      signals: { s: { kind: 'sine' } },
      outage: { afterMs: 1000, forMs: 2000 },
    });
    await drv.connect();
    expect(await read(drv, 'zzz')).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
    advance(1500);
    await expect(drv.read([{ address: 's' }])).rejects.toThrow(/outage/);
    advance(2000);
    expect((await read(drv, 's')).quality).toBe('good');
  });

  it('refuses reads when not connected', async () => {
    const { drv } = make({});
    await expect(drv.read([{ address: 'x' }])).rejects.toThrow(/Not connected/);
  });
});
