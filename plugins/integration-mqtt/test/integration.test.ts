import mqtt from 'mqtt';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startBroker, type TestBroker } from '../../driver-mqtt/test/broker.js';
import {
  HomeAssistantBridge,
  MqttPublisher,
  globToRegExp,
  makeSelector,
  objectIds,
} from '../src/index.js';
import { FakeTags, waitFor } from './fake.js';

let broker: TestBroker;
let tags: FakeTags;
const stoppers: Array<() => Promise<void>> = [];
const msgs: Array<{ topic: string; payload: string; retain: boolean }> = [];
let spy: mqtt.MqttClient;

function seed() {
  tags.add({
    name: 'Tank.Level',
    type: 'float32',
    unit: 'm',
    groups: ['process'],
    description: 'Tank level',
  });
  tags.add({ name: 'Pump.Run', type: 'bool', access: 'readwrite', groups: ['process'] });
  tags.add({
    name: 'Pump.Speed',
    type: 'float32',
    access: 'readwrite',
    unit: '%',
    min: 0,
    max: 100,
  });
  tags.add({ name: 'Door.Open', type: 'bool' }, {});
  tags.add({ name: 'Locked.Valve', type: 'bool', access: 'readwrite' }, { confirm: true });
  tags.add({ name: 'Admin.Sp', type: 'float32', access: 'readwrite' }, { writeRole: 'engineer' });
  tags.set('Tank.Level', 2.5);
  tags.set('Pump.Run', false);
  tags.set('Pump.Speed', 40);
  tags.set('Door.Open', true);
  tags.set('Locked.Valve', false);
  tags.set('Admin.Sp', 1);
}

beforeEach(async () => {
  broker = await startBroker();
  tags = new FakeTags();
  msgs.length = 0;
  spy = await mqtt.connectAsync(broker.url);
  spy.on('message', (topic, payload, packet) =>
    msgs.push({ topic, payload: payload.toString(), retain: packet.retain }),
  );
  await spy.subscribeAsync('#');
});

afterEach(async () => {
  for (const s of stoppers.splice(0)) await s();
  await spy.endAsync(true);
  await broker.close();
});

const last = (topic: string) => [...msgs].reverse().find((m) => m.topic === topic);

