import type * as SerialPortModule from 'serialport';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { ModbusIOError, crc16, rtuFrame, rtuResponseLength } from './codec.js';

/** Sends one request PDU to a unit and returns the response PDU (function code + data). */
export interface Transport {
  connect(): Promise<void>;
  close(): Promise<void>;
  request(unit: number, pdu: Buffer): Promise<Buffer>;
  readonly connected: boolean;
}

export interface TransportCounters {
  requests: number;
  timeouts: number;
  crcErrors: number;
}

interface Job {
  unit: number;
  pdu: Buffer;
  resolve: (pdu: Buffer) => void;
  reject: (e: Error) => void;
}

/** Common machinery: one request in flight, per-request timeout, fail-everything on link loss. */
abstract class QueuedTransport implements Transport {
  readonly counters: TransportCounters = { requests: 0, timeouts: 0, crcErrors: 0 };
  protected queue: Job[] = [];
  protected current: { job: Job; timer: NodeJS.Timeout } | undefined;
  protected closedReason: string | undefined = 'not connected';

  constructor(protected readonly timeoutMs: number) {}

  get connected(): boolean {
    return this.closedReason === undefined;
  }

  abstract connect(): Promise<void>;
  abstract close(): Promise<void>;
  protected abstract send(job: Job): void;
  /** Called when a request is abandoned (timeout) so stale input can be dropped. */
  protected abandoned(): void {}

  request(unit: number, pdu: Buffer): Promise<Buffer> {
    if (this.closedReason)
      return Promise.reject(new ModbusIOError(`Link is down: ${this.closedReason}`));
    return new Promise((resolve, reject) => {
      this.queue.push({ unit, pdu, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    if (this.current || this.closedReason) return;
    const job = this.queue.shift();
    if (!job) return;
    this.counters.requests++;
    const timer = setTimeout(() => {
      this.counters.timeouts++;
      this.finish(new ModbusIOError(`No response within ${this.timeoutMs} ms`, 'timeout'));
      this.abandoned();
    }, this.timeoutMs);
    this.current = { job, timer };
    try {
      this.send(job);
    } catch (e) {
      this.finish(e instanceof Error ? e : new Error(String(e)));
    }
  }

  protected finish(result: Buffer | Error): void {
    const cur = this.current;
    if (!cur) return;
    clearTimeout(cur.timer);
    this.current = undefined;
    if (result instanceof Error) cur.job.reject(result);
    else cur.job.resolve(result);
    setImmediate(() => this.pump());
  }

  /** Marks the link as lost and fails the request in flight and everything queued. */
  protected fail(reason: string): void {
    this.closedReason = reason;
    const err = new ModbusIOError(`Link lost: ${reason}`);
    this.finish(err);
    for (const j of this.queue.splice(0)) j.reject(err);
  }
}

export interface TcpOptions {
  host: string;
  port: number;
  timeoutMs: number;
  connectTimeoutMs: number;
}

function connectSocket(o: TcpOptions): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: o.host, port: o.port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new ModbusIOError(`Connection to ${o.host}:${o.port} timed out`, 'timeout'));
    }, o.connectTimeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 10_000);
      resolve(socket);
    });
    socket.once('error', (e) => {
      clearTimeout(timer);
      reject(new ModbusIOError(`Cannot connect to ${o.host}:${o.port}: ${e.message}`));
    });
  });
}

/** Modbus TCP (MBAP header, transaction ids). */
export class TcpTransport extends QueuedTransport {
  private socket: net.Socket | undefined;
  private buf = Buffer.alloc(0);
  private tid = 0;
  private expectTid = -1;
  private expectUnit = 0;

  constructor(private readonly o: TcpOptions) {
    super(o.timeoutMs);
  }

  async connect(): Promise<void> {
    const socket = await connectSocket(this.o);
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.closedReason = undefined;
    socket.on('data', (d: Buffer) => this.onData(d));
    socket.on('error', (e) => this.fail(e.message));
    socket.on('close', () => this.fail('connection closed'));
  }

  async close(): Promise<void> {
    this.fail('closed locally');
    this.socket?.destroy();
    this.socket = undefined;
  }

  protected send(job: Job): void {
    this.tid = (this.tid + 1) & 0xffff;
    this.expectTid = this.tid;
    this.expectUnit = job.unit;
    const h = Buffer.alloc(7);
    h.writeUInt16BE(this.tid, 0);
    h.writeUInt16BE(0, 2);
    h.writeUInt16BE(job.pdu.length + 1, 4);
    h[6] = job.unit;
    this.socket?.write(Buffer.concat([h, job.pdu]));
  }

