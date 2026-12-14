import type {
  Driver,
  DriverContext,
  DriverDiagnostics,
  ItemRef,
  ItemResult,
  SubQuality,
  TagType,
  TagValue,
  WriteResult,
} from '@openscada/plugin-api';
import { byteLength, parseAddress, type S7Address } from './address.js';
import { S7Client, returnCodeText, type ReadReply, type ReadSpec } from './client.js';
import { decodeValue, encodeValue } from './codec.js';

export interface S7Options {
  host: string;
  port?: number;
  /** Rack and slot of the CPU: S7-300 0/2, S7-400 per configuration, S7-1200/1500 0/1 (0/0 also works). */
  rack?: number;
  slot?: number;
  /** Connection resource: `PG` (default), `OP` or `basic`. */
  connectionType?: 'PG' | 'OP' | 'basic';
  timeoutMs?: number;
  /** Requested PDU size (the PLC may lower it). */
  pduSize?: number;
  /** Unused bytes tolerated between two items merged into one block. */
  maxGap?: number;
}

interface Entry {
  item: ItemRef;
  addr: S7Address;
  type: TagType;
  length: number;
}

interface Block {
  area: S7Address['area'];
  db: number;
  start: number;
  end: number; // exclusive
  entries: Entry[];
}

const CONN_TYPE = { PG: 1, OP: 2, basic: 3 } as const;

export function badItem(item: ItemRef, sub: SubQuality): ItemResult {
  return { address: item.address, value: null, quality: 'bad', subQuality: sub };
}

export class S7Driver implements Driver {
  readonly info: { id: string; protocol: string };
  private client: S7Client | undefined;
  private requests = 0;
  private itemErrors = 0;
  private lastError: string | undefined;

  constructor(
    ctx: DriverContext,
    private readonly o: S7Options,
  ) {
    this.info = { id: ctx.connectionName, protocol: 's7' };
  }

  async connect(): Promise<void> {
    const o = this.o;
    const slotByte = ((o.rack ?? 0) << 5) | ((o.slot ?? 1) & 0x1f);
    const client = new S7Client({
      host: o.host,
      port: o.port ?? 102,
      localTsap: 0x0100,
      remoteTsap: (CONN_TYPE[o.connectionType ?? 'PG'] << 8) | slotByte,
      timeoutMs: o.timeoutMs ?? 2000,
      pdu: o.pduSize ?? 480,
    });
    await client.connect();
    this.client = client;
  }

  async disconnect(): Promise<void> {
    this.client?.close();
    this.client = undefined;
  }

  private need(): S7Client {
    if (!this.client?.connected) throw new Error('S7 connection is closed');
    return this.client;
  }

  private entries(items: ItemRef[], out: Map<string, ItemResult>): Entry[] {
    const entries: Entry[] = [];
    for (const item of items) {
      try {
        if (!item.type) throw new Error('S7 items need a tag type');
        const addr = parseAddress(item.address);
        entries.push({
          item,
          addr,
          type: item.type,
          length: byteLength(addr, item.type, item.address),
        });
        // a bit is read as the whole byte that holds it
        if (item.type === 'bool') (entries[entries.length - 1] as Entry).length = 1;
      } catch (e) {
        this.lastError = (e as Error).message;
        out.set(item.address, badItem(item, 'config_error'));
      }
    }
    return entries;
  }

  /** Merges entries of the same area/DB whose byte ranges touch or are close, within one PDU. */
  private blocks(entries: Entry[], maxBlock: number): Block[] {
    const gap = this.o.maxGap ?? 8;
    const sorted = [...entries].sort(
      (a, b) =>
        a.addr.area.localeCompare(b.addr.area) ||
        a.addr.db - b.addr.db ||
        a.addr.byte - b.addr.byte,
    );
    const blocks: Block[] = [];
    for (const e of sorted) {
      const end = e.addr.byte + e.length;
      const last = blocks[blocks.length - 1];
      if (
        last &&
        last.area === e.addr.area &&
        last.db === e.addr.db &&
        e.addr.byte <= last.end + gap &&
        Math.max(last.end, end) - last.start <= maxBlock
      ) {
        last.end = Math.max(last.end, end);
        last.entries.push(e);
      } else
        blocks.push({ area: e.addr.area, db: e.addr.db, start: e.addr.byte, end, entries: [e] });
    }
    return blocks;
  }

