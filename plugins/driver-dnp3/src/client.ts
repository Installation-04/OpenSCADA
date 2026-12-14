import net from 'node:net';
import {
  FC,
  LINK_MASTER_UNCONFIRMED,
  LinkError,
  Reassembler,
  confirm,
  linkFrame,
  linkFrameLength,
  parseFragment,
  parseLinkFrame,
  request,
  segments,
  type CommandEcho,
  type Iin,
  type ParsedResponse,
  type Point,
} from './dnp3.js';

export interface Dnp3ClientOptions {
  host: string;
  port: number;
  masterAddress: number;
  outstationAddress: number;
  /** Per-request timeout. */
  timeoutMs: number;
  connectTimeoutMs: number;
}

export interface Response {
  iin: Iin;
  points: Point[];
  commands: CommandEcho[];
}

/** DNP3 master over TCP: one request in flight, multi-fragment responses, confirms, unsolicited data. */
export class Dnp3Client {
  private socket: net.Socket | undefined;
  private buf = Buffer.alloc(0);
  private readonly asm = new Reassembler();
  private seq = 0;
  private transportSeq = 0;
  private closedError: Error | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private waiter:
    | {
        /** Sequence expected on the next response fragment (first = the request's). */
        seq: number;
        acc: Response | undefined;
        resolve: (r: Response) => void;
        reject: (e: Error) => void;
        timer: NodeJS.Timeout;
      }
    | undefined;
  onUnsolicited: ((r: ParsedResponse) => void) | undefined;
  onClose: ((e: Error | undefined) => void) | undefined;
  framesSent = 0;
  framesReceived = 0;

  constructor(private readonly o: Dnp3ClientOptions) {}

  get connected(): boolean {
    return !!this.socket && !this.closedError;
  }

  async connect(): Promise<void> {
    const sock = new net.Socket();
    sock.setNoDelay(true);
    this.socket = sock;
    this.closedError = undefined;
    sock.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d as Buffer]);
      try {
        this.pump();
      } catch (e) {
        this.fail(e as Error);
        sock.destroy();
      }
    });
    sock.on('error', (e) => this.fail(e));
    sock.on('close', () => this.fail(new Error('connection closed by the outstation')));
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(
        () => reject(new Error(`connect timeout to ${this.o.host}:${this.o.port}`)),
        this.o.connectTimeoutMs,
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
    const first = !this.closedError;
    this.closedError ??= e;
    if (this.waiter) {
      clearTimeout(this.waiter.timer);
      this.waiter.reject(e);
      this.waiter = undefined;
    }
    if (first && e.message !== 'closed') this.onClose?.(e);
  }

  private pump(): void {
    for (;;) {
      // resynchronise on the start bytes
      const start = this.buf.indexOf(Buffer.from([0x05, 0x64]));
      if (start < 0) {
        this.buf = this.buf.subarray(Math.max(0, this.buf.length - 1));
        return;
      }
      if (start > 0) this.buf = this.buf.subarray(start);
      const n = linkFrameLength(this.buf);
      if (n === undefined || this.buf.length < n) return;
      const frame = Buffer.from(this.buf.subarray(0, n));
      this.buf = this.buf.subarray(n);
      let lf;
      try {
        lf = parseLinkFrame(frame);
      } catch (e) {
        if (e instanceof LinkError) continue; // corrupted frame: drop it
        throw e;
      }
      this.framesReceived++;
      this.onLink(lf.control, lf.dest, lf.src, lf.data);
    }
  }

  private onLink(control: number, dest: number, src: number, data: Buffer): void {
    if (dest !== this.o.masterAddress || src !== this.o.outstationAddress) return;
    const fn = control & 0x0f;
    const prm = (control & 0x40) !== 0;
    if (!prm) return; // secondary frames (ACK, link status) carry no user data
    if (fn === 3) this.sendLink(0x80); // confirmed user data: link ACK
    if ((fn !== 3 && fn !== 4) || data.length === 0) return;
    const fragment = this.asm.push(data);
    if (fragment) this.onFragment(fragment);
  }

  private onFragment(raw: Buffer): void {
    let f;
    try {
      f = parseFragment(raw);
    } catch (e) {
      this.waiter?.reject(e as Error);
      if (this.waiter) {
        clearTimeout(this.waiter.timer);
        this.waiter = undefined;
      }
      return;
    }
    if (f.fn === FC.UNSOLICITED && f.parsed) {
      if (f.con) this.sendApp(confirm(f.seq, true));
      this.onUnsolicited?.(f.parsed);
      return;
    }
    if (f.fn !== FC.RESPONSE || !f.parsed) return;
    const w = this.waiter;
    if (!w || f.seq !== w.seq) return;
    w.seq = (w.seq + 1) & 0x0f;
    if (f.con) this.sendApp(confirm(f.seq));
    const acc = w.acc ?? { iin: f.parsed.iin, points: [], commands: [] };
    acc.iin = f.parsed.iin;
    acc.points.push(...f.parsed.points);
    acc.commands.push(...f.parsed.commands);
    w.acc = acc;
    if (f.fin) {
      clearTimeout(w.timer);
      this.waiter = undefined;
      w.resolve(acc);
    }
  }

  private sendLink(control: number, data?: Buffer): void {
    this.socket?.write(
      linkFrame(control, this.o.outstationAddress, this.o.masterAddress, data ?? Buffer.alloc(0)),
    );
    this.framesSent++;
  }

  private sendApp(fragment: Buffer): void {
    for (const seg of segments(fragment, this.transportSeq))
      this.sendLink(LINK_MASTER_UNCONFIRMED, seg);
    this.transportSeq = (this.transportSeq + Math.ceil(Math.max(1, fragment.length) / 249)) & 0x3f;
  }

  /** Sends one request and waits for its (possibly multi-fragment) response. Not serialised: use `exclusive`. */
  private raw(fn: number, objects: Buffer, timeoutMs: number): Promise<Response> {
    if (!this.connected) return Promise.reject(this.closedError ?? new Error('not connected'));
    const seq = this.seq;
    this.seq = (this.seq + 1) & 0x0f;
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = undefined;
        const e = new Error(`no response from the outstation within ${timeoutMs} ms`);
        this.fail(e);
        this.socket?.destroy();
        reject(e);
      }, timeoutMs);
      this.waiter = { seq, acc: undefined, resolve, reject, timer };
      this.sendApp(request(seq, fn, objects));
    });
  }

  /** Runs `fn` with exclusive use of the link; `send` issues requests inside it (select then operate). */
  exclusive<T>(
    fn: (send: (fn: number, objects: Buffer) => Promise<Response>) => Promise<T>,
    timeoutMs = this.o.timeoutMs,
  ): Promise<T> {
    const run = () => fn((f, o) => this.raw(f, o, timeoutMs));
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }

  request(fn: number, objects: Buffer, timeoutMs = this.o.timeoutMs): Promise<Response> {
    return this.exclusive((send) => send(fn, objects), timeoutMs);
  }
}
