import { readFileSync } from 'node:fs';
import mqtt, { type IClientOptions, type MqttClient } from 'mqtt';
import type {
  BrowseNode,
  Driver,
  DriverContext,
  DriverDiagnostics,
  ItemRef,
  ItemResult,
  ItemUpdate,
  Quality,
  SubQuality,
  SubscribeOptions,
  Subscription,
  TagType,
  TagValue,
  WriteResult,
} from '@openscada/plugin-api';
import { DataType, decodePayload, encodePayload, toTagValue, type Metric } from './codec.js';

export const NAMESPACE = 'spBv1.0';
const REBIRTH = 'Node Control/Rebirth';
const REBIRTH_MIN_INTERVAL_MS = 5000;

export interface SparkplugOptions {
  url: string;
  groupId: string;
  /** Host application id used for the STATE topic (default `openscada`). */
  hostId?: string;
  /** Publish the host's STATE (ONLINE/OFFLINE with a will). Default true. */
  primaryHost?: boolean;
  clientId?: string;
  username?: string;
  passwordEnv?: string;
  qos?: 0 | 1;
  keepaliveS?: number;
  connectTimeoutMs?: number;
  rejectUnauthorized?: boolean;
  caFile?: string;
  certFile?: string;
  keyFile?: string;
}

export interface SparkplugAddress {
  edge: string;
  device?: string;
  metric: string;
}

/** `edge::metric` or `edge/device::metric`. */
export function parseAddress(address: string): SparkplugAddress {
  const i = address.indexOf('::');
  if (i <= 0 || i + 2 >= address.length)
    throw new Error(`Sparkplug address "${address}": expected edge[/device]::metric`);
  const head = address.slice(0, i);
  const metric = address.slice(i + 2);
  const parts = head.split('/');
  if (parts.length > 2 || parts.some((p) => !p))
    throw new Error(`Sparkplug address "${address}": expected edge[/device]::metric`);
  return parts.length === 2
    ? { edge: parts[0] as string, device: parts[1] as string, metric }
    : { edge: parts[0] as string, metric };
}

export function tagTypeOf(datatype: number | undefined): TagType | undefined {
  switch (datatype) {
    case DataType.Int8:
    case DataType.Int16:
      return 'int16';
    case DataType.UInt8:
    case DataType.UInt16:
      return 'uint16';
    case DataType.Int32:
      return 'int32';
    case DataType.UInt32:
      return 'uint32';
    case DataType.Int64:
    case DataType.UInt64:
    case DataType.DateTime:
      return 'int64';
    case DataType.Float:
      return 'float32';
    case DataType.Double:
      return 'float64';
    case DataType.Boolean:
      return 'bool';
    case DataType.String:
    case DataType.Text:
    case DataType.UUID:
      return 'string';
    default:
      return undefined;
  }
}

interface MetricState {
  name: string;
  datatype: number;
  value: TagValue;
  quality: Quality;
  subQuality?: SubQuality;
  timestamp: number;
}

/** Edge node or device: metrics by name, aliases to names. */
interface Scope {
  metrics: Map<string, MetricState>;
  aliases: Map<bigint, string>;
  online: boolean;
}

interface NodeState extends Scope {
  seq: number | undefined;
  bdSeq: bigint | undefined;
  devices: Map<string, Scope>;
}

const newScope = (): Scope => ({ metrics: new Map(), aliases: new Map(), online: false });
const wkey = (edge: string, device: string | undefined, metric: string) =>
  `${edge}\u0000${device ?? ''}\u0000${metric}`;

export class SparkplugDriver implements Driver {
  readonly info: { id: string; protocol: string };
  private client: MqttClient | undefined;
  private nodes = new Map<string, NodeState>();
  private watchers = new Map<string, ItemRef[]>();
  private onUpdate: ((u: ItemUpdate[]) => void) | undefined;
  private onError: ((e: Error) => void) | undefined;
  private lastRebirth = new Map<string, number>();
  private closing = false;
  private counters = { births: 0, data: 0, deaths: 0, seqGaps: 0, rebirths: 0, badMessages: 0 };
  private lastError: string | undefined;

