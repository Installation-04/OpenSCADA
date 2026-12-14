import {
  AttributeIds,
  BrowseDirection,
  ClientMonitoredItemGroup,
  DataType,
  DataValue,
  MessageSecurityMode,
  NodeClass,
  OPCUAClient,
  ResultMask,
  SecurityPolicy,
  TimestampsToReturn,
  UserTokenType,
  Variant,
  VariantArrayType,
  resolveNodeId,
  type ClientSession,
  type ClientSubscription,
  type UserIdentityInfo,
} from 'node-opcua-client';
import { OPCUACertificateManager } from 'node-opcua-certificate-manager';
import type {
  BrowseNode,
  Driver,
  DriverContext,
  DriverDiagnostics,
  ItemRef,
  ItemResult,
  ItemUpdate,
  SubscribeOptions,
  Subscription,
  TagType,
  TagValue,
  WriteResult,
} from '@openscada/plugin-api';
import { numberToInt64, qualityOf, scalarToTag } from './convert.js';

export interface OpcUaOptions {
  endpoint: string;
  securityMode?: 'None' | 'Sign' | 'SignAndEncrypt';
  securityPolicy?: string;
  auth?: { type: 'anonymous' } | { type: 'username'; username: string; passwordEnv: string };
  /** Accept (and remember) the server certificate on first contact. Off by default. */
  trustServerCertificate?: boolean;
  /** Folder of the client PKI (own certificate, trusted/rejected server certificates). */
  pkiDir?: string;
  applicationName?: string;
  sessionTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Server-side queue per monitored item (default 10). */
  queueSize?: number;
}

const WRITE_TYPES: Partial<Record<TagType, DataType>> = {
  bool: DataType.Boolean,
  int16: DataType.Int16,
  uint16: DataType.UInt16,
  int32: DataType.Int32,
  uint32: DataType.UInt32,
  int64: DataType.Int64,
  float32: DataType.Float,
  float64: DataType.Double,
  string: DataType.String,
};

