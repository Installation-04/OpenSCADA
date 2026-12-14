import type {
  Driver,
  DriverContext,
  DriverDiagnostics,
  ItemRef,
  ItemResult,
  SubQuality,
  TagValue,
  WriteResult,
} from '@openscada/plugin-api';
import { BacnetClient } from './client.js';
import {
  ABORT_BUFFER_OVERFLOW,
  ABORT_SEGMENTATION_NOT_SUPPORTED,
  BacnetError,
  PROPERTIES,
  SVC_READ_PROPERTY,
  SVC_READ_PROPERTY_MULTIPLE,
  SVC_WRITE_PROPERTY,
  WILDCARD_DEVICE,
  errorText,
  isAddressError,
  parseAddress,
  parseReadMultipleAck,
  parseReadPropertyAck,
  readMultipleBody,
  readPropertyBody,
  writePropertyBody,
  type AppValue,
  type BacnetAddress,
  type ObjectResult,
  type PropertyResult,
} from './bacnet.js';

export interface BacnetOptions {
  host: string;
  port?: number;
  /** Local UDP port (0: any). Some devices only answer to port 47808. */
  localPort?: number;
  /** Expected device instance; checked on connect. Without it any device answering at `host` is accepted. */
  deviceInstance?: number;
  timeoutMs?: number;
  retries?: number;
  /** Most objects in one ReadPropertyMultiple request. */
  maxObjects?: number;
  /** `auto` falls back to ReadProperty when the device rejects ReadPropertyMultiple. */
  readMultiple?: 'auto' | 'always' | 'never';
  /** Priority sent with writes (1..16). Without it the device default applies (16 for commandable objects). */
  writePriority?: number;
}

interface Target {
  item: ItemRef;
  addr: BacnetAddress;
}

const bad = (item: ItemRef, sub: SubQuality): ItemResult => ({
  address: item.address,
  value: null,
  quality: 'bad',
  subQuality: sub,
});

const PV = PROPERTIES['present-value'] as number;
const SF = PROPERTIES['status-flags'] as number;
/** Object types that have a status-flags property. */
const HAS_FLAGS = new Set([0, 1, 2, 3, 4, 5, 13, 14, 19, 23, 24, 45, 46, 48]);

function convert(vals: AppValue[], type: ItemRef['type']): TagValue {
  const v = vals[0];
  if (!v) return null;
  let out: TagValue;
  switch (v.tag) {
    case 'null':
      return null;
    case 'boolean':
      out = v.value;
      break;
    case 'unsigned':
    case 'signed':
    case 'real':
    case 'double':
    case 'enumerated':
      out = v.value;
      break;
    case 'string':
      out = v.value;
      break;
    case 'bits':
      out = v.value.reduce((n, b, i) => (b ? n | (1 << i) : n), 0);
      break;
    case 'object':
      out = `${v.type},${v.instance}`;
      break;
    default:
      out = `${v.value}`;
  }
  if (type === 'bool')
    return typeof out === 'string'
      ? out !== ''
      : out === true || (typeof out === 'number' && out !== 0);
  if (type === 'string') return String(out);
  if (typeof out === 'boolean' && type) return out ? 1 : 0;
  return out;
}

function writeValue(addr: BacnetAddress, value: TagValue, type: ItemRef['type']): AppValue {
  if (value === null) throw new Error('no value');
  if (addr.propertyId !== PV) {
    if (typeof value === 'string') return { tag: 'string', value };
    throw new Error(
      `only present-value (and text properties) can be written, not ${addr.property}`,
    );
  }
  const num = (): number => {
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw new Error(`not a number: ${String(value)}`);
    return value;
  };
  switch (addr.typeId) {
    case 0:
    case 1:
    case 2:
      return { tag: 'real', value: num() };
    case 46:
      return { tag: 'double', value: num() };
    case 3:
    case 4:
    case 5: {
      const n = num();
      if (n !== 0 && n !== 1) throw new Error('a binary object takes 0/1 or a boolean');
      return { tag: 'enumerated', value: n };
    }
    case 13:
    case 14:
    case 19:
    case 48: {
      const n = num();
      if (!Number.isInteger(n) || n < 1)
        throw new Error(`${n} is not a valid state / positive integer`);
      return { tag: 'unsigned', value: n };
    }
    case 45: {
      const n = num();
      if (!Number.isInteger(n)) throw new Error('integer expected');
      return { tag: 'signed', value: n };
    }
    case 40:
      return { tag: 'string', value: String(value) };
    default:
      if (typeof value === 'string') return { tag: 'string', value };
      void type;
      return { tag: 'real', value: num() };
  }
}