describe('selectors', () => {
  it('globs, groups, exclude wins', () => {
    expect(globToRegExp('Tank.*').test('Tank.Level')).toBe(true);
    expect(globToRegExp('T?nk').test('Tank')).toBe(true);
    expect(globToRegExp('a.b').test('aXb')).toBe(false);
    const sel = makeSelector({ include: ['group:process'], exclude: ['Pump.Speed'] });
    expect(sel({ name: 'Tank.Level', type: 'float32', access: 'read', groups: ['process'] })).toBe(
      true,
    );
    expect(sel({ name: 'Pump.Speed', type: 'float32', access: 'read', groups: ['process'] })).toBe(
      false,
    );
    expect(sel({ name: 'X', type: 'float32', access: 'read', groups: [] })).toBe(false);
  });
  it('object ids are safe and unique', () => {
    const m = objectIds(['a.b', 'a_b', 'c d']);
    expect(new Set(m.values()).size).toBe(3);
    for (const id of m.values()) expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('mqtt-publish', () => {
  async function start(options: Record<string, unknown> = {}) {
    const p = new MqttPublisher(tags.context('plant'), {
      url: broker.url,
      reconnectPeriodMs: 100,
      ...options,
    });
    await p.start();
    stoppers.push(() => p.stop());
    return p;
  }

  it('publishes retained state at start and on change, with availability', async () => {
    seed();
    const p = await start();
    await waitFor(() => last('openscada/plant/Tank.Level') !== undefined);
    expect(last('openscada/plant/status')?.payload).toBe('online');
    const first = JSON.parse(last('openscada/plant/Tank.Level')!.payload);
    expect(first).toMatchObject({ v: 2.5, q: 'good', u: 'm' });
    tags.set('Tank.Level', 3.1);
    await waitFor(() => JSON.parse(last('openscada/plant/Tank.Level')!.payload).v === 3.1);
    expect(last('openscada/plant/Tank.Level')!.retain).toBe(false); // live delivery
    expect(p.diagnostics().state).toBe('connected');
    // a late subscriber gets the retained value
    const late: string[] = [];
    const c = await mqtt.connectAsync(broker.url);
    c.on('message', (_t, pl, pk) => pk.retain && late.push(pl.toString()));
    await c.subscribeAsync('openscada/plant/Tank.Level');
    await waitFor(() => late.length > 0);
    expect(JSON.parse(late[0]!).v).toBe(3.1);
    await c.endAsync(true);
  });

  it('value format, include/exclude, no retain', async () => {
    seed();
    await start({
      format: 'value',
      include: ['Tank.*', 'Door.*'],
      exclude: ['Door.*'],
      retain: false,
    });
    await waitFor(() => last('openscada/plant/Tank.Level') !== undefined);
    expect(last('openscada/plant/Tank.Level')!.payload).toBe('2.5');
    expect(last('openscada/plant/Pump.Run')).toBeUndefined();
    expect(last('openscada/plant/Door.Open')).toBeUndefined();
  });

  it('offline on clean stop and on connection loss (will)', async () => {
    seed();
    const p = await start();
    await waitFor(() => last('openscada/plant/status')?.payload === 'online');
    await p.stop();
    await waitFor(() => last('openscada/plant/status')?.payload === 'offline');
  });

  it('reconnects and republishes after the broker drops it', async () => {
    seed();
    await start();
    await waitFor(() => last('openscada/plant/Tank.Level') !== undefined);
    msgs.length = 0;
    broker.kickAll();
    await waitFor(
      () =>
        last('openscada/plant/Tank.Level') !== undefined &&
        last('openscada/plant/status')?.payload === 'online',
    );
  });

  it('throttles with minIntervalMs and sends the latest value', async () => {
    seed();
    await start({ minIntervalMs: 300 });
    await waitFor(() => last('openscada/plant/Tank.Level') !== undefined);
    msgs.length = 0;
    tags.set('Tank.Level', 10);
    tags.set('Tank.Level', 11);
    tags.set('Tank.Level', 12);
    await waitFor(() => JSON.parse(last('openscada/plant/Tank.Level')?.payload ?? '{}').v === 12);
    expect(msgs.filter((m) => m.topic === 'openscada/plant/Tank.Level').length).toBeLessThanOrEqual(
      2,
    );
  });

  it('refuses commands unless enabled', async () => {
    seed();
    const p = await start();
    await waitFor(() => p.diagnostics().state === 'connected');
    spy.publish('openscada/plant/Pump.Run/set', 'true');
    await new Promise((r) => setTimeout(r, 300));
    expect(tags.writes).toEqual([]);
  });

  it('accepted commands go through the write policy', async () => {
    seed();
    const p = await start({ commands: true });
    await waitFor(() => p.diagnostics().state === 'connected');
    await new Promise((r) => setTimeout(r, 200));
    spy.publish('openscada/plant/Pump.Run/set', 'true');
    spy.publish('openscada/plant/Pump.Speed/set', '55.5');
    spy.publish('openscada/plant/Locked.Valve/set', 'true'); // confirm required
    spy.publish('openscada/plant/Admin.Sp/set', '5'); // engineer role
    spy.publish('openscada/plant/Tank.Level/set', '9'); // read-only: no topic at all
    spy.publish('openscada/plant/Pump.Speed/set', 'abc'); // bad payload
    await waitFor(() => (p.diagnostics().details?.commandsRefused as number) >= 3);
    expect(tags.writes).toEqual([
      { name: 'Pump.Run', value: true },
      { name: 'Pump.Speed', value: 55.5 },
    ]);
    expect(p.diagnostics().details).toMatchObject({ commandsAccepted: 2, commandsRefused: 3 });
  });

  it('an unreachable broker does not throw and reports connecting', async () => {
    seed();
    const dead = await startBroker();
    const url = dead.url;
    await dead.close();
    const p = new MqttPublisher(tags.context(), { url, reconnectPeriodMs: 100 });
    await p.start();
    await new Promise((r) => setTimeout(r, 300));
    expect(['connecting', 'error']).toContain(p.diagnostics().state);
    await p.stop();
  });

  it('passwordEnv must exist', async () => {
    const p = new MqttPublisher(tags.context(), { url: broker.url, passwordEnv: 'NOPE_X' }, {});
    await expect(p.start()).rejects.toThrow(/NOPE_X/);
  });
});

describe('homeassistant', () => {
  async function start(options: Record<string, unknown> = {}) {
    const b = new HomeAssistantBridge(tags.context('plant'), {
      url: broker.url,
      reconnectPeriodMs: 100,
      version: '0.9',
      ...options,
    });
    await b.start();
    stoppers.push(() => b.stop());
    return b;
  }
  const cfg = (component: string, id: string) =>
    JSON.parse(last(`homeassistant/${component}/plant/${id}/config`)!.payload);

  it('publishes discovery configs with the documented fields', async () => {
    seed();
    await start({ commands: true });
    await waitFor(() => last('homeassistant/sensor/plant/Tank_Level/config') !== undefined);
    await waitFor(() => last('homeassistant/number/plant/Pump_Speed/config') !== undefined);

    const level = cfg('sensor', 'Tank_Level');
    expect(level).toMatchObject({
      name: 'Tank level',
      unique_id: 'openscada_plant_Tank_Level',
      state_topic: 'openscada/plant/Tank_Level/state',
      unit_of_measurement: 'm',
      state_class: 'measurement',
      availability_mode: 'all',
    });
    expect(level.availability).toEqual([
      { topic: 'openscada/plant/status' },
      { topic: 'openscada/plant/Tank_Level/availability' },
    ]);
    expect(level.device).toMatchObject({
      identifiers: ['openscada_plant'],
      manufacturer: 'OpenSCADA',
      sw_version: '0.9',
    });
    expect(level.command_topic).toBeUndefined();

    expect(cfg('binary_sensor', 'Door_Open')).toMatchObject({
      payload_on: 'ON',
      payload_off: 'OFF',
    });
    expect(cfg('switch', 'Pump_Run')).toMatchObject({
      command_topic: 'openscada/plant/Pump_Run/set',
    });
    expect(cfg('number', 'Pump_Speed')).toMatchObject({
      min: 0,
      max: 100,
      unit_of_measurement: '%',
      command_topic: 'openscada/plant/Pump_Speed/set',
    });

    expect(last('openscada/plant/Tank_Level/state')?.payload).toBe('2.5');
    expect(last('openscada/plant/Door_Open/state')?.payload).toBe('ON');
    expect(last('openscada/plant/Tank_Level/availability')?.payload).toBe('online');
  });

  it('read-only by default: writable tags become sensors', async () => {
    seed();
    await start();
    await waitFor(() => last('homeassistant/sensor/plant/Pump_Speed/config') !== undefined);
    expect(last('homeassistant/number/plant/Pump_Speed/config')).toBeUndefined();
    expect(last('homeassistant/switch/plant/Pump_Run/config')).toBeUndefined();
  });

  it('marks an entity unavailable when its quality is not good', async () => {
    seed();
    await start();
    await waitFor(() => last('openscada/plant/Tank_Level/availability')?.payload === 'online');
    tags.set('Tank.Level', null, 'bad');
    await waitFor(() => last('openscada/plant/Tank_Level/availability')?.payload === 'offline');
    tags.set('Tank.Level', 4);
    await waitFor(() => last('openscada/plant/Tank_Level/availability')?.payload === 'online');
    expect(last('openscada/plant/Tank_Level/state')?.payload).toBe('4');
  });

  it('republishes everything when Home Assistant announces it is online', async () => {
    seed();
    const b = await start();
    await waitFor(() => b.diagnostics().state === 'connected');
    await waitFor(() => last('homeassistant/sensor/plant/Tank_Level/config') !== undefined);
    await new Promise((r) => setTimeout(r, 200));
    msgs.length = 0;
    spy.publish('homeassistant/status', 'online');
    await waitFor(() => last('homeassistant/sensor/plant/Tank_Level/config') !== undefined);
  });

  it('commands from Home Assistant use the write policy', async () => {
    seed();
    const b = await start({ commands: true });
    await waitFor(() => b.diagnostics().state === 'connected');
    await new Promise((r) => setTimeout(r, 200));
    spy.publish('openscada/plant/Pump_Run/set', 'ON');
    spy.publish('openscada/plant/Pump_Speed/set', '70');
    await waitFor(() => tags.writes.length === 2);
    expect(tags.writes).toEqual([
      { name: 'Pump.Run', value: true },
      { name: 'Pump.Speed', value: 70 },
    ]);
  });

  it('never exposes confirm / elevated-role tags as writable', async () => {
    seed();
    const b = await start({ commands: true });
    await waitFor(() => b.diagnostics().state === 'connected');
    await new Promise((r) => setTimeout(r, 200));
    spy.publish('openscada/plant/Locked_Valve/set', 'ON');
    spy.publish('openscada/plant/Admin_Sp/set', '3');
    await waitFor(() => (b.diagnostics().details?.commandsRefused as number) >= 2);
    expect(tags.writes).toEqual([]);
  });
});
