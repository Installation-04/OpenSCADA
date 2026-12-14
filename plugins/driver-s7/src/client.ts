import net from 'node:net';
import type { Area } from './address.js';

export const AREA_CODE: Record<Area, number> = { I: 0x81, Q: 0x82, M: 0x83, DB: 0x84 };

/** One contiguous read (bytes) or a single bit read. */
export interface ReadSpec {
  area: Area;
  db: number;
  /** Byte offset; for a bit read the bit is `bit`. */
  byte: number;
  /** Bytes to read (1 for a bit). */
  length: number;
  bit?: number;
}

export interface ReadReply {
  /** 0xFF = success; others are S7 data-item return codes. */
  code: number;
  data: Uint8Array;
}

export class S7Error extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'S7Error';
  }
}

/** The 12-byte S7ANY item specification of a read or write. */
export function itemSpec(s: ReadSpec): Buffer {
  const b = Buffer.alloc(12);
  b[0] = 0x12;
  b[1] = 0x0a;
  b[2] = 0x10;
  b[3] = s.bit !== undefined ? 0x01 : 0x02; // BIT | BYTE
  b.writeUInt16BE(s.length, 4);
  b.writeUInt16BE(s.db, 6);
  b[8] = AREA_CODE[s.area];
  const addr = s.bit !== undefined ? s.byte * 8 + s.bit : s.byte * 8;
  b[9] = (addr >> 16) & 0xff;
  b[10] = (addr >> 8) & 0xff;
  b[11] = addr & 0xff;
  return b;
}

/** Parameters of a read job for these items. */
export function readRequest(specs: ReadSpec[]): Buffer {
  return Buffer.concat([Buffer.from([0x04, specs.length]), ...specs.map((s) => itemSpec(s))]);
}

/** Parameters and data of a one-item write job (a bit is written as one byte holding 0 or 1). */
export function writeRequest(
  spec: Omit<ReadSpec, 'length'> & { length?: number },
  data: Uint8Array,
): { params: Buffer; body: Buffer } {
  const isBit = spec.bit !== undefined;
  const bits = isBit ? 1 : data.length * 8;
  return {
    params: Buffer.concat([
      Buffer.from([0x05, 0x01]),
      itemSpec({ ...spec, length: isBit ? 1 : data.length }),
    ]),
    body: Buffer.concat([
      Buffer.from([0x00, isBit ? 0x03 : 0x04, (bits >> 8) & 0xff, bits & 0xff]),
      Buffer.from(data),
    ]),
  };
}

/** Text for an S7 data-item return code. */
export function returnCodeText(code: number): string {
  switch (code) {
    case 0x01:
      return 'hardware fault';
    case 0x03:
      return 'access to the object not allowed (check PUT/GET access and "optimized block access")';
    case 0x05:
      return 'invalid address (offset outside the data block, or optimized block access is on)';
    case 0x06:
      return 'data type not supported';
    case 0x07:
      return 'data type inconsistent';
    case 0x0a:
      return 'object does not exist (wrong DB number?)';
    default:
      return `S7 return code 0x${code.toString(16)}`;
  }
}

export interface ClientOptions {
  host: string;
  port: number;
  /** Local and remote TSAP (16 bits each). */
  localTsap: number;
  remoteTsap: number;
  timeoutMs: number;
  pdu: number;
}

/**
 * Minimal S7comm client over ISO-on-TCP (TPKT + COTP): connect, negotiate the PDU size, read
 * and write variables. One request is in flight at a time.
 */