  private onData(d: Buffer): void {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      if (this.buf.length < 7) return;
      const len = this.buf.readUInt16BE(4);
      if (this.buf.readUInt16BE(2) !== 0 || len < 2 || len > 254) {
        // not a Modbus/TCP stream: resynchronising is impossible, drop the link
        this.fail('invalid MBAP header');
        this.socket?.destroy();
        return;
      }
      if (this.buf.length < 6 + len) return;
      const frame = this.buf.subarray(0, 6 + len);
      this.buf = this.buf.subarray(6 + len);
      const tid = frame.readUInt16BE(0);
      // late answers to abandoned requests carry an old transaction id: ignore them
      if (this.current && tid === this.expectTid && frame[6] === this.expectUnit)
        this.finish(Buffer.from(frame.subarray(7)));
    }
  }
}

/** Minimal surface of a byte stream (net.Socket or a serial port). */
export type ByteStream = Pick<Duplex, 'write' | 'on' | 'destroy'>;

export interface RtuOptions {
  timeoutMs: number;
  /** Silent time before each request, ms (3.5 character times; computed from the baud rate for serial). */
  interFrameMs: number;
  open(): Promise<ByteStream>;
}

/** Modbus RTU framing (CRC-16) over any byte stream: a serial port or a TCP socket to a gateway. */
export class RtuTransport extends QueuedTransport {
  private stream: ByteStream | undefined;
  private buf = Buffer.alloc(0);
  private lastRx = 0;

  constructor(private readonly o: RtuOptions) {
    super(o.timeoutMs);
  }

  async connect(): Promise<void> {
    const s = await this.o.open();
    this.stream = s;
    this.buf = Buffer.alloc(0);
    this.closedReason = undefined;
    s.on('data', (d: Buffer) => this.onData(d));
    s.on('error', (e: Error) => this.fail(e.message));
    s.on('close', () => this.fail('port closed'));
  }

  async close(): Promise<void> {
    this.fail('closed locally');
    this.stream?.destroy();
    this.stream = undefined;
  }

  protected override abandoned(): void {
    this.buf = Buffer.alloc(0);
  }

  protected send(job: Job): void {
    this.buf = Buffer.alloc(0);
    const frame = rtuFrame(job.unit, job.pdu);
    const wait = this.o.interFrameMs - (Date.now() - this.lastRx);
    const go = () => {
      if (this.current?.job === job) this.stream?.write(frame);
    };
    if (wait > 0) setTimeout(go, wait);
    else go();
  }

  private onData(d: Buffer): void {
    this.lastRx = Date.now();
    if (!this.current) return; // unsolicited bytes (noise)
    this.buf = Buffer.concat([this.buf, d]);
    const need = rtuResponseLength(this.buf.subarray(0, Math.min(this.buf.length, 3)));
    if (need === undefined) return;
    if (Number.isNaN(need)) {
      this.finish(new ModbusIOError('Unknown function code in response', 'frame'));
      return;
    }
    if (this.buf.length < need) return;
    const frame = this.buf.subarray(0, need);
    const crc = frame.readUInt16LE(need - 2);
    if (crc16(frame.subarray(0, need - 2)) !== crc) {
      this.counters.crcErrors++;
      this.finish(new ModbusIOError('CRC error in response', 'crc'));
      return;
    }
    if (frame[0] !== this.current.job.unit) {
      // answer from another unit on a shared bus: keep waiting for ours
      this.buf = Buffer.alloc(0);
      return;
    }
    this.finish(Buffer.from(frame.subarray(1, need - 2)));
  }
}

/** 3.5 character times (11 bits per character), at least 1.75 ms above 19200 baud (Modbus serial spec). */
export function interFrameMs(baudRate: number): number {
  return baudRate > 19200 ? 1.75 : (3.5 * 11 * 1000) / baudRate;
}

export async function openTcpStream(o: Omit<TcpOptions, 'timeoutMs'>): Promise<ByteStream> {
  return connectSocket({ ...o, timeoutMs: 0 });
}

export interface SerialSettings {
  path: string;
  baudRate: number;
  dataBits: 5 | 6 | 7 | 8;
  stopBits: 1 | 2;
  parity: 'none' | 'even' | 'odd';
}

export async function openSerialStream(s: SerialSettings): Promise<ByteStream> {
  let mod: typeof SerialPortModule;
  try {
    mod = await import('serialport');
  } catch {
    throw new ModbusIOError(
      'Serial ports need the optional "serialport" package, which is not installed (npm install serialport)',
    );
  }
  return new Promise((resolve, reject) => {
    const port = new mod.SerialPort({ ...s, autoOpen: false });
    port.open((err) =>
      err ? reject(new ModbusIOError(`Cannot open ${s.path}: ${err.message}`)) : resolve(port),
    );
  });
}
