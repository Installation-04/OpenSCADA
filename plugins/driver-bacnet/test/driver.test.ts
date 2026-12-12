import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DriverContext } from '@openscada/plugin-api';
import { BacnetDriver } from '../src/index.js';
import { findBacnetPython, startBacnetDevice, type BacnetDevice } from './bacpypes.js';

const python = findBacnetPython();
const ctx: DriverContext = {
  connectionName: 'bacnet',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: Date.now,
};
const until = async (cond: () => Promise<boolean>, ms = 8000) => {
  const t0 = Date.now();
  while (!(await cond())) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
};

describe.skipIf(!python)(
  'BACnet driver against a bacpypes3 device (independent implementation)',
  () => {
    let dev: BacnetDevice;
    beforeAll(async () => {
      dev = await startBacnetDevice(python!);
    });
    afterAll(() => dev.stop());

    const open = async (extra: Record<string, unknown> = {}) => {
      const d = new BacnetDriver(ctx, {
        host: '127.0.0.1',
        port: dev.port,
        timeoutMs: 1500,
        ...extra,
      });
      await d.connect();
      return d;
    };

    it('identifies the device and reads typed values with ReadPropertyMultiple', async () => {
      const d = await open({ deviceInstance: 1234 });
      const r = await d.read([
        { address: 'AI1', type: 'float32' },
        { address: 'AV2', type: 'float32' },
        { address: 'BV3', type: 'bool' },
        { address: 'MSV4', type: 'uint16' },
        { address: 'CSV7', type: 'string' },
        { address: 'IV8', type: 'int32' },
        { address: 'analog-input,1.object-name', type: 'string' },
      ]);
      expect(r.map((x) => x.value)).toEqual([12.5, 50, false, 2, 'Tank A', -42, 'Level']);
      expect(r.every((x) => x.quality === 'good')).toBe(true);
      expect(d.diagnostics().details).toMatchObject({ deviceInstance: 1234, readMultiple: true });
      await d.disconnect();
    });

    it('refuses to connect to the wrong device instance', async () => {
      const d = new BacnetDriver(ctx, {
        host: '127.0.0.1',
        port: dev.port,
        deviceInstance: 99,
        timeoutMs: 1000,
      });
      await expect(d.connect()).rejects.toThrow();
    });

    it('writes analog, binary and multistate values and reads them back', async () => {
      const d = await open();
      expect((await d.write({ address: 'AV2', type: 'float32' }, 77.5)).ok).toBe(true);
      expect((await d.write({ address: 'BV3', type: 'bool' }, true)).ok).toBe(true);
      expect((await d.write({ address: 'MSV4', type: 'uint16' }, 3)).ok).toBe(true);
      const r = await d.read([
        { address: 'AV2', type: 'float32' },
        { address: 'BV3', type: 'bool' },
        { address: 'MSV4', type: 'uint16' },
      ]);
      expect(r.map((x) => x.value)).toEqual([77.5, true, 3]);
      expect((await d.write({ address: 'AV2@8', type: 'float32' }, 60)).ok).toBe(true);
      await d.disconnect();
    });

    it('refuses invalid writes', async () => {
      const d = await open();
      expect((await d.write({ address: 'BV3', type: 'bool' }, 5)).ok).toBe(false);
      expect((await d.write({ address: 'MSV4', type: 'uint16' }, 0)).ok).toBe(false);
      expect((await d.write({ address: 'AV99', type: 'float32' }, 5)).ok).toBe(false); // unknown object
      expect((await d.write({ address: 'AV2.units', type: 'float32' }, 5)).ok).toBe(false);
      await d.disconnect();
    });

    it('maps status flags to quality and unknown objects to config_error', async () => {
      const d = await open();
      const r = await d.read([
        { address: 'AI5', type: 'float32' },
        { address: 'AI6', type: 'float32' },
        { address: 'AI77', type: 'float32' },
        { address: 'AV2.p9999', type: 'float32' },
        { address: 'bogus', type: 'float32' },
        { address: 'AI1', type: 'float32' },
      ]);
      expect(r[0]).toMatchObject({ quality: 'bad', subQuality: 'sensor_fail' });
      expect(r[1]).toMatchObject({ value: 2, quality: 'uncertain' });
      expect(r[2]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
      expect(r[3]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
      expect(r[4]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
      expect(r[5]).toMatchObject({ value: 12.5, quality: 'good' });
      await d.disconnect();
    });

    it('reads many objects in a few requests and survives a small maxObjects', async () => {
      const d = await open({ maxObjects: 25 });
      const items = Array.from({ length: 60 }, (_, i) => ({
        address: `AI${100 + i}`,
        type: 'float32' as const,
      }));
      const r = await d.read(items);
      expect(r.map((x) => x.value)).toEqual(items.map((_, i) => 100 + i));
      expect((d.diagnostics().details as { requests: number }).requests).toBeLessThanOrEqual(4);
      await d.disconnect();
    });

    it('works without ReadPropertyMultiple', async () => {
      const d = await open({ readMultiple: 'never' });
      const r = await d.read([
        { address: 'AI1', type: 'float32' },
        { address: 'AV2', type: 'float32' },
        { address: 'AI77', type: 'float32' },
      ]);
      expect(r[0]?.value).toBe(12.5);
      expect(r[2]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
      await d.disconnect();
    });

    it('follows a changing value and rejects when the device is gone', async () => {
      const d = await open({ timeoutMs: 400, retries: 0 });
      dev.set('analog-input,1', 33.25);
      await until(
        async () => (await d.read([{ address: 'AI1', type: 'float32' }]))[0]?.value === 33.25,
      );
      await dev.stop();
      await expect(d.read([{ address: 'AI1', type: 'float32' }])).rejects.toThrow(/no reply/);
      await d.disconnect();
    });

    it('connect fails when nothing answers', async () => {
      const d = new BacnetDriver(ctx, { host: '127.0.0.1', port: 9, timeoutMs: 200, retries: 0 });
      await expect(d.connect()).rejects.toThrow();
    });
  },
);
