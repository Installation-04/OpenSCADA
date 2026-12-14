import net from 'node:net';
import { frameLength, parseReply, type McReply } from './mc.js';

export interface McClientOptions {
  host: string;
  port: number;
  timeoutMs: number;
}

/** MC protocol over TCP: one request in flight at a time, replies matched by order. */
export class McClient {
  private socket: net.Socket | undefined;
  private buf = Buffer.alloc(0);
  private waiter:
    { resolve: (b: Buffer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private closedError: Error | undefined;

  constructor(private readonly o: McClientOptions) {}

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
    }).catch((e: Error) => {
      this.close();
      throw e;
    });
  }

  close(): void {
    this.fail(new Error('closed'));
    this.socket?.destroy();
    this.socket = undefined;
  }

  private fail(e: Error): void {
    this.closedError ??= e;
    if (this.waiter) {
      clearTimeout(this.waiter.timer);
      this.waiter.reject(e);
      this.waiter = undefined;
    }
  }

  private pump(): void {
    const len = frameLength(this.buf);
    if (len === undefined || this.buf.length < len) return;
    const frame = this.buf.subarray(0, len);
    this.buf = this.buf.subarray(len);
    if (this.waiter) {
      clearTimeout(this.waiter.timer);
      const w = this.waiter;
      this.waiter = undefined;
      w.resolve(Buffer.from(frame));
    }
    this.pump();
  }

  /** Sends a request frame and returns the parsed reply (end code and data). */
  request(frame: Buffer): Promise<McReply> {
    const run = async (): Promise<McReply> => {
      if (!this.socket || this.closedError) throw this.closedError ?? new Error('not connected');
      const sock = this.socket;
      const reply = new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => {
          // a late reply would be matched to the next request: drop the link, the core reconnects
          const e = new Error(`no reply from the PLC within ${this.o.timeoutMs} ms`);
          this.fail(e);
          sock.destroy();
        }, this.o.timeoutMs);
        this.waiter = { resolve, reject, timer };
      });
      sock.write(frame);
      return parseReply(await reply);
    };
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }
}