export class S7Client {
  private socket: net.Socket | undefined;
  private buf = Buffer.alloc(0);
  private waiter:
    { resolve: (b: Buffer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private pduRef = 0;
  pdu = 240;
  private closedError: Error | undefined;

  constructor(private readonly o: ClientOptions) {}

  get connected(): boolean {
    return !!this.socket && !this.closedError;
  }

  async connect(): Promise<void> {
    const sock = new net.Socket();
    sock.setNoDelay(true);
    this.socket = sock;
    this.closedError = undefined;
    this.buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d as Buffer]);
      this.pump();
    });
    sock.on('error', (e) => this.fail(e));
    sock.on('close', () => this.fail(new Error('connection closed by the PLC')));
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(
        () => reject(new Error(`connect timeout to ${this.o.host}:${this.o.port}`)),
        this.o.timeoutMs,
      );
      sock.once('error', (e) => {
        clearTimeout(t);
        reject(e);
      });
      sock.connect(this.o.port, this.o.host, () => {
        clearTimeout(t);
        resolve();
      });
    });
    try {
      // COTP connection request
      const cr = Buffer.from([
        0x03,
        0x00,
        0x00,
        0x16,
        0x11,
        0xe0,
        0x00,
        0x00,
        0x00,
        0x01,
        0x00,
        0xc1,
        0x02,
        this.o.localTsap >> 8,
        this.o.localTsap & 0xff,
        0xc2,
        0x02,
        this.o.remoteTsap >> 8,
        this.o.remoteTsap & 0xff,
        0xc0,
        0x01,
        0x0a,
      ]);
      const cc = await this.exchange(cr);
      if (cc[5] !== 0xd0) throw new S7Error('the PLC refused the ISO connection (check rack/slot)');
      // S7 setup communication
      const setup = this.s7(
        0x01,
        Buffer.from([0xf0, 0x00, 0x00, 0x01, 0x00, 0x01, this.o.pdu >> 8, this.o.pdu & 0xff]),
        Buffer.alloc(0),
      );
      const r = await this.exchange(setup);
      const hdr = this.parseHeader(r);
      if (hdr.errClass !== 0)
        throw new S7Error(`PLC refused the S7 setup (error ${hdr.errClass}/${hdr.errCode})`);
      const params = r.subarray(hdr.paramsAt, hdr.paramsAt + hdr.paramLen);
      if (params[0] !== 0xf0 || params.length < 8) throw new S7Error('unexpected S7 setup answer');
      this.pdu = params.readUInt16BE(6);
    } catch (e) {
      this.close();
      throw e;
    }
  }

  close(): void {
    this.fail(new Error('closed'));
    this.socket?.destroy();
    this.socket = undefined;
  }

  private fail(e: Error): void {
    if (!this.closedError) this.closedError = e;
    const w = this.waiter;
    this.waiter = undefined;
    if (w) {
      clearTimeout(w.timer);
      w.reject(this.closedError);
    }
  }

  /** Complete TPKT frames are handed to the waiting request. */
  private pump(): void {
    while (this.buf.length >= 4) {
      const len = this.buf.readUInt16BE(2);
      if (len < 7) return this.fail(new S7Error('invalid TPKT frame'));
      if (this.buf.length < len) return;
      const frame = this.buf.subarray(0, len);
      this.buf = this.buf.subarray(len);
      const w = this.waiter;
      this.waiter = undefined;
      if (w) {
        clearTimeout(w.timer);
        w.resolve(Buffer.from(frame));
      }
    }
  }

  private exchange(frame: Buffer): Promise<Buffer> {
    const run = () =>
      new Promise<Buffer>((resolve, reject) => {
        if (this.closedError || !this.socket)
          return reject(this.closedError ?? new Error('not connected'));
        const timer = setTimeout(() => {
          this.waiter = undefined;
          const err = new Error(`timeout waiting for the PLC (${this.o.timeoutMs} ms)`);
          this.fail(err); // an answer may still arrive: the stream is no longer trustworthy
          this.socket?.destroy();
          reject(err);
        }, this.o.timeoutMs);
        this.waiter = { resolve, reject, timer };
        this.socket.write(frame);
      });
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => undefined);
    return next;
  }

  /** Wraps parameters and data in TPKT + COTP DT + S7 header (job). */
  private s7(rosctr: number, params: Buffer, data: Buffer): Buffer {
    this.pduRef = (this.pduRef + 1) & 0xffff;
    const s7 = Buffer.alloc(10);
    s7[0] = 0x32;
    s7[1] = rosctr;
    s7.writeUInt16BE(this.pduRef, 4);
    s7.writeUInt16BE(params.length, 6);
    s7.writeUInt16BE(data.length, 8);
    const total = 4 + 3 + s7.length + params.length + data.length;
    const head = Buffer.from([0x03, 0x00, total >> 8, total & 0xff, 0x02, 0xf0, 0x80]);
    return Buffer.concat([head, s7, params, data]);
  }

  private parseHeader(r: Buffer) {
    // TPKT(4) COTP(3) then S7: 0x32, type, 0,0, ref(2), paramLen(2), dataLen(2) [, errClass, errCode]
    if (r[5] !== 0xf0 || r[7] !== 0x32) throw new S7Error('unexpected frame from the PLC');
    const type = r[8] as number;
    const paramLen = r.readUInt16BE(13);
    const dataLen = r.readUInt16BE(15);
    const ack = type === 2 || type === 3;
    const errClass = ack ? (r[17] as number) : 0;
    const errCode = ack ? (r[18] as number) : 0;
    const paramsAt = 7 + (ack ? 12 : 10);
    return { paramLen, dataLen, errClass, errCode, paramsAt, dataAt: paramsAt + paramLen };
  }

  /** Largest number of data bytes in one read answer. */
  get maxReadBytes(): number {
    return this.pdu - 18;
  }

  /** Reads several items in one request (the caller keeps the request within the PDU size). */
  async read(specs: ReadSpec[]): Promise<ReadReply[]> {
    const params = readRequest(specs);
    const r = await this.exchange(this.s7(0x01, params, Buffer.alloc(0)));
    const h = this.parseHeader(r);
    if (h.errClass !== 0) throw new S7Error(`PLC error ${h.errClass}/${h.errCode} on read`);
    const out: ReadReply[] = [];
    let p = h.dataAt;
    for (let i = 0; i < specs.length; i++) {
      if (p + 4 > r.length) throw new S7Error('truncated read answer');
      const code = r[p] as number;
      const tsize = r[p + 1] as number;
      const len = r.readUInt16BE(p + 2);
      const bytes = tsize === 3 || tsize === 4 || tsize === 5 ? Math.ceil(len / 8) : len;
      if (code !== 0xff) {
        out.push({ code, data: new Uint8Array(0) });
        p += 4;
      } else {
        if (p + 4 + bytes > r.length) throw new S7Error('truncated read answer');
        out.push({ code, data: Uint8Array.from(r.subarray(p + 4, p + 4 + bytes)) });
        p += 4 + bytes + (bytes % 2 === 1 && i < specs.length - 1 ? 1 : 0);
      }
    }
    return out;
  }

  /** Writes one item; returns the S7 return code (0xFF = success). */
  async write(
    spec: Omit<ReadSpec, 'length'> & { length?: number },
    data: Uint8Array,
  ): Promise<number> {
    const { params, body } = writeRequest(spec, data);
    const r = await this.exchange(this.s7(0x01, params, body));
    const h = this.parseHeader(r);
    if (h.errClass !== 0) throw new S7Error(`PLC error ${h.errClass}/${h.errCode} on write`);
    return r[h.dataAt] as number;
  }
}
