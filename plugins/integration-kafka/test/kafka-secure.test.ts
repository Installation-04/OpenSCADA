import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeTags, waitFor } from '../../integration-mqtt/test/fake.js';
import { KafkaExporter, type KafkaOptions } from '../src/index.js';

// A TLS + SASL Apache Kafka from test/kafka-secure-up.sh:
//   OPENSCADA_TEST_KAFKA_SECURE_BROKER=127.0.0.1:19095  OPENSCADA_TEST_KAFKA_CA=/tmp/openscada-kafka-tls/ca.pem
//   OPENSCADA_TEST_KAFKA_SECURE_CONTAINER=openscada-kafka-secure (read-back through the broker's own console consumer)
const BROKER = process.env['OPENSCADA_TEST_KAFKA_SECURE_BROKER'];
const CA = process.env['OPENSCADA_TEST_KAFKA_CA'];
const CONTAINER = process.env['OPENSCADA_TEST_KAFKA_SECURE_CONTAINER'] ?? 'openscada-kafka-secure';

let exporter: KafkaExporter | undefined;
afterEach(async () => {
  await exporter?.stop();
  exporter = undefined;
});

function setup(extra: Partial<KafkaOptions>, env: Record<string, string>) {
  const tags = new FakeTags();
  tags.add({ name: 'Level', type: 'float32', unit: 'm' });
  exporter = new KafkaExporter(
    tags.context('kafka'),
    {
      brokers: [BROKER!],
      flushIntervalMs: 50,
      retryMs: 300,
      timeoutMs: 5000,
      ...extra,
    },
    env,
  );
  return tags;
}

const sent = () => (exporter!.diagnostics().details as { sent: number }).sent;
const failures = () => (exporter!.diagnostics().details as { failures: number }).failures;

// Reads a topic with Kafka's own console consumer on the broker's internal listener: independent of kafkajs.
function readBack(topic: string, count: number): Array<{ key: string; value: number }> {
  const r = spawnSync(
    'docker',
    [
      'exec',
      CONTAINER,
      '/opt/kafka/bin/kafka-console-consumer.sh',
      '--bootstrap-server',
      'localhost:9094',
      '--topic',
      topic,
      '--from-beginning',
      '--max-messages',
      String(count),
      '--timeout-ms',
      '60000',
      '--property',
      'print.key=true',
      '--property',
      'key.separator=|',
    ],
    { encoding: 'utf8', timeout: 120000 },
  );
  return r.stdout
    .split('\n')
    .filter((l) => l.includes('|{'))
    .map((l) => {
      const i = l.indexOf('|');
      return { key: l.slice(0, i), value: (JSON.parse(l.slice(i + 1)) as { value: number }).value };
    });
}

describe.skipIf(!BROKER || !CA)(
  'Kafka exporter against a secured Apache Kafka (TLS + SASL)',
  () => {
    const secure = (
      mechanism: string,
      username: string,
      passwordEnv = 'KP',
    ): Partial<KafkaOptions> =>
      ({
        ssl: true,
        caFile: CA!,
        sasl: { mechanism, username, passwordEnv },
      }) as Partial<KafkaOptions>;

    it.each([
      ['plain', 'openscada', 'plain-test-pw'],
      ['scram-sha-256', 'scramuser', 'scram-test-pw'],
      ['scram-sha-512', 'scramuser', 'scram-test-pw'],
    ])(
      'delivers over TLS with SASL %s',
      async (mechanism, user, password) => {
        const topic = `sec-${mechanism}-${randomUUID().slice(0, 8)}`;
        const tags = setup({ topic, ...secure(mechanism, user) }, { KP: password });
        await exporter!.start();
        tags.set('Level', 1.5);
        tags.set('Level', 2.5);
        await waitFor(() => sent() === 2, 60000);
        expect(exporter!.diagnostics().state).toBe('connected');
        expect(readBack(topic, 2)).toEqual([
          { key: 'Level', value: 1.5 },
          { key: 'Level', value: 2.5 },
        ]);
      },
      150000,
    );

    it('refuses a wrong password: nothing delivered, error reported, queue kept', async () => {
      const topic = `bad-${randomUUID().slice(0, 8)}`;
      const tags = setup(
        { topic, ...secure('scram-sha-512', 'scramuser') },
        { KP: 'wrong-password' },
      );
      await exporter!.start();
      tags.set('Level', 1);
      await waitFor(() => failures() >= 1, 30000);
      expect(sent()).toBe(0);
      expect(exporter!.diagnostics().state).toBe('error');
      expect((exporter!.diagnostics().details as { queued: number }).queued).toBe(1);
      expect(JSON.stringify(exporter!.diagnostics())).not.toContain('wrong-password');
    }, 60000);

    it('refuses a broker certificate it does not trust (no caFile)', async () => {
      const topic = `trust-${randomUUID().slice(0, 8)}`;
      const tags = setup(
        {
          topic,
          ssl: true,
          sasl: { mechanism: 'plain', username: 'openscada', passwordEnv: 'KP' },
        },
        { KP: 'plain-test-pw' },
      );
      await exporter!.start();
      tags.set('Level', 1);
      await waitFor(() => failures() >= 1, 30000);
      expect(sent()).toBe(0);
      expect(exporter!.diagnostics().state).toBe('error');
    }, 60000);

    it('rejectUnauthorized: false accepts the self-signed certificate (documented as unsafe)', async () => {
      const topic = `noverify-${randomUUID().slice(0, 8)}`;
      const tags = setup(
        {
          topic,
          ssl: true,
          rejectUnauthorized: false,
          sasl: { mechanism: 'plain', username: 'openscada', passwordEnv: 'KP' },
        },
        { KP: 'plain-test-pw' },
      );
      await exporter!.start();
      tags.set('Level', 7);
      await waitFor(() => sent() === 1, 60000);
      expect(readBack(topic, 1)).toEqual([{ key: 'Level', value: 7 }]);
    }, 150000);

    it('does not connect in plaintext to a TLS port', async () => {
      const tags = setup({ topic: 'nope' }, {});
      await exporter!.start();
      tags.set('Level', 1);
      await waitFor(() => failures() >= 1, 30000);
      expect(sent()).toBe(0);
    }, 60000);
  },
);
