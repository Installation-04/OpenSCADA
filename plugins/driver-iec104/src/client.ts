import net from 'node:net';
import {
  ApduParser,
  COT,
  SEQ_MODULO,
  TYPE,
  buildAsdu,
  encodeI,
  encodeS,
  encodeU,
  parseAsdu,
  type Apdu,
  type ParsedAsdu,
  type UFunction,
} from './apdu.js';

export interface ClientOptions {
  host: string;
  port: number;
  originator: number;
  /** t0: time to establish the connection and receive STARTDT confirmation. */
  t0Ms: number;
  /** t1: time to receive an acknowledgement of a sent frame or a test confirmation. */
  t1Ms: number;
  /** t2: time before an unacknowledged received frame is acknowledged (t2 < t1). */
  t2Ms: number;
  /** t3: idle time before a test frame is sent (t3 > t1). */
  t3Ms: number;
  /** k: most unacknowledged I-frames we send. */
  k: number;
  /** w: acknowledge after this many received I-frames. */
  w: number;
  localTime: boolean;
}

interface Pending {
  until: 'con' | 'term';
  resolve(): void;
  reject(e: Error): void;
  timer: NodeJS.Timeout;
}

const CAUSE_ERRORS: Record<number, string> = {
  [COT.unknownType]: 'unknown type identification',
  [COT.unknownCause]: 'unknown cause of transmission',
  [COT.unknownCa]: 'unknown common address',
  [COT.unknownIoa]: 'unknown information object address',
};

/** IEC 60870-5-104 controlling station: one TCP connection, STARTDT, sequence numbers, t1/t2/t3. */
export class Iec104Client {
  onAsdu: (a: ParsedAsdu) => void = () => {};
  onClose: (err?: Error) => void = () => {};
  connected = false;
  iSent = 0;
  iReceived = 0;

  private sock: net.Socket | undefined;
  private parser = new ApduParser();
  private vs = 0;
  private vr = 0;
  private unacked: number[] = [];
  private ackPending = 0;
  private t1: NodeJS.Timeout | undefined;
  private t2: NodeJS.Timeout | undefined;
  private t3: NodeJS.Timeout | undefined;
  private startWaiter: { resolve(): void; reject(e: Error): void } | undefined;
  private pending = new Map<string, Pending>();
  private closed = false;

