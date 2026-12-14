import dgram from 'node:dgram';
import net from 'node:net';
import {
  TCP_ERROR,
  TCP_FRAME,
  TCP_NODE_REPLY,
  TCP_NODE_REQUEST,
  parseReply,
  tcpFrame,
  tcpFrameLength,
  type FinsReply,
  type FinsRoute,
} from './fins.js';

export interface FinsClientOptions {
  host: string;
  port: number;
  transport: 'udp' | 'tcp';
  timeoutMs: number;
  /** UDP only: how many times a request is sent again when no reply arrives. */
  retries: number;
  /** Destination / source node (UDP); for TCP the PLC assigns them unless given. */
  destNode: number | undefined;
  sourceNode: number | undefined;
  destNetwork: number;
  destUnit: number;
}

type Build = (route: FinsRoute, sid: number) => Buffer;

/** FINS client over UDP or TCP; one request in flight at a time, replies matched by service id. */
export class FinsClient {
  private udp: dgram.Socket | undefined;
  private tcp: net.Socket | undefined;
  private buf = Buffer.alloc(0);
  private route: FinsRoute;
  private sid = 0;
  private waiter:
    { sid: number; resolve: (r: FinsReply) => void; reject: (e: Error) => void } | undefined;
  private tcpWaiter: { resolve: (b: Buffer) => void; reject: (e: Error) => void } | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private closedError: Error | undefined;
  private open = false;

  constructor(private readonly o: FinsClientOptions) {
    this.route = {
      dna: o.destNetwork,
      da1: o.destNode ?? 0,
      da2: o.destUnit,
      sna: 0,
      sa1: o.sourceNode ?? 0,
      sa2: 0,
    };
  }

  get connected(): boolean {
    return this.open && !this.closedError;
  }

  async connect(): Promise<void> {
    this.closedError = undefined;
    this.buf = Buffer.alloc(0);
    try {
      if (this.o.transport === 'udp') await this.connectUdp();
      else await this.connectTcp();
      this.open = true;
    } catch (e) {
      this.close();
      throw e;
    }
  }

  private async connectUdp(): Promise<void> {
    const s = dgram.createSocket('udp4');
    this.udp = s;
    s.on('message', (m) => {
      try {
        const r = parseReply(m);
        if (this.waiter && r.sid === this.waiter.sid) {
          const w = this.waiter;
          this.waiter = undefined;
          w.resolve(r);
        }
      } catch {
        /* ignore stray datagrams */
      }
    });
    s.on('error', (e) => this.fail(e));
    await new Promise<void>((res, rej) => {
      s.once('error', rej);
      s.connect(this.o.port, this.o.host, () => {
        s.off('error', rej);
        res();
      });
    });
  }

  private async connectTcp(): Promise<void> {
    const sock = new net.Socket();
    sock.setNoDelay(true);
    this.tcp = sock;
    sock.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d as Buffer]);
      try {
        this.pumpTcp();
      } catch (e) {
        this.fail(e as Error);
      }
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
    // node address exchange: ask for an automatic client node (0)
    const hello = Buffer.alloc(4);
    hello.writeUInt32BE(this.o.sourceNode ?? 0, 0);
    const reply = await this.tcpExchange(tcpFrame(TCP_NODE_REQUEST, hello), TCP_NODE_REPLY);
    if (reply.length < 8) throw new Error('short FINS/TCP node address reply');
    this.route.sa1 = this.o.sourceNode ?? reply.readUInt32BE(0);
    this.route.da1 = this.o.destNode ?? reply.readUInt32BE(4);
  }

  private pumpTcp(): void {
    for (;;) {
      const n = tcpFrameLength(this.buf);
      if (n === undefined || this.buf.length < n) return;
      const frame = Buffer.from(this.buf.subarray(0, n));
      this.buf = this.buf.subarray(n);
      const w = this.tcpWaiter;
      if (!w) continue;
      this.tcpWaiter = undefined;
      const command = frame.readUInt32BE(8);
      const err = frame.readUInt32BE(12);
      if (command === TCP_ERROR || err !== 0)
        w.reject(new Error(`FINS/TCP error 0x${err.toString(16)}`));
      else w.resolve(frame);
    }
  }

  private tcpExchange(frame: Buffer, expect: number): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => {
        const e = new Error(`no reply from the PLC within ${this.o.timeoutMs} ms`);
        this.fail(e);
        this.tcp?.destroy();
      }, this.o.timeoutMs);
      this.tcpWaiter = {
        resolve: (f) => {
          clearTimeout(timer);
          if (f.readUInt32BE(8) !== expect) reject(new Error('unexpected FINS/TCP command'));
          else resolve(f.subarray(16));
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      this.tcp?.write(frame, (e) => e && reject(e));
    });
  }

  close(): void {
    this.fail(new Error('closed'));
    this.open = false;
    try {
      this.udp?.close();
    } catch {
      /* already closed */
    }
    this.udp = undefined;
    this.tcp?.destroy();
    this.tcp = undefined;
  }

  private fail(e: Error): void {
    this.closedError ??= e;
    this.waiter?.reject(e);
    this.waiter = undefined;
    this.tcpWaiter?.reject(e);
    this.tcpWaiter = undefined;
  }

  /** Builds the frame with the client's route and a fresh service id, sends it and returns the reply. */
  request(build: Build): Promise<FinsReply> {
    const run = async (): Promise<FinsReply> => {
      if (!this.connected) throw this.closedError ?? new Error('not connected');
      const attempts = this.o.transport === 'udp' ? this.o.retries + 1 : 1;
      let last: Error | undefined;
      for (let a = 0; a < attempts; a++) {
        this.sid = (this.sid % 255) + 1;
        const frame = build(this.route, this.sid);
        try {
          return this.o.transport === 'udp' ? await this.sendUdp(frame) : await this.sendTcp(frame);
        } catch (e) {
          last = e as Error;
          if (this.closedError || this.o.transport !== 'udp') break;
        }
      }
      throw last ?? new Error('request failed');
    };
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }

  private sendUdp(frame: Buffer): Promise<FinsReply> {
    return new Promise<FinsReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = undefined;
        reject(new Error(`no reply from the PLC within ${this.o.timeoutMs} ms`));
      }, this.o.timeoutMs);
      this.waiter = {
        sid: frame[9] as number,
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      this.udp?.send(frame, (e) => {
        if (e) {
          clearTimeout(timer);
          reject(e);
        }
      });
    });
  }

  private async sendTcp(frame: Buffer): Promise<FinsReply> {
    const data = await this.tcpExchange(tcpFrame(TCP_FRAME, frame), TCP_FRAME);
    return parseReply(data);
  }
}