  async read(items: ItemRef[]): Promise<ItemResult[]> {
    const client = this.need();
    const out = new Map<string, ItemResult>();
    const blocks = this.blocks(this.entries(items, out), client.maxReadBytes);

    // Pack blocks into requests that fit the PDU in both directions.
    const batches: Block[][] = [];
    let cur: Block[] = [];
    let respBytes = 14;
    for (const b of blocks) {
      const n = b.end - b.start;
      const addResp = 4 + n + 1;
      const reqBytes = 12 + 2 + 12 * (cur.length + 1);
      if (
        cur.length &&
        (respBytes + addResp > client.pdu || reqBytes > client.pdu || cur.length >= 20)
      ) {
        batches.push(cur);
        cur = [];
        respBytes = 14;
      }
      cur.push(b);
      respBytes += addResp;
    }
    if (cur.length) batches.push(cur);

    for (const batch of batches) {
      const specs: ReadSpec[] = batch.map((b) => ({
        area: b.area,
        db: b.db,
        byte: b.start,
        length: b.end - b.start,
      }));
      this.requests++;
      const replies = await client.read(specs);
      for (let i = 0; i < batch.length; i++) {
        const b = batch[i] as Block;
        const r = replies[i] as ReadReply;
        if (r.code === 0xff) this.fill(b, r.data, out);
        else await this.retrySingles(client, b, r, out);
      }
    }
    return items.map((i) => out.get(i.address) ?? badItem(i, 'unknown'));
  }

  /** A merged block failed: find out which of its items is the culprit by reading them alone. */
  private async retrySingles(
    client: S7Client,
    b: Block,
    first: ReadReply,
    out: Map<string, ItemResult>,
  ) {
    if (b.entries.length === 1) {
      this.itemFailed(b.entries, first.code, out);
      return;
    }
    for (const e of b.entries) {
      this.requests++;
      const [r] = await client.read([
        { area: e.addr.area, db: e.addr.db, byte: e.addr.byte, length: e.length },
      ]);
      if (r && r.code === 0xff)
        this.fill(
          { area: b.area, db: b.db, start: e.addr.byte, end: e.addr.byte + e.length, entries: [e] },
          r.data,
          out,
        );
      else this.itemFailed([e], r?.code ?? 0, out);
    }
  }

  private itemFailed(entries: Entry[], code: number, out: Map<string, ItemResult>) {
    this.itemErrors += entries.length;
    this.lastError = `${entries[0]?.item.address}: ${returnCodeText(code)}`;
    for (const e of entries) out.set(e.item.address, badItem(e.item, 'config_error'));
  }

  private fill(b: Block, data: Uint8Array, out: Map<string, ItemResult>) {
    for (const e of b.entries) {
      const at = e.addr.byte - b.start;
      const slice = data.subarray(at, at + e.length);
      if (slice.length < e.length) {
        out.set(e.item.address, badItem(e.item, 'comm_failure'));
        continue;
      }
      let value: TagValue;
      if (e.type === 'bool') value = (((slice[0] as number) >> (e.addr.bit as number)) & 1) === 1;
      else value = decodeValue(e.type, slice);
      const unsafe =
        e.type === 'int64' && typeof value === 'number' && !Number.isSafeInteger(value);
      out.set(e.item.address, {
        address: e.item.address,
        value,
        quality: unsafe ? 'uncertain' : 'good',
        ...(unsafe ? { subQuality: 'out_of_range' as const } : {}),
      });
    }
  }

  async write(item: ItemRef, value: TagValue): Promise<WriteResult> {
    try {
      const client = this.need();
      if (!item.type) return { ok: false, error: 'S7 items need a tag type' };
      const addr = parseAddress(item.address);
      byteLength(addr, item.type, item.address);
      const data = encodeValue(item.type, value, addr.stringLen);
      this.requests++;
      const code = await client.write(
        {
          area: addr.area,
          db: addr.db,
          byte: addr.byte,
          ...(addr.bit !== undefined ? { bit: addr.bit } : {}),
        },
        data,
      );
      if (code !== 0xff) return { ok: false, error: returnCodeText(code) };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  diagnostics(): DriverDiagnostics {
    return {
      details: {
        host: `${this.o.host}:${this.o.port ?? 102}`,
        pdu: this.client?.pdu ?? 0,
        connected: !!this.client?.connected,
        requests: this.requests,
        itemErrors: this.itemErrors,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }
}
