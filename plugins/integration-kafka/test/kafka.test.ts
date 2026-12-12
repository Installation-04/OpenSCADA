import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { Kafka, logLevel } from 'kafkajs';
import { FakeTags, waitFor } from '../../integration-mqtt/test/fake.js';
import { KafkaExporter, type KafkaOptions } from '../src/index.js';

// A real Apache Kafka from test/kafka-up.sh: OPENSCADA_TEST_KAFKA_BROKER=127.0.0.1:19092
const BROKER = process.env['OPENSCADA_TEST_KAFKA_BROKER'];
const CONTAINER = process.env['OPENSCADA_TEST_KAFKA_CONTAINER']; // lets the test restart the broker

let exporter: KafkaExporter | undefined;
afterEach(async () => {
  await exporter?.stop();
  exporter = undefined;
});

function setup(extra: Partial<KafkaOptions> = {}, env: Record<string, string> = {}) {
  const tags = new FakeTags();
  tags.add({ name: 'Level', type: 'float32', unit: 'm', groups: ['a'] });
  tags.add({ name: 'Other', type: 'float32', groups: ['b'] });
  const ctx = tags.context('kafka');
  const alarmListeners: Array<(e: never) => void> = [];
  (ctx as { alarms: unknown }).alarms = {
    onEvent: (cb: (e: never) => void) => {
      alarmListeners.push(cb);
      return () => undefined;
    },
  };
  exporter = new KafkaExporter(
    ctx,
    {
      brokers: [BROKER ?? '127.0.0.1:1'],
      flushIntervalMs: 50,
      retryMs: 200,
      timeoutMs: 3000,
      ...extra,
    },
    env,
  );
  return { tags, alarm: (e: object) => alarmListeners.forEach((l) => l(e as never)) };
}

async function consume(topic: string, want: number, ms = 20000) {
  const kafka = new Kafka({
    brokers: [BROKER!],
    logLevel: logLevel.NOTHING,
    clientId: 'test-consumer',
  });
  const admin = kafka.admin();
  await admin.connect();
  await admin
    .createTopics({ topics: [{ topic, numPartitions: 1 }], waitForLeaders: true })
    .catch(() => false);
  await admin.disconnect();
  const consumer = kafka.consumer({ groupId: `g-${randomUUID()}` });
  const got: Array<{ key: string; value: Record<string, unknown> }> = [];
  await consumer.connect();
  await consumer.subscribe({ topic, fromBeginning: true });
  await consumer.run({
    eachMessage: async ({ message }) => {
      got.push({ key: message.key!.toString(), value: JSON.parse(message.value!.toString()) });
    },
  });
  return {
    got,
    done: async () => {
      await waitFor(() => got.length >= want, ms);
      await consumer.disconnect();
    },
    stop: () => consumer.disconnect(),
  };
}

describe.skipIf(!BROKER)('Kafka exporter against a real Apache Kafka', () => {
  it('publishes selected tag changes keyed by tag name, and alarm events to their own topic', async () => {
    const topic = `tags-${randomUUID().slice(0, 8)}`;
    const alarmTopic = `alarms-${randomUUID().slice(0, 8)}`;
    const { tags, alarm } = setup({ topic, alarmTopic, include: ['group:a'] });
    await exporter!.start();
    tags.set('Level', 1.5);
    tags.set('Level', 2.5);
    tags.set('Other', 9);
    alarm({ id: 1, time: 1, alarm: 'Tank.High', event: 'activate', priority: 'high' });
    await waitFor(() => (exporter!.diagnostics().details as { sent: number }).sent === 3, 20000);
    expect(exporter!.diagnostics().state).toBe('connected');
    const c1 = await consume(topic, 2);
    await c1.done();
    expect(c1.got.map((m) => [m.key, m.value.value, m.value.unit, m.value.quality])).toEqual([
      ['Level', 1.5, 'm', 'good'],
      ['Level', 2.5, 'm', 'good'],
    ]);
    const c2 = await consume(alarmTopic, 1);
    await c2.done();
    expect(c2.got[0]).toMatchObject({
      key: 'Tank.High',
      value: { alarm: 'Tank.High', event: 'activate' },
    });
  }, 60000);

  it('keeps the order of one tag (same key, same partition)', async () => {
    const topic = `order-${randomUUID().slice(0, 8)}`;
    const { tags } = setup({ topic, batchSize: 7 });
    await exporter!.start();
    for (let i = 0; i < 50; i++) tags.set('Level', i);
    await waitFor(() => (exporter!.diagnostics().details as { sent: number }).sent === 50, 20000);
    const c = await consume(topic, 50);
    await c.done();
    expect(c.got.map((m) => m.value.value)).toEqual(Array.from({ length: 50 }, (_, i) => i));
  }, 60000);

  it.skipIf(!CONTAINER)(
    'survives a broker restart and delivers what was queued meanwhile',
    async () => {
      const topic = `restart-${randomUUID().slice(0, 8)}`;
      const { tags } = setup({ topic });
      await exporter!.start();
      tags.set('Level', 1);
      await waitFor(() => (exporter!.diagnostics().details as { sent: number }).sent === 1, 20000);
      const before = (exporter!.diagnostics().details as { failures: number }).failures;
      try {
        spawnSync('docker', ['stop', '-t', '1', CONTAINER!]);
        tags.set('Level', 2);
        tags.set('Level', 3);
        await waitFor(
          () => (exporter!.diagnostics().details as { failures: number }).failures > before,
          30000,
        );
        expect(exporter!.diagnostics().state).toBe('error');
        spawnSync('docker', ['start', CONTAINER!]);
        await waitFor(() => (exporter!.diagnostics().details as { sent: number }).sent >= 3, 90000);
        const c = await consume(topic, 3, 30000);
        await c.done();
        const values = c.got.map((m) => m.value.value);
        expect(values.slice(0, 1)).toEqual([1]);
        expect(values).toContain(2);
        expect(values).toContain(3);
        expect(values.lastIndexOf(2)).toBeLessThan(values.lastIndexOf(3));
      } finally {
        spawnSync('docker', ['start', CONTAINER!]); // never leave the broker stopped
      }
    },
    180000,
  );
});

describe('Kafka exporter without a broker', () => {
  it('starts anyway, reports an error and bounds its queue', async () => {
    const { tags } = setup({ brokers: ['127.0.0.1:1'], maxQueue: 100, retryMs: 60_000 });
    await exporter!.start();
    for (let i = 0; i < 250; i++) tags.set('Level', i);
    await waitFor(() => exporter!.diagnostics().state === 'error', 15000);
    const d = exporter!.diagnostics().details as {
      queued: number;
      dropped: number;
      lastError: string;
    };
    expect(d.queued).toBeLessThanOrEqual(100);
    expect(d.dropped).toBeGreaterThanOrEqual(150);
    expect(d.lastError).toBeTruthy();
  }, 30000);
  it('refuses to start when the SASL password variable is missing, and never shows the password', async () => {
    setup({ sasl: { mechanism: 'plain', username: 'u', passwordEnv: 'KAFKA_PW' } });
    await expect(exporter!.start()).rejects.toThrow(/KAFKA_PW/);
    setup(
      {
        brokers: ['127.0.0.1:1'],
        sasl: { mechanism: 'scram-sha-256', username: 'u', passwordEnv: 'KAFKA_PW' },
      },
      { KAFKA_PW: 'sekret-pw' },
    );
    await exporter!.start();
    exporter!.diagnostics();
    expect(JSON.stringify(exporter!.diagnostics())).not.toContain('sekret-pw');
  });
});