const err = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class OpcUaDriver implements Driver {
  readonly info: { id: string; protocol: string };
  private client: OPCUAClient | undefined;
  private session: ClientSession | undefined;
  private lost: string | undefined;
  private subs = new Set<ClientSubscription>();
  private monitored = 0;
  private reads = 0;
  private writes = 0;
  private writeTypes = new Map<string, DataType>();
  private lostListeners = new Set<(why: string) => void>();

  constructor(
    private readonly ctx: DriverContext,
    private readonly o: OpcUaOptions,
  ) {
    this.info = { id: ctx.connectionName, protocol: 'opcua' };
  }

  private identity(): UserIdentityInfo {
    const a = this.o.auth;
    if (!a || a.type === 'anonymous') return { type: UserTokenType.Anonymous };
    const password = process.env[a.passwordEnv];
    if (password === undefined)
      throw new Error(`Environment variable "${a.passwordEnv}" (OPC UA password) is not set`);
    return { type: UserTokenType.UserName, userName: a.username, password };
  }

  async connect(): Promise<void> {
    this.lost = undefined;
    const mode = MessageSecurityMode[this.o.securityMode ?? 'None'];
    const policy = (SecurityPolicy as Record<string, SecurityPolicy>)[
      this.o.securityPolicy ?? 'None'
    ];
    if (policy === undefined) throw new Error(`Unknown security policy "${this.o.securityPolicy}"`);
    const identity = this.identity(); // fail before opening sockets if the password is missing
    const client = OPCUAClient.create({
      applicationName: this.o.applicationName ?? 'OpenSCADA',
      securityMode: mode,
      securityPolicy: policy,
      endpointMustExist: false,
      keepSessionAlive: true,
      requestedSessionTimeout: this.o.sessionTimeoutMs ?? 60_000,
      // one attempt: retries and backoff belong to the connection runner
      connectionStrategy: { maxRetry: 0, initialDelay: 100, maxDelay: 1000 },
      transportTimeout: this.o.requestTimeoutMs ?? 10_000,
      ...(this.o.pkiDir || this.o.trustServerCertificate
        ? {
            clientCertificateManager: new OPCUACertificateManager({
              ...(this.o.pkiDir ? { rootFolder: this.o.pkiDir } : {}),
              automaticallyAcceptUnknownCertificate: this.o.trustServerCertificate === true,
            }),
          }
        : {}),
    });
    this.client = client;
    const lost = (why: string) => {
      if (this.lost) return;
      this.lost = why;
      this.ctx.logger.warn('OPC UA link lost', { reason: why });
      for (const l of this.lostListeners) l(why);
    };
    client.on('connection_lost', () => lost('connection lost'));
    client.on('close', () => lost('connection closed'));
    client.on('timed_out_request', () => this.ctx.logger.warn('OPC UA request timed out'));
    try {
      await client.connect(this.o.endpoint);
      this.session = await client.createSession(identity);
    } catch (e) {
      await client.disconnect().catch(() => undefined);
      this.client = undefined;
      throw e;
    }
    this.session.on('session_closed', () => lost('session closed'));
    this.session.on('keepalive_failure', () => lost('keep-alive failed'));
  }

  async disconnect(): Promise<void> {
    const { session, client } = this;
    this.session = undefined;
    this.client = undefined;
    for (const s of this.subs) await s.terminate().catch(() => undefined);
    this.subs.clear();
    this.monitored = 0;
    this.lostListeners.clear();
    await session?.close().catch(() => undefined);
    await client?.disconnect().catch(() => undefined);
  }

  private need(): ClientSession {
    if (this.lost) throw new Error(`OPC UA ${this.lost}`);
    if (!this.session) throw new Error('OPC UA session is not open');
    return this.session;
  }

  private static toItem(item: ItemRef, dv: DataValue): ItemResult {
    const status = qualityOf(dv.statusCode);
    const ts = dv.sourceTimestamp ?? dv.serverTimestamp ?? undefined;
    const base = {
      address: item.address,
      ...(ts ? { timestamp: ts.getTime() } : {}),
    };
    if (status.quality === 'bad')
      return {
        ...base,
        value: null,
        quality: 'bad',
        ...(status.subQuality ? { subQuality: status.subQuality } : {}),
      };
    const v = dv.value;
    if (!v || v.arrayType !== VariantArrayType.Scalar)
      return { ...base, value: null, quality: 'bad', subQuality: 'config_error' };
    const value = scalarToTag(DataType[v.dataType], v.value);
    if (value === undefined)
      return { ...base, value: null, quality: 'bad', subQuality: 'config_error' };
    return {
      ...base,
      value,
      quality: status.quality,
      ...(status.subQuality ? { subQuality: status.subQuality } : {}),
    };
  }

  async read(items: ItemRef[]): Promise<ItemResult[]> {
    const session = this.need();
    const nodes = items.map((i) => ({ nodeId: i.address, attributeId: AttributeIds.Value }));
    let values: DataValue[];
    try {
      values = await session.read(nodes, 0);
    } catch (e) {
      this.markLost(err(e));
      throw e;
    }
    this.reads++;
    return items.map((it, i) =>
      values[i]
        ? OpcUaDriver.toItem(it, values[i])
        : {
            address: it.address,
            value: null,
            quality: 'bad' as const,
            subQuality: 'unknown' as const,
          },
    );
  }

  private markLost(why: string): void {
    if (!this.lost) this.lost = why;
  }

  async subscribe(
    items: ItemRef[],
    callback: (updates: ItemUpdate[]) => void,
    options?: SubscribeOptions,
  ): Promise<Subscription> {
    const session = this.need();
    const sampling = options?.samplingMs ?? 1000;
    const sub = await session.createSubscription2({
      requestedPublishingInterval: Math.max(100, sampling),
      requestedLifetimeCount: 60,
      requestedMaxKeepAliveCount: 5,
      maxNotificationsPerPublish: 1000,
      publishingEnabled: true,
      priority: 10,
    });
    this.subs.add(sub);
    const onLost = (why: string) => options?.onError?.(new Error(`OPC UA ${why}`));
    this.lostListeners.add(onLost);
    sub.on('terminated', () => onLost('subscription terminated'));
    sub.on('status_changed', (st: { name?: string }) => {
      if (st?.name && /Bad/i.test(st.name)) onLost(`subscription status ${st.name}`);
    });
    const group = ClientMonitoredItemGroup.create(
      sub,
      items.map((i) => ({ nodeId: resolveNodeId(i.address), attributeId: AttributeIds.Value })),
      {
        samplingInterval: Math.max(50, sampling),
        discardOldest: true,
        queueSize: this.o.queueSize ?? 10,
      },
      TimestampsToReturn.Both,
    );
    group.on('changed', (_mi, dv, index) => {
      const item = items[index];
      if (item) callback([OpcUaDriver.toItem(item, dv)]);
    });
    await new Promise<void>((resolve, reject) => {
      group.once('initialized', () => resolve());
      group.once('terminated', () => resolve());
      setTimeout(
        () => reject(new Error('Timed out creating monitored items')),
        this.o.requestTimeoutMs ?? 10_000,
      ).unref();
    });
    // items the server refused (unknown node, wrong attribute…) report bad quality once
    group.monitoredItems.forEach((mi, index) => {
      const item = items[index];
      if (item && mi.statusCode && mi.statusCode.value >>> 30 !== 0) {
        const q = qualityOf(mi.statusCode);
        callback([
          {
            address: item.address,
            value: null,
            quality: 'bad',
            subQuality: q.subQuality ?? 'config_error',
          },
        ]);
      }
    });
    this.monitored += items.length;
    return {
      unsubscribe: async () => {
        this.lostListeners.delete(onLost);
        this.subs.delete(sub);
        this.monitored = Math.max(0, this.monitored - items.length);
        await sub.terminate().catch(() => undefined);
      },
    };
  }

  private async dataTypeFor(
    session: ClientSession,
    address: string,
    hint: TagType | undefined,
  ): Promise<DataType> {
    const cached = this.writeTypes.get(address);
    if (cached !== undefined) return cached;
    let dt: DataType | undefined;
    try {
      dt = await session.getBuiltInDataType(resolveNodeId(address));
    } catch {
      dt = undefined;
    }
    if (dt === undefined || dt === DataType.Null) {
      dt = hint ? WRITE_TYPES[hint] : undefined;
      if (dt === undefined) throw new Error(`Cannot determine the data type of ${address}`);
    }
    this.writeTypes.set(address, dt);
    return dt;
  }

  async write(item: ItemRef, value: TagValue): Promise<WriteResult> {
    try {
      const session = this.need();
      const dataType = await this.dataTypeFor(session, item.address, item.type);
      let payload: unknown = value;
      switch (dataType) {
        case DataType.Boolean:
          payload = Boolean(value);
          break;
        case DataType.String:
          payload = String(value);
          break;
        case DataType.Int64:
        case DataType.UInt64:
          if (typeof value !== 'number' || !Number.isSafeInteger(value))
            return { ok: false, error: 'A safe integer is required' };
          payload = numberToInt64(value);
          break;
        case DataType.Float:
        case DataType.Double:
        case DataType.SByte:
        case DataType.Byte:
        case DataType.Int16:
        case DataType.UInt16:
        case DataType.Int32:
        case DataType.UInt32:
          if (typeof value !== 'number') return { ok: false, error: 'A number is required' };
          break;
        default:
          return { ok: false, error: `Writing ${DataType[dataType]} values is not supported` };
      }
      const status = await session.write({
        nodeId: item.address,
        attributeId: AttributeIds.Value,
        value: new DataValue({ value: new Variant({ dataType, value: payload }) }),
      });
      this.writes++;
      return status.value >>> 30 === 0 ? { ok: true } : { ok: false, error: status.name };
    } catch (e) {
      return { ok: false, error: err(e) };
    }
  }

  async browse(path?: string): Promise<BrowseNode[]> {
    const session = this.need();
    const nodeId = path ?? 'ns=0;i=85'; // ObjectsFolder
    const res = await session.browse({
      nodeId,
      browseDirection: BrowseDirection.Forward,
      referenceTypeId: 'ns=0;i=33', // HierarchicalReferences
      includeSubtypes: true,
      resultMask: ResultMask.BrowseName | ResultMask.NodeClass | ResultMask.DisplayName,
    });
    return (res.references ?? []).map((r) => ({
      path: r.nodeId.toString(),
      name: r.displayName?.text || r.browseName.name || r.nodeId.toString(),
      hasChildren: r.nodeClass !== NodeClass.Variable,
    }));
  }

  diagnostics(): DriverDiagnostics {
    return {
      details: {
        endpoint: this.o.endpoint,
        security: `${this.o.securityMode ?? 'None'}/${this.o.securityPolicy ?? 'None'}`,
        session: this.lost ? 'lost' : this.session ? 'open' : 'closed',
        subscriptions: this.subs.size,
        monitoredItems: this.monitored,
        reads: this.reads,
        writes: this.writes,
        ...(this.lost ? { lastError: this.lost } : {}),
      },
    };
  }
}
