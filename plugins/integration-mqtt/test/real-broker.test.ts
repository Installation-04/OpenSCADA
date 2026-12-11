/**
 * Runs against a real MQTT broker (e.g. Mosquitto) when OPENSCADA_TEST_MQTT_URL is set,
 * for example `OPENSCADA_TEST_MQTT_URL=mqtt://127.0.0.1:1883 pnpm vitest run real-broker`.
 * Skipped otherwise; CI starts an eclipse-mosquitto service container.
 */
import { randomUUID } from 'node:crypto';
import mqtt from 'mqtt';
import { afterAll, describe, expect, it } from 'vitest';
import type { ItemUpdate } from '@openscada/plugin-api';
import { mqttFactory } from '../../driver-mqtt/src/index.js';
import { sparkplugFactory } from '../../driver-sparkplug/src/index.js';
import { EdgeSim } from '../../driver-sparkplug/test/edge.js';
import { HomeAssistantBridge, MqttPublisher } from '../src/index.js';
import { FakeTags, waitFor } from './fake.js';

const URL = process.env['OPENSCADA_TEST_MQTT_URL'];
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const id = randomUUID().slice(0, 8);
const clients: mqtt.MqttClient[] = [];
afterAll(async () => {
  for (const c of clients) await c.endAsync(true).catch(() => undefined);
});

describe.skipIf(!URL)('real MQTT broker', () => {
  it('mqtt-publish → MQTT driver round trip, retained state and commands', async () => {
    const tags = new FakeTags();
    tags.add({ name: 'Level', type: 'float32', unit: 'm' });
    tags.add({ name: 'Run', type: 'bool', access: 'readwrite' });
    tags.set('Level', 1.5);
    tags.set('Run', false);
    const base = `openscada-test/${id}/pub`;
    const pub = new MqttPublisher(tags.context('t'), {
      url: URL!,
      baseTopic: base,
      commands: true,
      reconnectPeriodMs: 200,
    });
    await pub.start();
    try {
      await waitFor(() => pub.diagnostics().state === 'connected', 8000);
      const d = mqttFactory.create({ connectionName: 'b', logger, now: Date.now }, { url: URL! });
      await d.connect();
      const got: ItemUpdate[] = [];
      await d.subscribe!([{ address: `${base}/Level#v`, type: 'float32' }], (u) => got.push(...u));
      await waitFor(() => got.some((u) => u.value === 1.5), 8000); // retained value
      tags.set('Level', 2.5);
      await waitFor(() => got.some((u) => u.value === 2.5), 8000);

      const cmd = await d.write!({ address: `${base}/Run/set`, type: 'string' }, 'true');
      expect(cmd.ok).toBe(true);
      await waitFor(() => tags.writes.some((w) => w.name === 'Run' && w.value === true), 8000);
      await d.disconnect();
    } finally {
      await pub.stop();
    }
    // goodbye status is retained
    const c = await mqtt.connectAsync(URL!);
    clients.push(c);
    const status: string[] = [];
    c.on('message', (_t, p) => status.push(p.toString()));
    await c.subscribeAsync(`${base}/status`);
    await waitFor(() => status.includes('offline'), 8000);
  });

  it('Home Assistant discovery is retained on the broker', async () => {
    const tags = new FakeTags();
    tags.add({ name: 'Temp', type: 'float32', unit: '°C' });
    tags.set('Temp', 21);
    const node = `t${id}`;
    const ha = new HomeAssistantBridge(tags.context('ha'), {
      url: URL!,
      nodeId: node,
      discoveryPrefix: `ha-test-${id}`,
    });
    await ha.start();
    try {
      const c = await mqtt.connectAsync(URL!);
      clients.push(c);
      const cfg: string[] = [];
      c.on('message', (_t, p) => cfg.push(p.toString()));
      await c.subscribeAsync(`ha-test-${id}/sensor/${node}/Temp/config`);
      await waitFor(() => cfg.length > 0, 8000);
      expect(JSON.parse(cfg[0]!)).toMatchObject({
        unit_of_measurement: '°C',
        state_class: 'measurement',
      });
    } finally {
      await ha.stop();
    }
  });

  it('Sparkplug B host application sees a protobuf birth from an edge node', async () => {
    const group = `g${id}`;
    const edge = new EdgeSim(URL!, group, 'edge1');
    edge.nodeMetrics = [{ name: 'Temp', alias: 1, datatype: 9, floatValue: 20.5 }];
    const d = sparkplugFactory.create(
      { connectionName: 'sp', logger, now: Date.now },
      { url: URL!, groupId: group, hostId: `h${id}` },
    );
    await d.connect();
    const got: ItemUpdate[] = [];
    await d.subscribe!([{ address: 'edge1::Temp', type: 'float32' }], (u) => got.push(...u));
    try {
      await edge.connect();
      await edge.birth();
      await waitFor(() => got.some((u) => u.value === 20.5), 8000);
    } finally {
      await edge.end().catch(() => undefined);
      await d.disconnect();
    }
  });
});
