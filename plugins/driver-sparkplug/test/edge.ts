import mqtt, { type MqttClient } from 'mqtt';
import { refDecode, refEncode, type RefMetric } from './protobuf.js';

export interface Cmd {
  topic: string;
  metrics: Array<Record<string, unknown>>;
}

/** A Sparkplug B edge node, written with protobufjs (independent of the driver's own codec). */
export class EdgeSim {
  client!: MqttClient;
  seq = 0;
  bdSeq = 1;
  commands: Cmd[] = [];
  births = 0;
  /** Metrics published in the node birth / device birth (name → metric). */
  nodeMetrics: RefMetric[] = [];
  deviceMetrics: Record<string, RefMetric[]> = {};

  constructor(
    readonly url: string,
    readonly group: string,
    readonly edge: string,
  ) {}

  private t(type: string, device?: string): string {
    return `spBv1.0/${this.group}/${type}/${this.edge}${device ? '/' + device : ''}`;
  }

  private nextSeq(): number {
    const s = this.seq;
    this.seq = (this.seq + 1) % 256;
    return s;
  }

  private bd(): RefMetric {
    return { name: 'bdSeq', datatype: 4, longValue: this.bdSeq };
  }

  async connect(rebirthOnCommand = true): Promise<void> {
    this.client = await mqtt.connectAsync(this.url, {
      reconnectPeriod: 0,
      will: {
        topic: this.t('NDEATH'),
        payload: Buffer.from(refEncode({ metrics: [this.bd()] })),
        qos: 0,
        retain: false,
      },
    });
    this.client.on('message', (topic, payload) => {
      const p = refDecode(payload);
      this.commands.push({ topic, metrics: p.metrics });
      const rebirth = p.metrics.some((m) => m.name === 'Node Control/Rebirth' && m.booleanValue);
      if (rebirth && rebirthOnCommand) void this.birth();
    });
    await this.client.subscribeAsync([this.t('NCMD'), `spBv1.0/${this.group}/DCMD/${this.edge}/+`]);
  }

  async birth(): Promise<void> {
    this.births++;
    this.seq = 0;
    await this.pub('NBIRTH', undefined, [this.bd(), ...this.nodeMetrics]);
    for (const [d, ms] of Object.entries(this.deviceMetrics)) await this.pub('DBIRTH', d, ms);
  }

  async pub(
    type: string,
    device: string | undefined,
    metrics: RefMetric[],
    seq: number | undefined = type === 'NDEATH' ? undefined : this.nextSeq(),
  ): Promise<void> {
    await this.client.publishAsync(
      this.t(type, device),
      Buffer.from(
        refEncode({ timestamp: Date.now(), ...(seq !== undefined ? { seq } : {}), metrics }),
      ),
    );
  }

  async end(): Promise<void> {
    await this.client.endAsync(true);
  }
}