  constructor(private readonly o: ClientOptions) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: this.o.host, port: this.o.port });
      this.sock = sock;
      sock.setNoDelay(true);
      const t0 = setTimeout(
        () => this.fail(new Error(`connection to ${this.o.host}:${this.o.port} timed out (t0)`)),
        this.o.t0Ms,
      );
      this.startWaiter = {
        resolve: () => {
          clearTimeout(t0);
          this.connected = true;
          this.armT3();
          resolve();
        },
        reject: (e) => {
          clearTimeout(t0);
          reject(e);
        },
      };
      sock.on('connect', () => this.send(encodeU('STARTDT_ACT')));
      sock.on('data', (d: Buffer) => this.receive(d));
      sock.on('error', (e) => this.fail(e));
      sock.on('close', () => this.fail(new Error('connection closed by the peer')));
    });
  }

  /** Closes the link; `onClose` is not called for a close the caller asked for. */
  close(): void {
    this.closed = true;
    this.shutdown(new Error('closed'));
  }

  private fail(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    const waiter = this.startWaiter;
    this.startWaiter = undefined;
    this.shutdown(err);
    if (waiter) waiter.reject(err);
    else this.onClose(err);
  }

  private shutdown(err: Error): void {
    this.connected = false;
    for (const t of [this.t1, this.t2, this.t3]) if (t) clearTimeout(t);
    this.t1 = this.t2 = this.t3 = undefined;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    this.sock?.destroy();
    this.sock = undefined;
  }

  private send(frame: Uint8Array): void {
    if (!this.sock || this.sock.destroyed) throw new Error('not connected');
    this.sock.write(frame);
  }

  // --- receiving -------------------------------------------------------------------------

  private receive(chunk: Buffer): void {
    let frames: Apdu[];
    try {
      frames = this.parser.push(chunk);
    } catch (e) {
      this.fail(e as Error);
      return;
    }
    for (const f of frames) {
      if (this.closed) return;
      this.armT3();
      try {
        this.handle(f);
      } catch (e) {
        this.fail(e as Error);
        return;
      }
    }
  }

  private handle(f: Apdu): void {
    if (f.kind === 'U') return this.handleU(f.fn);
    this.acknowledge(f.nr);
    if (f.kind === 'S') return;
    if (f.ns !== this.vr)
      throw new Error(`I-frame out of sequence (got ${f.ns}, expected ${this.vr})`);
    this.vr = (this.vr + 1) % SEQ_MODULO;
    this.iReceived++;
    this.ackPending++;
    if (this.ackPending >= this.o.w) this.sendS();
    else if (!this.t2) this.t2 = setTimeout(() => this.sendS(), this.o.t2Ms);
    let asdu: ParsedAsdu;
    try {
      asdu = parseAsdu(f.asdu, this.o.localTime);
    } catch {
      return; // a malformed ASDU is ignored; the link stays up
    }
    this.dispatch(asdu);
  }

  private handleU(fn: UFunction): void {
    if (fn === 'STARTDT_CON') {
      const w = this.startWaiter;
      this.startWaiter = undefined;
      w?.resolve();
    } else if (fn === 'TESTFR_ACT') this.send(encodeU('TESTFR_CON'));
    else if (fn === 'TESTFR_CON') {
      if (this.t1) clearTimeout(this.t1);
      this.t1 = undefined;
      if (this.unacked.length) this.armT1();
    }
  }

  private sendS(): void {
    if (this.t2) clearTimeout(this.t2);
    this.t2 = undefined;
    this.ackPending = 0;
    if (this.connected || this.startWaiter) this.send(encodeS(this.vr));
  }

  /** The peer acknowledges every frame before `nr`. */
  private acknowledge(nr: number): void {
    const first = this.unacked[0];
    if (first === undefined) return;
    const count = (nr - first + SEQ_MODULO) % SEQ_MODULO;
    if (count > this.unacked.length) throw new Error(`invalid acknowledgement N(R)=${nr}`);
    this.unacked.splice(0, count);
    if (this.t1) clearTimeout(this.t1);
    this.t1 = undefined;
    if (this.unacked.length) this.armT1();
  }

  // --- timers ----------------------------------------------------------------------------

  private armT1(): void {
    if (this.t1) return;
    this.t1 = setTimeout(
      () => this.fail(new Error('no acknowledgement from the peer (t1)')),
      this.o.t1Ms,
    );
  }

  private armT3(): void {
    if (this.t3) clearTimeout(this.t3);
    this.t3 = setTimeout(() => {
      if (!this.connected) return;
      try {
        this.send(encodeU('TESTFR_ACT'));
        this.armT1();
      } catch (e) {
        this.fail(e as Error);
      }
    }, this.o.t3Ms);
  }

  // --- sending ---------------------------------------------------------------------------

  private sendI(asdu: Uint8Array): void {
    if (!this.connected) throw new Error('not connected');
    if (this.unacked.length >= this.o.k)
      throw new Error('send window full (k unacknowledged frames)');
    this.send(encodeI(this.vs, this.vr, asdu));
    this.unacked.push(this.vs);
    this.vs = (this.vs + 1) % SEQ_MODULO;
    this.iSent++;
    // our frame carries N(R): nothing is left to acknowledge
    this.ackPending = 0;
    if (this.t2) clearTimeout(this.t2);
    this.t2 = undefined;
    this.armT1();
  }

  private dispatch(a: ParsedAsdu): void {
    const h = a.header;
    const key = `${h.ca}:${h.type}:${a.firstIoa}`;
    const p = this.pending.get(key);
    if (p) {
      const fail = (msg: string) => {
        clearTimeout(p.timer);
        this.pending.delete(key);
        p.reject(new Error(msg));
      };
      if (CAUSE_ERRORS[h.cause]) fail(`refused: ${CAUSE_ERRORS[h.cause]}`);
      else if (h.cause === COT.activationCon && h.negative)
        fail('refused by the outstation (negative confirmation)');
      else if (h.cause === COT.activationCon && p.until === 'con') {
        clearTimeout(p.timer);
        this.pending.delete(key);
        p.resolve();
      } else if (h.cause === COT.activationTerm) {
        clearTimeout(p.timer);
        this.pending.delete(key);
        if (h.negative) p.reject(new Error('refused by the outstation (negative termination)'));
        else p.resolve();
      }
      return;
    }
    this.onAsdu(a);
  }

  /** Sends one activation ASDU and waits for its confirmation (or termination). */
  request(
    type: number,
    ca: number,
    ioa: number,
    element: Uint8Array,
    until: 'con' | 'term',
    timeoutMs: number,
  ): Promise<void> {
    const key = `${ca}:${type}:${ioa}`;
    return new Promise((resolve, reject) => {
      if (this.pending.has(key)) {
        reject(new Error('a request for the same object is already waiting'));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(
          new Error(
            `no ${until === 'con' ? 'confirmation' : 'termination'} within ${timeoutMs} ms`,
          ),
        );
      }, timeoutMs);
      this.pending.set(key, { until, resolve, reject, timer });
      try {
        this.sendI(buildAsdu(type, COT.activation, this.o.originator, ca, ioa, element));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(key);
        reject(e as Error);
      }
    });
  }

  /** Station interrogation (C_IC_NA_1, QOI 20): resolves when the outstation terminates it. */
  interrogate(ca: number, timeoutMs: number): Promise<void> {
    return this.request(TYPE.C_IC_NA_1, ca, 0, Uint8Array.of(20), 'term', timeoutMs);
  }
}
