import type { AedesPublishPacket } from 'aedes';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DriverContext, ItemUpdate } from '@openscada/plugin-api';
import type { SparkplugDriver } from '../src/index.js';
import { sparkplugFactory, parseAddress } from '../src/index.js';
import { startBroker, type TestBroker } from '../../driver-mqtt/test/broker.js';
import { EdgeSim } from './edge.js';

let now = 1_000_000;
const ctx: DriverContext = {
  connectionName: 'sp',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: () => now,
};

let broker: TestBroker;
let packets: AedesPublishPacket[];
let edge: EdgeSim;
const opts = () => ({ url: broker.url, groupId: 'plant' });

beforeEach(async () => {
  now = 1_000_000;
  broker = await startBroker();
  packets = [];
  broker.aedes.on('publish', (p) => packets.push(p as AedesPublishPacket));
  edge = new EdgeSim(broker.url, 'plant', 'line1');
  edge.nodeMetrics = [
    { name: 'Temp', alias: 1, datatype: 9, floatValue: 20.5 },
    { name: 'Count', alias: 2, datatype: 3, intValue: 4294967291 }, // -5
    { name: 'Inputs/Run', alias: 3, datatype: 11, booleanValue: true },
    { name: 'Setpoint', alias: 4, datatype: 10, doubleValue: 50 },
  ];
  edge.deviceMetrics = { pump1: [{ name: 'Speed', alias: 1, datatype: 9, floatValue: 1450 }] };
});
afterEach(async () => {
  await edge.end().catch(() => undefined);
  await broker.close();
});

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

const last = (got: ItemUpdate[], addr: string) =>
  [...got].reverse().find((u) => u.address === addr);

async function start(extra: Record<string, unknown> = {}) {
  const d = sparkplugFactory.create(ctx, { ...opts(), ...extra }) as SparkplugDriver;
  await d.connect();
  const got: ItemUpdate[] = [];
  return { d, got };
}

describe('address', () => {
  it('parses node and device metrics', () => {
    expect(parseAddress('line1::Temp')).toEqual({ edge: 'line1', metric: 'Temp' });
    expect(parseAddress('line1/pump1::Inputs/Run')).toEqual({
      edge: 'line1',
      device: 'pump1',
      metric: 'Inputs/Run',
    });
    expect(() => parseAddress('line1/Temp')).toThrow(/expected/);
    expect(() => parseAddress('a/b/c::m')).toThrow(/expected/);
  });
});

