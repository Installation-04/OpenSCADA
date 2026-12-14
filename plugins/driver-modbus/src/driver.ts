import type {
  Driver,
  DriverContext,
  DriverDiagnostics,
  ItemRef,
  ItemResult,
  Quality,
  SubQuality,
  TagType,
  TagValue,
  WriteOptions,
  WriteResult,
} from '@openscada/plugin-api';
import { AREA_FC, parseAddress, span, type ParsedAddress } from './address.js';
import {
  FC,
  ModbusException,
  ModbusIOError,
  checkWriteResponse,
  decodeRegisters,
  encodeRegisters,
  maskWritePdu,
  parseReadResponse,
  readPdu,
  writeCoilPdu,
  writeRegisterPdu,
  writeRegistersPdu,
  type ByteOrder,
} from './codec.js';
import type { Transport, TransportCounters } from './transport.js';

export interface ModbusCommon {
  unitId: number;
  byteOrder: ByteOrder;
  /** Extra attempts after a timeout or CRC error on a read block. */
  retries: number;
  /** Most registers in one read request (the protocol allows 125; many devices accept fewer). */
  maxRegistersPerRead: number;
  /** Merge reads of items separated by at most this many unused registers/coils. */
  maxGap: number;
  /** How bool tags on register bits are written: atomic mask write (FC22) or read-modify-write. */
  bitWrite: 'read-modify-write' | 'mask';
  /** `always`: use FC16 even for a single register (some devices lack FC6). */
  writeMultiple: 'auto' | 'always';
}

interface Entry {
  item: ItemRef;
  addr: ParsedAddress;
  type: TagType;
  count: number;
  order: ByteOrder;
}

interface Block {
  area: ParsedAddress['area'];
  start: number;
  count: number;
  entries: Entry[];
}

const bad = (item: ItemRef, subQuality: SubQuality, quality: Quality = 'bad'): ItemResult => ({
  address: item.address,
  value: null,
  quality,
  subQuality,
});

function subQualityOf(code: number): SubQuality {
  return code >= 1 && code <= 3 ? 'config_error' : 'comm_failure';
}

export class ModbusDriver implements Driver {
  readonly info: { id: string; protocol: string };
  private exceptions = 0;
  private lastException: string | undefined;

  constructor(
    ctx: DriverContext,
    protocol: string,
    private readonly cfg: ModbusCommon,
    private readonly transport: Transport,
    private readonly target: string,
    private readonly counters: TransportCounters,
  ) {
    this.info = { id: ctx.connectionName, protocol };
  }

  connect(): Promise<void> {
    return this.transport.connect();
  }

  disconnect(): Promise<void> {
    return this.transport.close();
  }

  private plan(items: ItemRef[], out: Map<string, ItemResult>): Block[] {
    const byArea = new Map<ParsedAddress['area'], Entry[]>();
    for (const item of items) {
      try {
        const addr = parseAddress(item.address);
        const type: TagType =
          item.type ?? (addr.area === 'coil' || addr.area === 'discrete' ? 'bool' : 'uint16');
        const count = span(addr, type);
        const e: Entry = { item, addr, type, count, order: addr.order ?? this.cfg.byteOrder };
        byArea.set(addr.area, [...(byArea.get(addr.area) ?? []), e]);
      } catch (err) {
        this.ctxWarn(item.address, err);
        out.set(item.address, bad(item, 'config_error'));
      }
    }
    const blocks: Block[] = [];
    for (const [area, list] of byArea) {
      const bits = area === 'coil' || area === 'discrete';
      const limit = bits ? 1000 : this.cfg.maxRegistersPerRead;
      const gap = bits ? this.cfg.maxGap * 4 : this.cfg.maxGap;
      list.sort((a, b) => a.addr.offset - b.addr.offset);
      let cur: Block | undefined;
      for (const e of list) {
        const end = e.addr.offset + e.count;
        if (
          cur &&
          e.addr.offset - (cur.start + cur.count) <= gap &&
          Math.max(cur.start + cur.count, end) - cur.start <= limit
        ) {
          cur.count = Math.max(cur.start + cur.count, end) - cur.start;
          cur.entries.push(e);
        } else {
          cur = { area, start: e.addr.offset, count: e.count, entries: [e] };
          blocks.push(cur);
        }
      }
    }
    return blocks;
  }

  private warned = new Set<string>();
  private ctxWarn(address: string, err: unknown): void {
    this.warned.add(`${address}: ${err instanceof Error ? err.message : String(err)}`);
  }

