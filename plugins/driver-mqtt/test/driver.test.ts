import mqtt from 'mqtt';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DriverContext, ItemUpdate } from '@openscada/plugin-api';
import { mqttFactory, MqttDriver } from '../src/index.js';
import { startBroker, type TestBroker } from './broker.js';

const ctx: DriverContext = {
  connectionName: 'broker',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: Date.now,
};

let broker: TestBroker;
beforeEach(async () => {
  broker = await startBroker();
});
afterEach(async () => {
  await broker.close();
});

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

async function external() {
  return mqtt.connectAsync(broker.url);
}

describe('mqtt driver', () => {
  it('delivers retained and live values, with JSON paths and type conversion', async () => {
    const ext = await external();
    await ext.publishAsync('plant/level', '41.5', { retain: true });
    const d = mqttFactory.create(ctx, { url: broker.url });
    await d.connect();
    const got: ItemUpdate[] = [];
    await d.subscribe!(
      [
        { address: 'plant/level', type: 'float32' },
        { address: 'plant/pump#state.on', type: 'bool' },
        { address: 'plant/name', type: 'string' },
      ],
      (u) => got.push(...u),
    );
    await until(() => got.some((u) => u.address === 'plant/level'));
    expect(got.find((u) => u.address === 'plant/level')).toMatchObject({
      value: 41.5,
      quality: 'good',
    });

    await ext.publishAsync('plant/pump', '{"state":{"on":true}}');
    await ext.publishAsync('plant/name', 'Tank 1');
    await until(() => got.length >= 3);
    expect(got.find((u) => u.address === 'plant/pump#state.on')!.value).toBe(true);
    expect(got.find((u) => u.address === 'plant/name')!.value).toBe('Tank 1');

    const r = await d.read([
      { address: 'plant/level', type: 'float32' },
      { address: 'nothing/yet', type: 'float32' },
    ]);
    expect(r[0]).toMatchObject({ value: 41.5, quality: 'good' });
    expect(r[1]).toMatchObject({ quality: 'bad', subQuality: 'no_data' });
    await d.disconnect();
    await ext.endAsync();
  });

  it('marks a tag bad when a payload cannot be decoded, and recovers', async () => {
    const ext = await external();
    const d = mqttFactory.create(ctx, { url: broker.url });
    await d.connect();
    const got: ItemUpdate[] = [];
    await d.subscribe!([{ address: 'x/v', type: 'float32' }], (u) => got.push(...u));
    await ext.publishAsync('x/v', 'garbage');
    await until(() => got.length === 1);
    expect(got[0]).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
    await ext.publishAsync('x/v', '3');
    await until(() => got.length === 2);
    expect(got[1]).toMatchObject({ value: 3, quality: 'good' });
    expect((d.diagnostics().details as Record<string, number>).decodeErrors).toBe(1);
    await d.disconnect();
    await ext.endAsync();
  });

  it('publishes on write (raw, JSON path, retained)', async () => {
    const ext = await external();
    const seen: Array<{ topic: string; payload: string; retain: boolean }> = [];
    await ext.subscribeAsync('cmd/#');
    ext.on('message', (topic, payload, pkt) =>
      seen.push({ topic, payload: payload.toString(), retain: pkt.retain }),
    );
    const d = mqttFactory.create(ctx, { url: broker.url, writeRetain: true });
    await d.connect();
    expect(await d.write({ address: 'cmd/setpoint', type: 'float32' }, 12.5)).toEqual({ ok: true });
    expect(await d.write({ address: 'cmd/pump#on', type: 'bool' }, true)).toEqual({ ok: true });
    await until(() => seen.length === 2);
    expect(seen[0]).toMatchObject({ topic: 'cmd/setpoint', payload: '12.5' });
    expect(seen[1]).toMatchObject({ topic: 'cmd/pump', payload: '{"on":true}' });
    // retained copy is served to a late subscriber
    const late = await external();
    const retained: string[] = [];
    late.on('message', (t, p) => retained.push(`${t}=${p.toString()}`));
    await late.subscribeAsync('cmd/setpoint');
    await until(() => retained.length === 1);
    expect(retained[0]).toBe('cmd/setpoint=12.5');
    await late.endAsync();
    await d.disconnect();
    await ext.endAsync();
  });

  it('write fails cleanly when not connected', async () => {
    const d = new MqttDriver(ctx, { url: broker.url });
    const r = await d.write({ address: 'a/b' }, 1);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not connected/);
  });

  it('reports a lost connection through onError (the core then reconnects)', async () => {
    const d = mqttFactory.create(ctx, { url: broker.url });
    await d.connect();
    let err: Error | undefined;
    await d.subscribe!([{ address: 'a/b', type: 'float32' }], () => {}, {
      onError: (e) => (err = e),
    });
    broker.kickAll();
    await until(() => err !== undefined);
    expect(err!.message).toMatch(/lost/);
    await d.disconnect();
  });

  it('connects again after a broker restart', async () => {
    const port = broker.port;
    const d = mqttFactory.create(ctx, { url: broker.url });
    await d.connect();
    let lost = false;
    await d.subscribe!([{ address: 'a/b', type: 'float32' }], () => {}, {
      onError: () => (lost = true),
    });
    await broker.close();
    await until(() => lost);
    await d.disconnect();
    broker = await startBroker({ port });
    const got: ItemUpdate[] = [];
    await d.connect();
    await d.subscribe!([{ address: 'a/b', type: 'float32' }], (u) => got.push(...u));
    const ext = await external();
    await ext.publishAsync('a/b', '5');
    await until(() => got.length === 1);
    expect(got[0]!.value).toBe(5);
    await d.disconnect();
    await ext.endAsync();
  });

  it('authenticates with a password taken from the environment', async () => {
    await broker.close();
    broker = await startBroker({ user: 'scada', password: 's3cret pass' });
    const ok = new MqttDriver(
      ctx,
      { url: broker.url, username: 'scada', passwordEnv: 'MQTT_TEST_PW' },
      { MQTT_TEST_PW: 's3cret pass' },
    );
    await ok.connect();
    await ok.disconnect();

    const bad = new MqttDriver(
      ctx,
      { url: broker.url, username: 'scada', passwordEnv: 'MQTT_TEST_PW' },
      { MQTT_TEST_PW: 'wrong' },
    );
    await expect(bad.connect()).rejects.toThrow();

    const missing = new MqttDriver(
      ctx,
      { url: broker.url, username: 'scada', passwordEnv: 'NOPE' },
      {},
    );
    await expect(missing.connect()).rejects.toThrow(/NOPE/);
  });

  it('validates options with the schema', () => {
    expect(mqttFactory.optionsSchema).toMatchObject({ required: ['url'] });
  });
});
