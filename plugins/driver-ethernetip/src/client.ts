import net from 'node:net';
import {
  CMD_REGISTER_SESSION,
  CMD_SEND_RR_DATA,
  CMD_UNREGISTER_SESSION,
  CipError,
  cipFromRRData,
  encapsulate,
  parseReply,
  registerSessionData,
  sendRRData,
  unconnectedSend,
  type CipReply,
} from './cip.js';

export interface ClientOptions {
  host: string;
  port: number;
  timeoutMs: number;
  /** Route through the backplane to the controller in `slot` (ControlLogix/CompactLogix); null: talk to the device directly. */
  route: { port: number; slot: number } | null;
}

/**
 * EtherNet/IP explicit-messaging client: registers a session and sends unconnected CIP messages
 * (SendRRData), optionally wrapped in an Unconnected Send to reach a controller in a chassis.
 * One request is in flight at a time.
 */
export class EnipClient {
  private socket: net.Socket | undefined;
  private buf = Buffer.alloc(0);
  private session = 0;
  private waiter:
    { resolve: (b: Buffer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private closedError: Error | undefined;
  private context = 0;

  constructor(private readonly o: ClientOptions) {}

  get connected(): boolean {
    return !!this.socket && !this.closedError && this.session !== 0;
  }

  async connect(): Promise<void> {
    const sock = new net.Socket();
    sock.setNoDelay(true);
    this.socket = sock;
    this.closedError = undefined;
    this.session = 0;
    this.buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d as Buffer]);
      this.pump();
    });
    sock.on('error', (e) => this.fail(e));
    sock.on('close', () => this.fail(new Error('connection closed by the device')));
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
      const r = await this.exchange(encapsulate(CMD_REGISTER_SESSION, 0, registerSessionData()));
      const status = r.readUInt32LE(8);
      if (status !== 0)
        throw new Error(
          `the device refused the session (encapsulation status 0x${status.toString(16)})`,
        );
      this.session = r.readUInt32LE(4);
    } catch (e) {
      this.close();
      throw e;
    }
  }

  close(): void {
    if (this.socket && this.session && !this.closedError) {
      try {
        this.socket.write(encapsulate(CMD_UNREGISTER_SESSION, this.session, Buffer.alloc(0)));
      } catch {
        /* best effort */
      }
    }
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

  private pump(): void {
    while (this.buf.length >= 24) {
      const len = this.buf.readUInt16LE(2);
      if (this.buf.length < 24 + len) return;
      const frame = Buffer.from(this.buf.subarray(0, 24 + len));
      this.buf = this.buf.subarray(24 + len);
      const w = this.waiter;
      this.waiter = undefined;
      if (w) {
        clearTimeout(w.timer);
        w.resolve(frame);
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
          const err = new Error(`timeout waiting for the device (${this.o.timeoutMs} ms)`);
          this.fail(err);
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

  /** Sends one CIP message and returns its reply (a failing Unconnected Send throws). */
  async request(message: Buffer): Promise<CipReply> {
    const cip = this.o.route ? unconnectedSend(message, this.o.route) : message;
    this.context = (this.context + 1) >>> 0;
    const r = await this.exchange(
      encapsulate(CMD_SEND_RR_DATA, this.session, sendRRData(cip), this.context),
    );
    const status = r.readUInt32LE(8);
    if (status !== 0) throw new Error(`encapsulation error 0x${status.toString(16)}`);
    const reply = parseReply(cipFromRRData(r.subarray(24)));
    if (reply.service === 0xd2 && reply.status !== 0)
      throw new CipError(
        'routing to the controller failed (check the slot)',
        reply.status,
        reply.ext,
      );
    return reply;
  }
}