  private async exchange(pdu: Buffer): Promise<Buffer> {
    let attempt = 0;
    for (;;) {
      try {
        return await this.transport.request(this.cfg.unitId, pdu);
      } catch (e) {
        const retryable = e instanceof ModbusIOError && (e.kind === 'timeout' || e.kind === 'crc');
        if (!retryable || attempt >= this.cfg.retries || !this.transport.connected) throw e;
        attempt++;
      }
    }
  }

  async read(items: ItemRef[]): Promise<ItemResult[]> {
    const out = new Map<string, ItemResult>();
    for (const block of this.plan(items, out)) {
      const fc = AREA_FC[block.area];
      let data: { bits: boolean[] } | { words: number[] };
      try {
        data = parseReadResponse(
          await this.exchange(readPdu(fc, block.start, block.count)),
          fc,
          block.count,
        );
      } catch (e) {
        if (e instanceof ModbusException) {
          this.exceptions++;
          this.lastException = e.message;
          for (const en of block.entries)
            out.set(en.item.address, bad(en.item, subQualityOf(e.code)));
          continue;
        }
        throw e; // link or framing problem: the core reconnects
      }
      for (const en of block.entries) {
        const at = en.addr.offset - block.start;
        let value: TagValue;
        if ('bits' in data) value = data.bits[at] as boolean;
        else {
          const words = data.words.slice(at, at + en.count);
          value =
            en.addr.bit !== undefined
              ? (((words[0] as number) >> en.addr.bit) & 1) === 1
              : decodeRegisters(en.type, words, en.order);
        }
        const unsafe =
          en.type === 'int64' && typeof value === 'number' && !Number.isSafeInteger(value);
        out.set(en.item.address, {
          address: en.item.address,
          value,
          quality: unsafe ? 'uncertain' : 'good',
          ...(unsafe ? { subQuality: 'out_of_range' as const } : {}),
        });
      }
    }
    return items.map((i) => out.get(i.address) ?? bad(i, 'unknown'));
  }

  async write(item: ItemRef, value: TagValue, _options?: WriteOptions): Promise<WriteResult> {
    try {
      const addr = parseAddress(item.address);
      const type: TagType = item.type ?? (addr.area === 'coil' ? 'bool' : 'uint16');
      if (addr.area === 'discrete' || addr.area === 'input')
        return { ok: false, error: `${addr.area} items are read-only in Modbus` };
      if (addr.area === 'coil') {
        if (typeof value !== 'boolean' && value !== 0 && value !== 1)
          return { ok: false, error: 'A coil takes a boolean' };
        checkWriteResponse(
          await this.exchange(writeCoilPdu(addr.offset, Boolean(value))),
          FC.writeCoil,
        );
        return { ok: true };
      }
      if (addr.bit !== undefined) return await this.writeBit(addr, Boolean(value));
      span(addr, type); // validates the type
      const words = encodeRegisters(type, value, addr.order ?? this.cfg.byteOrder);
      if (words.length === 1 && this.cfg.writeMultiple === 'auto') {
        checkWriteResponse(
          await this.exchange(writeRegisterPdu(addr.offset, words[0] as number)),
          FC.writeRegister,
        );
      } else {
        checkWriteResponse(
          await this.exchange(writeRegistersPdu(addr.offset, words)),
          FC.writeRegisters,
        );
      }
      return { ok: true };
    } catch (e) {
      if (e instanceof ModbusException) {
        this.exceptions++;
        this.lastException = e.message;
      }
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  private async writeBit(addr: ParsedAddress, on: boolean): Promise<WriteResult> {
    const bit = addr.bit as number;
    if (this.cfg.bitWrite === 'mask') {
      const and = ~(1 << bit) & 0xffff;
      checkWriteResponse(
        await this.exchange(maskWritePdu(addr.offset, and, on ? 1 << bit : 0)),
        FC.maskWrite,
      );
      return { ok: true };
    }
    const r = parseReadResponse(
      await this.exchange(readPdu(FC.readHolding, addr.offset, 1)),
      FC.readHolding,
      1,
    );
    const cur = 'words' in r ? (r.words[0] as number) : 0;
    const next = on ? cur | (1 << bit) : cur & ~(1 << bit);
    checkWriteResponse(await this.exchange(writeRegisterPdu(addr.offset, next)), FC.writeRegister);
    return { ok: true };
  }

  diagnostics(): DriverDiagnostics {
    const warnings = [...this.warned].slice(0, 3).join('; ');
    return {
      details: {
        target: this.target,
        unitId: this.cfg.unitId,
        requests: this.counters.requests,
        timeouts: this.counters.timeouts,
        crcErrors: this.counters.crcErrors,
        exceptions: this.exceptions,
        ...(this.lastException ? { lastException: this.lastException } : {}),
        ...(warnings ? { configWarnings: warnings } : {}),
      },
    };
  }
}