describe('sparkplug driver', () => {
  it('follows births, aliased data, device metrics and negative integers', async () => {
    await edge.connect();
    const { d, got } = await start();
    await d.subscribe!(
      [
        { address: 'line1::Temp', type: 'float32' },
        { address: 'line1::Count', type: 'int32' },
        { address: 'line1::Inputs/Run', type: 'bool' },
        { address: 'line1/pump1::Speed', type: 'float32' },
      ],
      (u) => got.push(...u),
    );
    // the driver asked the node to publish its birth; the simulated node answers
    await until(() => edge.births >= 1 && got.length >= 4);
    expect(last(got, 'line1::Temp')).toMatchObject({ value: 20.5, quality: 'good' });
    expect(last(got, 'line1::Count')!.value).toBe(-5);
    expect(last(got, 'line1::Inputs/Run')!.value).toBe(true);
    expect(last(got, 'line1/pump1::Speed')!.value).toBe(1450);

    // data messages carry aliases only
    await edge.pub('NDATA', undefined, [{ alias: 1, datatype: 9, floatValue: 21.75 }]);
    await edge.pub('DDATA', 'pump1', [{ alias: 1, datatype: 9, floatValue: 1500 }]);
    await until(
      () =>
        last(got, 'line1::Temp')!.value === 21.75 &&
        last(got, 'line1/pump1::Speed')!.value === 1500,
    );

    // historical data does not update the real-time value
    await edge.pub('NDATA', undefined, [
      { alias: 1, datatype: 9, floatValue: 99, isHistorical: true },
    ]);
    await edge.pub('NDATA', undefined, [{ alias: 2, datatype: 3, intValue: 7 }]);
    await until(() => last(got, 'line1::Count')!.value === 7);
    expect(last(got, 'line1::Temp')!.value).toBe(21.75);

    const r = await d.read([{ address: 'line1::Temp' }, { address: 'other::X' }]);
    expect(r[0]).toMatchObject({ value: 21.75, quality: 'good' });
    expect(r[1]).toMatchObject({ quality: 'bad', subQuality: 'no_data' });
    await d.disconnect();
  });

  it('publishes the retained STATE message: online at start, offline on a clean stop and as a will', async () => {
    const { d } = await start({ hostId: 'scada1' });
    const states = () =>
      packets
        .filter((p) => p.topic === 'spBv1.0/STATE/scada1')
        .map((p) => ({ ...JSON.parse(p.payload.toString()), retain: p.retain, qos: p.qos }));
    await until(() => states().length >= 1);
    expect(states()[0]).toMatchObject({ online: true, retain: true, qos: 1 });
    await d.disconnect();
    await until(() => states().length >= 2);
    expect(states()[1]).toMatchObject({ online: false, retain: true });

    // a crash (no clean disconnect): the broker publishes the will
    const d2 = sparkplugFactory.create(ctx, { ...opts(), hostId: 'scada2' });
    await d2.connect();
    broker.kickAll();
    await until(() =>
      packets.some(
        (p) =>
          p.topic === 'spBv1.0/STATE/scada2' && JSON.parse(p.payload.toString()).online === false,
      ),
    );
    await d2.disconnect();
  });

  it('a passive consumer (primaryHost: false) publishes no STATE', async () => {
    const { d } = await start({ primaryHost: false });
    await new Promise((r) => setTimeout(r, 150));
    expect(packets.filter((p) => p.topic.startsWith('spBv1.0/STATE/'))).toHaveLength(0);
    await d.disconnect();
  });

  it('death certificates mark metrics bad; a stale death (old bdSeq) is ignored', async () => {
    await edge.connect();
    const { d, got } = await start();
    await d.subscribe!(
      [
        { address: 'line1::Temp', type: 'float32' },
        { address: 'line1/pump1::Speed', type: 'float32' },
      ],
      (u) => got.push(...u),
    );
    await until(() => got.length >= 2);

    await edge.pub('NDEATH', undefined, [{ name: 'bdSeq', datatype: 4, longValue: 99 }]); // not this session
    await new Promise((r) => setTimeout(r, 100));
    expect(last(got, 'line1::Temp')).toMatchObject({ quality: 'good' });

    await edge.pub('DDEATH', 'pump1', []);
    await until(() => last(got, 'line1/pump1::Speed')!.quality === 'bad');
    expect(last(got, 'line1/pump1::Speed')).toMatchObject({ subQuality: 'not_connected' });
    expect(last(got, 'line1::Temp')!.quality).toBe('good');

    await edge.pub('NDEATH', undefined, [{ name: 'bdSeq', datatype: 4, longValue: edge.bdSeq }]);
    await until(() => last(got, 'line1::Temp')!.quality === 'bad');
    expect(last(got, 'line1::Temp')).toMatchObject({ subQuality: 'not_connected' });

    // the node comes back with a new session
    edge.bdSeq = 2;
    await edge.birth();
    await until(() => last(got, 'line1::Temp')!.quality === 'good');
    await until(() => last(got, 'line1/pump1::Speed')!.quality === 'good');
    await d.disconnect();
  });

  it('asks for a rebirth after a sequence gap and after an unknown alias', async () => {
    await edge.connect();
    const { d, got } = await start();
    await d.subscribe!([{ address: 'line1::Temp', type: 'float32' }], (u) => got.push(...u));
    await until(() => got.length >= 1);
    const births = edge.births;

    now += 6000; // past the rebirth rate limit (the start-up request was just made)
    await edge.pub('NDATA', undefined, [{ alias: 1, datatype: 9, floatValue: 30 }], 5); // expected 1
    await until(() => edge.births > births);
    expect(last(got, 'line1::Temp')!.value).toBe(20.5); // the out-of-sequence value was not applied
    expect((d.diagnostics().details as Record<string, number>).seqGaps).toBe(1);

    now += 6000; // past the rebirth rate limit
    const b2 = edge.births;
    await edge.pub('NDATA', undefined, [{ alias: 77, datatype: 9, floatValue: 1 }]);
    await until(() => edge.births > b2);
    await d.disconnect();
  });

  it('writes with NCMD/DCMD using the datatype announced in the birth', async () => {
    await edge.connect();
    const { d, got } = await start();
    await d.subscribe!(
      [
        { address: 'line1::Setpoint', type: 'float64' },
        { address: 'line1/pump1::Speed', type: 'float32' },
      ],
      (u) => got.push(...u),
    );
    await until(() => got.length >= 2);
    edge.commands.length = 0;

    expect(await d.write({ address: 'line1::Setpoint', type: 'float64' }, 62.5)).toEqual({
      ok: true,
    });
    expect(await d.write({ address: 'line1::Inputs/Run', type: 'bool' }, false)).toEqual({
      ok: true,
    });
    expect(await d.write({ address: 'line1/pump1::Speed', type: 'float32' }, 900)).toEqual({
      ok: true,
    });
    await until(() => edge.commands.length === 3);
    expect(edge.commands[0]).toMatchObject({ topic: 'spBv1.0/plant/NCMD/line1' });
    expect(edge.commands[0]!.metrics[0]).toMatchObject({
      name: 'Setpoint',
      datatype: 10,
      doubleValue: 62.5,
    });
    expect(edge.commands[1]!.metrics[0]).toMatchObject({ name: 'Inputs/Run', datatype: 11 });
    expect(edge.commands[1]!.metrics[0]!.booleanValue ?? false).toBe(false);
    expect(edge.commands[2]).toMatchObject({ topic: 'spBv1.0/plant/DCMD/line1/pump1' });
    expect(edge.commands[2]!.metrics[0]).toMatchObject({
      name: 'Speed',
      datatype: 9,
      floatValue: 900,
    });

    const unborn = await d.write({ address: 'line1::Nope', type: 'float32' }, 1);
    expect(unborn.ok).toBe(false);
    expect(unborn.error).toMatch(/not been born/);

    await edge.pub('NDEATH', undefined, [{ name: 'bdSeq', datatype: 4, longValue: edge.bdSeq }]);
    await until(() => last(got, 'line1::Setpoint')!.quality === 'bad');
    expect((await d.write({ address: 'line1::Setpoint', type: 'float64' }, 1)).error).toMatch(
      /offline/,
    );
    await d.disconnect();
  });

  it('browses nodes, devices and metrics', async () => {
    await edge.connect();
    const { d, got } = await start();
    await d.subscribe!([{ address: 'line1::Temp', type: 'float32' }], (u) => got.push(...u));
    await until(() => got.length >= 1 && edge.births >= 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(await d.browse!()).toEqual([{ path: 'line1', name: 'line1', hasChildren: true }]);
    const node = await d.browse!('line1');
    expect(node.map((n) => n.path)).toEqual([
      'line1/pump1',
      'line1::Count',
      'line1::Inputs/Run',
      'line1::Setpoint',
      'line1::Temp',
    ]);
    expect(node.find((n) => n.name === 'Count')).toMatchObject({
      type: 'int32',
      hasChildren: false,
    });
    expect(await d.browse!('line1/pump1')).toEqual([
      { path: 'line1/pump1::Speed', name: 'Speed', type: 'float32', hasChildren: false },
    ]);
    expect(await d.browse!('ghost')).toEqual([]);
    await d.disconnect();
  });

  it('ignores other groups and malformed payloads', async () => {
    const other = new EdgeSim(broker.url, 'other-group', 'line1');
    other.nodeMetrics = [{ name: 'Temp', alias: 1, datatype: 9, floatValue: 1 }];
    await other.connect();
    await edge.connect();
    const { d, got } = await start();
    await d.subscribe!([{ address: 'line1::Temp', type: 'float32' }], (u) => got.push(...u));
    await other.birth();
    await until(() => got.length >= 1);
    expect(last(got, 'line1::Temp')!.value).toBe(20.5);
    // garbage on a valid topic
    await other.client.publishAsync('spBv1.0/plant/NDATA/line1', Buffer.from([0xff, 0xff, 0xff]));
    await until(() => (d.diagnostics().details as Record<string, number>).badMessages === 1);
    expect(last(got, 'line1::Temp')!.quality).toBe('good');
    await other.end();
    await d.disconnect();
  });

  it('validates its options with the schema', () => {
    expect(sparkplugFactory.optionsSchema).toMatchObject({ required: ['url', 'groupId'] });
  });

  it('exposes the metrics it published in diagnostics', async () => {
    const { d } = await start();
    expect(d.diagnostics().details).toMatchObject({
      group: 'plant',
      primaryHost: true,
      connected: true,
    });
    await d.disconnect();
  });
});