export class BacnetDriver implements Driver {
  readonly info: { id: string; protocol: string };
  private client: BacnetClient | undefined;
  private rpm: boolean;
  private requests = 0;
  private itemErrors = 0;
  private lastError: string | undefined;
  private deviceInstance: number | undefined;

  constructor(
    ctx: DriverContext,
    private readonly o: BacnetOptions,
  ) {
    this.info = { id: ctx.connectionName, protocol: 'bacnet-ip' };
    this.rpm = (o.readMultiple ?? 'auto') !== 'never';
  }

  async connect(): Promise<void> {
    const c = new BacnetClient({
      host: this.o.host,
      port: this.o.port ?? 47808,
      localPort: this.o.localPort ?? 0,
      timeoutMs: this.o.timeoutMs ?? 3000,
      retries: this.o.retries ?? 1,
    });
    await c.connect();
    try {
      // The device object answers to the wildcard instance: this proves the link and identifies the device.
      const ack = await c.request(
        SVC_READ_PROPERTY,
        readPropertyBody(8, this.o.deviceInstance ?? WILDCARD_DEVICE, 75),
      );
      const v = parseReadPropertyAck(ack.body).values[0];
      if (v?.tag === 'object') {
        this.deviceInstance = v.instance;
        if (this.o.deviceInstance !== undefined && v.instance !== this.o.deviceInstance)
          throw new Error(`device ${v.instance} answered, ${this.o.deviceInstance} expected`);
      }
    } catch (e) {
      // Some devices do not accept the wildcard instance: an Error PDU still proves that a device answers.
      if (!(
        e instanceof BacnetError &&
        this.o.deviceInstance === undefined &&
        e.errorClass !== undefined
      )) {
        c.close();
        throw e;
      }
    }
    this.client = c;
  }

  async disconnect(): Promise<void> {
    this.client?.close();
    this.client = undefined;
  }

  private need(): BacnetClient {
    if (!this.client?.connected) throw new Error('BACnet link is closed');
    return this.client;
  }

  async read(items: ItemRef[]): Promise<ItemResult[]> {
    const client = this.need();
    const out = new Map<string, ItemResult>();
    const targets: Target[] = [];
    for (const item of items) {
      try {
        targets.push({ item, addr: parseAddress(item.address) });
      } catch (e) {
        this.itemErrors++;
        this.lastError = `${item.address}: ${(e as Error).message}`;
        out.set(item.address, bad(item, 'config_error'));
      }
    }
    // properties wanted per object
    const objects = new Map<string, { type: number; instance: number; props: Set<number> }>();
    for (const t of targets) {
      const k = `${t.addr.typeId}:${t.addr.instance}`;
      let o = objects.get(k);
      if (!o)
        objects.set(k, (o = { type: t.addr.typeId, instance: t.addr.instance, props: new Set() }));
      o.props.add(t.addr.propertyId);
      if (t.addr.propertyId === PV && HAS_FLAGS.has(t.addr.typeId)) o.props.add(SF);
    }
    const results = new Map<string, Map<number, PropertyResult>>();
    const failed = new Map<string, BacnetError | Error>();
    const list = [...objects.entries()];
    const per = Math.max(1, this.o.maxObjects ?? 20);
    for (let i = 0; i < list.length; i += per)
      await this.fetch(client, list.slice(i, i + per), results, failed);

    for (const t of targets) {
      const k = `${t.addr.typeId}:${t.addr.instance}`;
      const fail = failed.get(k);
      if (fail) {
        this.itemErrors++;
        this.lastError = `${t.item.address}: ${fail.message}`;
        const sub: SubQuality =
          fail instanceof BacnetError &&
          fail.errorCode !== undefined &&
          isAddressError(fail.errorClass ?? 0, fail.errorCode)
            ? 'config_error'
            : 'unknown';
        out.set(t.item.address, bad(t.item, sub));
        continue;
      }
      const res = results.get(k)?.get(t.addr.propertyId);
      if (!res) {
        out.set(t.item.address, bad(t.item, 'unknown'));
        continue;
      }
      if (res.error) {
        this.itemErrors++;
        this.lastError = `${t.item.address}: ${errorText(res.error.class, res.error.code)}`;
        out.set(
          t.item.address,
          bad(t.item, isAddressError(res.error.class, res.error.code) ? 'config_error' : 'unknown'),
        );
        continue;
      }
      const value = convert(res.values ?? [], t.item.type);
      let quality: ItemResult['quality'] = 'good';
      let sub: SubQuality | undefined;
      if (t.addr.propertyId === PV) {
        const flags = results.get(k)?.get(SF)?.values?.[0];
        if (flags?.tag === 'bits') {
          if (flags.value[1]) {
            out.set(t.item.address, bad(t.item, 'sensor_fail'));
            continue;
          }
          if (flags.value[2] || flags.value[3]) {
            quality = 'uncertain';
            sub = 'unknown';
          }
        }
        if (value === null) {
          quality = 'uncertain';
          sub = 'no_data';
        }
      }
      out.set(t.item.address, {
        address: t.item.address,
        value,
        quality,
        ...(sub ? { subQuality: sub } : {}),
      });
    }
    return items.map((i) => out.get(i.address) ?? bad(i, 'unknown'));
  }

