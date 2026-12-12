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
import { EnipClient } from './client.js';
import {
  CipError,
  decodeTagData,
  encodeTagData,
  multiService,
  parseMultiReply,
  readTagRequest,
  statusText,
  symbolPath,
  typeField,
  writeTagRequest,
  type CipReply,
} from './cip.js';

export interface EnipOptions {
  host: string;
  port?: number;
  /** Controller slot in the chassis (ControlLogix 0..n; CompactLogix 0). Ignored with `route: false`. */
  slot?: number;
  /** Route through the backplane (Unconnected Send). Turn off for devices that are the target themselves. */
  route?: boolean;
  timeoutMs?: number;
  /** Largest number of reads packed in one Multiple Service Packet. */
  maxBatch?: number;
}

interface Target {
  item: ItemRef;
  tag: string;
  bit?: number;
}

/** `Program:Main.Count.5` → tag `Program:Main.Count`, bit 5. */
export function parseAddress(address: string): { tag: string; bit?: number } {
  const a = address.trim();
  const m = /^(.*\D)\.(\d{1,2})$/.exec(a);
  const tag = m ? (m[1] as string) : a;
  symbolPath(tag); // validates
  if (m && Number(m[2]) > 63) throw new Error(`bit number out of range in "${address}"`);
  return { tag, ...(m ? { bit: Number(m[2]) } : {}) };
}

const bad = (item: ItemRef, sub: SubQuality): ItemResult => ({
  address: item.address,
  value: null,
  quality: 'bad',
  subQuality: sub,
});

export class EnipDriver implements Driver {
  readonly info: { id: string; protocol: string };
  private client: EnipClient | undefined;
  /** Type learned from reads, needed to write with the controller's own type. */
  private readonly types = new Map<string, { key: string; size: number }>();
  private requests = 0;
  private itemErrors = 0;
  private lastError: string | undefined;

  constructor(
    ctx: DriverContext,
    private readonly o: EnipOptions,
  ) {
    this.info = { id: ctx.connectionName, protocol: 'ethernet-ip' };
  }

  async connect(): Promise<void> {
    const c = new EnipClient({
      host: this.o.host,
      port: this.o.port ?? 44818,
      timeoutMs: this.o.timeoutMs ?? 2000,
      route: this.o.route === false ? null : { port: 1, slot: this.o.slot ?? 0 },
    });
    await c.connect();
    this.client = c;
  }

  async disconnect(): Promise<void> {
    this.client?.close();
    this.client = undefined;
  }

  private need(): EnipClient {
    if (!this.client?.connected) throw new Error('EtherNet/IP session is closed');
    return this.client;
  }

  private result(item: ItemRef, r: CipReply, bit: number | undefined, tag: string): ItemResult {
    if (r.status !== 0) {
      this.itemErrors++;
      this.lastError = `${item.address}: ${statusText(r.status, r.ext)}`;
      return bad(item, r.status === 0x04 || r.status === 0x05 ? 'config_error' : 'unknown');
    }
    try {
      const d = decodeTagData(r.data);
      this.types.set(tag, { key: d.typeKey, size: r.data.length });
      let value: TagValue = d.value;
      if (bit !== undefined) {
        if (typeof d.value !== 'number') throw new Error('a bit address needs an integer tag');
        value = (BigInt(d.value) >> BigInt(bit)) & 1n ? true : false;
      } else if (item.type === 'bool' && typeof d.value === 'number') value = d.value !== 0;
      else if (
        typeof item.type === 'string' &&
        item.type !== 'bool' &&
        item.type !== 'string' &&
        typeof d.value === 'boolean'
      )
        value = d.value ? 1 : 0;
      return {
        address: item.address,
        value,
        quality: d.unsafe ? 'uncertain' : 'good',
        ...(d.unsafe ? { subQuality: 'out_of_range' as const } : {}),
      };
    } catch (e) {
      this.itemErrors++;
      this.lastError = `${item.address}: ${(e as Error).message}`;
      return bad(item, 'config_error');
    }
  }