  constructor(
    private readonly ctx: DriverContext,
    private readonly o: SparkplugOptions,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {
    this.info = { id: ctx.connectionName, protocol: 'sparkplug-b' };
  }

  private get hostId(): string {
    return this.o.hostId ?? 'openscada';
  }
  private get primary(): boolean {
    return this.o.primaryHost ?? true;
  }
  private get stateTopic(): string {
    return `${NAMESPACE}/STATE/${this.hostId}`;
  }
  private state(online: boolean): string {
    return JSON.stringify({ online, timestamp: this.ctx.now() });
  }

  private clientOptions(): IClientOptions {
    const o = this.o;
    let password: string | undefined;
    if (o.passwordEnv) {
      password = this.env[o.passwordEnv];
      if (password === undefined)
        throw new Error(`environment variable ${o.passwordEnv} (passwordEnv) is not set`);
    }
    return {
      protocolVersion: 4,
      keepalive: o.keepaliveS ?? 30,
      connectTimeout: o.connectTimeoutMs ?? 5000,
      reconnectPeriod: 0,
      clean: true,
      rejectUnauthorized: o.rejectUnauthorized ?? true,
      ...(o.clientId ? { clientId: o.clientId } : {}),
      ...(o.username ? { username: o.username } : {}),
      ...(password !== undefined ? { password } : {}),
      ...(o.caFile ? { ca: readFileSync(o.caFile) } : {}),
      ...(o.certFile ? { cert: readFileSync(o.certFile) } : {}),
      ...(o.keyFile ? { key: readFileSync(o.keyFile) } : {}),
      ...(this.primary
        ? {
            will: {
              topic: this.stateTopic,
              payload: Buffer.from(this.state(false)),
              qos: 1 as const,
              retain: true,
            },
          }
        : {}),
    };
  }

  async connect(): Promise<void> {
    this.closing = false;
    this.nodes.clear();
    const client = await mqtt.connectAsync(this.o.url, this.clientOptions());
    this.client = client;
    client.on('message', (topic, payload) => this.handle(topic, payload));
    client.on('close', () => {
      if (!this.closing) this.fail(new Error('MQTT connection lost'));
    });
    client.on('error', (e) => {
      this.lastError = e.message;
      this.ctx.logger.warn('sparkplug mqtt error', {
        connection: this.ctx.connectionName,
        error: e.message,
      });
    });
    await client.subscribeAsync(`${NAMESPACE}/${this.o.groupId}/#`, { qos: this.o.qos ?? 1 });
    if (this.primary)
      await client.publishAsync(this.stateTopic, this.state(true), { qos: 1, retain: true });
  }

  async disconnect(): Promise<void> {
    this.closing = true;
    const c = this.client;
    this.client = undefined;
    this.onUpdate = undefined;
    this.onError = undefined;
    this.watchers.clear();
    if (c) {
      if (this.primary && c.connected)
        await c
          .publishAsync(this.stateTopic, this.state(false), { qos: 1, retain: true })
          .catch(() => undefined);
      await c.endAsync(true).catch(() => undefined);
    }
  }

  private fail(err: Error): void {
    this.lastError = err.message;
    const cb = this.onError;
    this.onError = undefined;
    cb?.(err);
  }

  // ---- incoming messages ------------------------------------------------------------------

  private handle(topic: string, buf: Buffer): void {
    const t = topic.split('/');
    if (t[0] !== NAMESPACE || t[1] !== this.o.groupId || t.length < 4 || t.length > 5) return;
    const type = t[2] as string;
    const edge = t[3] as string;
    const device = t[4];
    const isDevice = type.startsWith('D');
    if (isDevice !== (device !== undefined)) return;
    if (!['NBIRTH', 'NDEATH', 'NDATA', 'DBIRTH', 'DDEATH', 'DDATA'].includes(type)) return;
    let p;
    try {
      p = decodePayload(buf);
    } catch (e) {
      this.counters.badMessages++;
      this.lastError = `${topic}: ${(e as Error).message}`;
      this.ctx.logger.warn('sparkplug: undecodable payload', {
        topic,
        error: (e as Error).message,
      });
      return;
    }
    const updates: ItemUpdate[] = [];
    const ts = this.ctx.now();
    try {
      if (type === 'NBIRTH') this.nodeBirth(edge, p.metrics, p.seq, ts, updates);
      else if (type === 'NDEATH') this.nodeDeath(edge, p.metrics, ts, updates);
      else {
        const node = this.nodes.get(edge);
        if (!node || !node.online) {
          this.requestRebirth(edge);
          return;
        }
        if (type === 'DDEATH' || type === 'DBIRTH' || type === 'NDATA' || type === 'DDATA') {
          if (!this.checkSeq(edge, node, p.seq)) return;
        }
        if (type === 'DBIRTH')
          this.deviceBirth(edge, device as string, node, p.metrics, ts, updates);
        else if (type === 'DDEATH') this.deviceDeath(edge, device as string, node, ts, updates);
        else this.data(edge, device, node, p.metrics, ts, updates);
      }
    } catch (e) {
      this.counters.badMessages++;
      this.lastError = `${topic}: ${(e as Error).message}`;
      this.ctx.logger.warn('sparkplug: message not processed', {
        topic,
        error: (e as Error).message,
      });
    }
    if (updates.length) this.onUpdate?.(updates);
  }

  private checkSeq(edge: string, node: NodeState, seq: bigint | undefined): boolean {
    if (seq === undefined || node.seq === undefined) return true;
    const expected = (node.seq + 1) % 256;
    if (Number(seq) !== expected) {
      this.counters.seqGaps++;
      this.ctx.logger.warn('sparkplug: sequence gap, asking for a rebirth', {
        edge,
        expected,
        received: Number(seq),
      });
      this.requestRebirth(edge);
      return false;
    }
    node.seq = expected;
    return true;
  }

  private metricState(m: Metric, ts: number): MetricState | undefined {
    if (m.name === undefined || m.datatype === undefined || m.unsupportedValue) return undefined;
    const value = toTagValue(m);
    const null_ = value === null;
    return {
      name: m.name,
      datatype: m.datatype,
      value,
      quality: null_ ? 'uncertain' : 'good',
      ...(null_ ? { subQuality: 'no_data' as const } : {}),
      timestamp: m.timestamp !== undefined ? Number(m.timestamp) : ts,
    };
  }

  private publish(
    edge: string,
    device: string | undefined,
    ms: MetricState,
    updates: ItemUpdate[],
  ): void {
    for (const item of this.watchers.get(wkey(edge, device, ms.name)) ?? [])
      updates.push({
        address: item.address,
        value: ms.value,
        quality: ms.quality,
        ...(ms.subQuality ? { subQuality: ms.subQuality } : {}),
        timestamp: ms.timestamp,
      });
  }

  private register(
    edge: string,
    device: string | undefined,
    scope: Scope,
    metrics: Metric[],
    ts: number,
    updates: ItemUpdate[],
  ): void {
    scope.metrics.clear();
    scope.aliases.clear();
    scope.online = true;
    for (const m of metrics) {
      if (m.name === 'bdSeq') continue;
      const ms = this.metricState(m, ts);
      if (!ms) continue;
      scope.metrics.set(ms.name, ms);
      if (m.alias !== undefined) scope.aliases.set(m.alias, ms.name);
      this.publish(edge, device, ms, updates);
    }
  }

  private nodeBirth(
    edge: string,
    metrics: Metric[],
    seq: bigint | undefined,
    ts: number,
    updates: ItemUpdate[],
  ): void {
    this.counters.births++;
    const old = this.nodes.get(edge);
    // Devices are not known again until their own births arrive: their values are not trusted.
    if (old) for (const [d, sc] of old.devices) this.markOffline(edge, d, sc, ts, updates);
    const node: NodeState = {
      ...newScope(),
      seq: seq === undefined ? 0 : Number(seq),
      bdSeq: undefined,
      devices: new Map(),
    };
    const bd = metrics.find((m) => m.name === 'bdSeq');
    if (bd && typeof bd.value === 'bigint') node.bdSeq = bd.value;
    else if (bd && typeof bd.value === 'number') node.bdSeq = BigInt(bd.value);
    this.nodes.set(edge, node);
    this.register(edge, undefined, node, metrics, ts, updates);
  }

  private nodeDeath(edge: string, metrics: Metric[], ts: number, updates: ItemUpdate[]): void {
    this.counters.deaths++;
    const node = this.nodes.get(edge);
    if (!node) return;
    const bd = metrics.find((m) => m.name === 'bdSeq');
    const v = bd && (typeof bd.value === 'bigint' ? bd.value : BigInt(Number(bd.value ?? -1)));
    // A death certificate of an older session (bdSeq differs) must not take the node offline.
    if (node.bdSeq !== undefined && v !== undefined && v !== node.bdSeq) return;
    this.markOffline(edge, undefined, node, ts, updates);
    for (const [d, sc] of node.devices) this.markOffline(edge, d, sc, ts, updates);
  }

  private deviceBirth(
    edge: string,
    device: string,
    node: NodeState,
    metrics: Metric[],
    ts: number,
    updates: ItemUpdate[],
  ): void {
    this.counters.births++;
    const sc = node.devices.get(device) ?? newScope();
    node.devices.set(device, sc);
    this.register(edge, device, sc, metrics, ts, updates);
  }

  private deviceDeath(
    edge: string,
    device: string,
    node: NodeState,
    ts: number,
    updates: ItemUpdate[],
  ): void {
    this.counters.deaths++;
    const sc = node.devices.get(device);
    if (sc) this.markOffline(edge, device, sc, ts, updates);
  }

  private markOffline(
    edge: string,
    device: string | undefined,
    scope: Scope,
    ts: number,
    updates: ItemUpdate[],
  ): void {
    scope.online = false;
    for (const ms of scope.metrics.values()) {
      ms.quality = 'bad';
      ms.subQuality = 'not_connected';
      ms.timestamp = ts;
      this.publish(edge, device, ms, updates);
    }
  }

  private data(
    edge: string,
    device: string | undefined,
    node: NodeState,
    metrics: Metric[],
    ts: number,
    updates: ItemUpdate[],
  ): void {
    this.counters.data++;
    const scope = device === undefined ? node : node.devices.get(device);
    if (!scope || !scope.online) {
      this.requestRebirth(edge);
      return;
    }
    for (const m of metrics) {
      if (m.isHistorical) continue;
      const name = m.name ?? (m.alias !== undefined ? scope.aliases.get(m.alias) : undefined);
      if (name === undefined) {
        this.requestRebirth(edge);
        continue;
      }
      if (name === 'bdSeq') continue;
      const ms = scope.metrics.get(name);
      if (!ms) {
        this.requestRebirth(edge);
        continue;
      }
      const next = this.metricState({ ...m, name, datatype: m.datatype ?? ms.datatype }, ts);
      if (!next) continue;
      next.datatype = ms.datatype;
      scope.metrics.set(name, next);
      this.publish(edge, device, next, updates);
    }
  }

  private requestRebirth(edge: string): void {
    const now = this.ctx.now();
    if (now - (this.lastRebirth.get(edge) ?? 0) < REBIRTH_MIN_INTERVAL_MS) return;
    this.lastRebirth.set(edge, now);
    this.counters.rebirths++;
    this.sendCommand(`${NAMESPACE}/${this.o.groupId}/NCMD/${edge}`, [
      { name: REBIRTH, datatype: DataType.Boolean, value: true },
    ]).catch(() => undefined);
  }

  private async sendCommand(topic: string, metrics: Metric[]): Promise<void> {
    const c = this.client;
    if (!c || !c.connected) throw new Error('MQTT client is not connected');
    const payload = encodePayload({ timestamp: BigInt(this.ctx.now()), metrics });
    await c.publishAsync(topic, Buffer.from(payload), { qos: 0, retain: false });
  }

  // ---- Driver -----------------------------------------------------------------------------

  private lookup(a: SparkplugAddress): MetricState | undefined {
    const node = this.nodes.get(a.edge);
    const scope = a.device === undefined ? node : node?.devices.get(a.device);
    return scope?.metrics.get(a.metric);
  }

  async read(items: ItemRef[]): Promise<ItemResult[]> {
    return items.map((i) => {
      const ms = this.lookup(parseAddress(i.address));
      return ms
        ? {
            address: i.address,
            value: ms.value,
            quality: ms.quality,
            ...(ms.subQuality ? { subQuality: ms.subQuality } : {}),
            timestamp: ms.timestamp,
          }
        : { address: i.address, value: null, quality: 'bad', subQuality: 'no_data' };
    });
  }

  async subscribe(
    items: ItemRef[],
    callback: (updates: ItemUpdate[]) => void,
    options?: SubscribeOptions,
  ): Promise<Subscription> {
    this.onUpdate = callback;
    this.onError = options?.onError;
    const edges = new Set<string>();
    for (const item of items) {
      const a = parseAddress(item.address);
      edges.add(a.edge);
      const k = wkey(a.edge, a.device, a.metric);
      this.watchers.set(k, [...(this.watchers.get(k) ?? []), item]);
    }
    // Nodes that were born before we connected: ask them to publish their birth again.
    for (const e of edges) if (!this.nodes.has(e)) this.requestRebirth(e);
    // Values already known (a previous subscription on this connection) are reported at once.
    const initial = (await this.read(items)).filter(
      (r) => r.quality !== 'bad' || r.subQuality !== 'no_data',
    );
    if (initial.length) queueMicrotask(() => this.onUpdate?.(initial));
    return {
      unsubscribe: async () => {
        this.onUpdate = undefined;
        this.watchers.clear();
      },
    };
  }

  async write(item: ItemRef, value: TagValue): Promise<WriteResult> {
    try {
      const a = parseAddress(item.address);
      const ms = this.lookup(a);
      if (!ms)
        return { ok: false, error: `Metric ${item.address} has not been born (no birth received)` };
      const node = this.nodes.get(a.edge) as NodeState;
      const scope = a.device === undefined ? node : node.devices.get(a.device);
      if (!scope?.online) return { ok: false, error: 'Edge node or device is offline' };
      const topic =
        a.device === undefined
          ? `${NAMESPACE}/${this.o.groupId}/NCMD/${a.edge}`
          : `${NAMESPACE}/${this.o.groupId}/DCMD/${a.edge}/${a.device}`;
      await this.sendCommand(topic, [
        {
          name: a.metric,
          datatype: ms.datatype,
          value:
            typeof value === 'boolean' && ms.datatype !== DataType.Boolean ? Number(value) : value,
        },
      ]);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  async browse(path?: string): Promise<BrowseNode[]> {
    const leaf = (scope: Scope, prefix: string): BrowseNode[] =>
      [...scope.metrics.values()]
        .sort((x, y) => x.name.localeCompare(y.name))
        .map((m) => {
          const type = tagTypeOf(m.datatype);
          return {
            path: `${prefix}::${m.name}`,
            name: m.name,
            ...(type ? { type } : {}),
            hasChildren: false,
          };
        });
    if (!path) {
      return [...this.nodes.keys()].sort().map((e) => ({ path: e, name: e, hasChildren: true }));
    }
    const [edge, device] = path.split('/');
    const node = this.nodes.get(edge as string);
    if (!node) return [];
    if (device !== undefined) {
      const sc = node.devices.get(device);
      return sc ? leaf(sc, `${edge}/${device}`) : [];
    }
    return [
      ...[...node.devices.keys()]
        .sort()
        .map((d) => ({ path: `${edge}/${d}`, name: d, hasChildren: true })),
      ...leaf(node, edge as string),
    ];
  }

  diagnostics(): DriverDiagnostics {
    return {
      details: {
        broker: this.o.url,
        group: this.o.groupId,
        hostId: this.hostId,
        primaryHost: this.primary,
        connected: !!this.client?.connected,
        edgeNodes: this.nodes.size,
        births: this.counters.births,
        data: this.counters.data,
        deaths: this.counters.deaths,
        seqGaps: this.counters.seqGaps,
        rebirthRequests: this.counters.rebirths,
        badMessages: this.counters.badMessages,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }
}