  /** Reads a group of objects with ReadPropertyMultiple, halving it on overflow; falls back to ReadProperty. */
  private async fetch(
    client: BacnetClient,
    group: Array<[string, { type: number; instance: number; props: Set<number> }]>,
    results: Map<string, Map<number, PropertyResult>>,
    failed: Map<string, BacnetError | Error>,
  ): Promise<void> {
    if (!this.rpm) return this.fetchEach(client, group, results, failed);
    try {
      this.requests++;
      const ack = await client.request(
        SVC_READ_PROPERTY_MULTIPLE,
        readMultipleBody(
          group.map(([, o]) => ({ type: o.type, instance: o.instance, properties: [...o.props] })),
        ),
      );
      const parsed: ObjectResult[] = parseReadMultipleAck(ack.body);
      for (const r of parsed) {
        const k = `${r.type}:${r.instance}`;
        results.set(k, new Map(r.results.map((p) => [p.property, p])));
      }
    } catch (e) {
      if (!(e instanceof BacnetError)) throw e; // link problem: the whole read fails
      const tooBig =
        e.abortReason === ABORT_BUFFER_OVERFLOW ||
        e.abortReason === ABORT_SEGMENTATION_NOT_SUPPORTED ||
        e.message.includes('segmented');
      if (tooBig && group.length > 1) {
        const half = Math.ceil(group.length / 2);
        await this.fetch(client, group.slice(0, half), results, failed);
        await this.fetch(client, group.slice(half), results, failed);
        return;
      }
      // Reject (reason 9: unrecognized service) or service error: the device may lack ReadPropertyMultiple
      if (
        e.errorClass === -2 ||
        (e.errorClass === 5 && (this.o.readMultiple ?? 'auto') === 'auto')
      ) {
        if ((this.o.readMultiple ?? 'auto') === 'auto') {
          this.rpm = false;
          return this.fetchEach(client, group, results, failed);
        }
      }
      if (group.length > 1) {
        for (const g of group) await this.fetch(client, [g], results, failed);
        return;
      }
      const [k] = group[0] as [string, unknown];
      failed.set(k, e);
    }
  }

  private async fetchEach(
    client: BacnetClient,
    group: Array<[string, { type: number; instance: number; props: Set<number> }]>,
    results: Map<string, Map<number, PropertyResult>>,
    failed: Map<string, BacnetError | Error>,
  ): Promise<void> {
    for (const [k, o] of group) {
      const m = new Map<number, PropertyResult>();
      results.set(k, m);
      for (const p of o.props) {
        this.requests++;
        try {
          const ack = await client.request(
            SVC_READ_PROPERTY,
            readPropertyBody(o.type, o.instance, p),
          );
          m.set(p, { property: p, values: parseReadPropertyAck(ack.body).values });
        } catch (e) {
          if (!(e instanceof BacnetError)) throw e;
          if (e.errorClass === undefined || e.errorCode === undefined) failed.set(k, e);
          else m.set(p, { property: p, error: { class: e.errorClass, code: e.errorCode } });
        }
      }
    }
  }

  async write(item: ItemRef, value: TagValue): Promise<WriteResult> {
    try {
      const client = this.need();
      const addr = parseAddress(item.address);
      const v = writeValue(addr, value, item.type);
      const priority = addr.priority ?? this.o.writePriority;
      this.requests++;
      await client.request(
        SVC_WRITE_PROPERTY,
        writePropertyBody(addr.typeId, addr.instance, addr.propertyId, v, priority),
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  diagnostics(): DriverDiagnostics {
    return {
      details: {
        host: `${this.o.host}:${this.o.port ?? 47808}`,
        connected: !!this.client?.connected,
        ...(this.deviceInstance !== undefined ? { deviceInstance: this.deviceInstance } : {}),
        readMultiple: this.rpm,
        requests: this.requests,
        itemErrors: this.itemErrors,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }
}