  async read(items: ItemRef[]): Promise<ItemResult[]> {
    const client = this.need();
    const out = new Map<string, ItemResult>();
    const targets: Target[] = [];
    for (const item of items) {
      try {
        targets.push({ item, ...parseAddress(item.address) });
      } catch (e) {
        this.lastError = (e as Error).message;
        out.set(item.address, bad(item, 'config_error'));
      }
    }
    // One CIP read per distinct tag; several items (bits) may share it.
    const byTag = new Map<string, Target[]>();
    for (const t of targets) byTag.set(t.tag, [...(byTag.get(t.tag) ?? []), t]);
    const tags = [...byTag.keys()];

    const budget = 440; // bytes of replies per message
    const batches: string[][] = [];
    let cur: string[] = [];
    let used = 8;
    for (const tag of tags) {
      const est = (this.types.get(tag)?.size ?? 16) + 8;
      if (cur.length && (used + est > budget || cur.length >= (this.o.maxBatch ?? 10))) {
        batches.push(cur);
        cur = [];
        used = 8;
      }
      cur.push(tag);
      used += est;
    }
    if (cur.length) batches.push(cur);

    const apply = (tag: string, r: CipReply) => {
      for (const t of byTag.get(tag) as Target[])
        out.set(t.item.address, this.result(t.item, r, t.bit, tag));
    };
    for (const batch of batches) {
      const reqs = batch.map((tag) => readTagRequest(symbolPath(tag)));
      this.requests++;
      if (batch.length === 1) {
        apply(batch[0] as string, await client.request(reqs[0] as Buffer));
        continue;
      }
      const reply = await client.request(multiService(reqs));
      let replies: CipReply[] | undefined;
      if (reply.status === 0 || reply.status === 0x1e) {
        try {
          replies = parseMultiReply(reply.data, batch.length);
        } catch {
          replies = undefined;
        }
      }
      for (let i = 0; i < batch.length; i++) {
        const tag = batch[i] as string;
        const r = replies?.[i];
        if (r && r.status !== 0x06 && r.status !== 0x1e) apply(tag, r);
        else {
          // too large for the batch or the batch failed: read it alone
          this.requests++;
          apply(tag, await client.request(reqs[i] as Buffer));
        }
      }
    }
    return items.map((i) => out.get(i.address) ?? bad(i, 'unknown'));
  }

  async write(item: ItemRef, value: TagValue): Promise<WriteResult> {
    try {
      const client = this.need();
      const { tag, bit } = parseAddress(item.address);
      if (bit !== undefined)
        return {
          ok: false,
          error: 'Writing one bit of an integer is not supported: use a BOOL tag',
        };
      if (value === null) return { ok: false, error: 'No value' };
      let type = this.types.get(tag);
      if (!type) {
        const [r] = await this.read([
          { address: item.address, ...(item.type ? { type: item.type } : {}) },
        ]);
        type = this.types.get(tag);
        if (!type)
          return {
            ok: false,
            error: `Cannot write ${item.address}: ${r?.subQuality ?? 'type unknown'} (read failed)`,
          };
      }
      const data = encodeTagData(type.key, value);
      this.requests++;
      const r = await client.request(writeTagRequest(symbolPath(tag), typeField(type.key), data));
      if (r.status !== 0) return { ok: false, error: statusText(r.status, r.ext) };
      return { ok: true };
    } catch (e) {
      if (e instanceof CipError) return { ok: false, error: e.message };
      return { ok: false, error: (e as Error).message };
    }
  }

  diagnostics(): DriverDiagnostics {
    return {
      details: {
        host: `${this.o.host}:${this.o.port ?? 44818}`,
        connected: !!this.client?.connected,
        routed: this.o.route !== false,
        slot: this.o.slot ?? 0,
        requests: this.requests,
        itemErrors: this.itemErrors,
        knownTypes: this.types.size,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }
}
