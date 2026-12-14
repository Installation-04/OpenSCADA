import dgram from 'node:dgram';
import {
  BacnetError,
  abortText,
  confirmedRequest,
  errorText,
  parseDatagram,
  type Apdu,
} from './bacnet.js';

export interface BacnetClientOptions {
  host: string;
  port: number;
  /** Local UDP port; 0 = any. BACnet devices answer to the source address of the request. */
  localPort: number;
  timeoutMs: number;
  retries: number;
}

/** Confirmed-request client: one request in flight, invoke ids 0..255, retries on timeout. */
export class BacnetClient {
  private sock: dgram.Socket | undefined;
  private invoke = 0;
  private waiter:
    { invokeId: number; resolve: (a: Apdu) => void; reject: (e: Error) => void } | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private closedError: Error | undefined;
  private open = false;

  constructor(private readonly o: BacnetClientOptions) {}

  get connected(): boolean {
    return this.open && !this.closedError;
  }

  async connect(): Promise<void> {
    this.closedError = undefined;
    const s = dgram.createSocket('udp4');
    this.sock = s;
    s.on('message', (m, rinfo) => {
      if (rinfo.address !== this.o.host && !this.sameHost(rinfo.address)) return;
      let apdu: Apdu | undefined;
      try {
        apdu = parseDatagram(m);
      } catch {
        return;
      }
      if (apdu && this.waiter && apdu.invokeId === this.waiter.invokeId && apdu.kind !== 'other') {
        const w = this.waiter;
        this.waiter = undefined;
        w.resolve(apdu);
      }
    });
    s.on('error', (e) => {
      this.closedError ??= e;
      this.waiter?.reject(e);
      this.waiter = undefined;
    });
    await new Promise<void>((res, rej) => {
      s.once('error', rej);
      s.bind(this.o.localPort, () => {
        s.off('error', rej);
        res();
      });
    });
    this.open = true;
  }

  private sameHost(addr: string): boolean {
    return (this.o.host === 'localhost' && addr === '127.0.0.1') || this.o.host === addr;
  }

  close(): void {
    this.closedError ??= new Error('closed');
    this.waiter?.reject(this.closedError);
    this.waiter = undefined;
    this.open = false;
    try {
      this.sock?.close();
    } catch {
      /* already closed */
    }
    this.sock = undefined;
  }

  /**
   * Sends a confirmed request and returns the ACK. Error, Reject and Abort PDUs become BacnetError;
   * a missing answer (after the retries) is a plain Error, which tells the core the link is down.
   */
  request(service: number, body: Buffer): Promise<Apdu> {
    const run = async (): Promise<Apdu> => {
      if (!this.connected || !this.sock) throw this.closedError ?? new Error('not connected');
      let last: Error | undefined;
      for (let attempt = 0; attempt <= this.o.retries; attempt++) {
        const id = this.invoke;
        this.invoke = (this.invoke + 1) & 0xff;
        try {
          const a = await this.send(id, confirmedRequest(id, service, body));
          if (a.kind === 'error')
            throw new BacnetError(
              errorText(a.errorClass ?? -1, a.errorCode ?? -1),
              a.errorClass,
              a.errorCode,
            );
          if (a.kind === 'reject')
            throw new BacnetError(`BACnet reject: reason ${a.reason}`, -2, a.reason);
          if (a.kind === 'abort')
            throw new BacnetError(abortText(a.reason ?? -1), undefined, undefined, a.reason);
          if (a.segmented) throw new BacnetError('segmented BACnet response (not supported)');
          return a;
        } catch (e) {
          if (e instanceof BacnetError) throw e;
          last = e as Error;
          if (this.closedError) break;
        }
      }
      throw last ?? new Error('request failed');
    };
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }

  private send(invokeId: number, frame: Buffer): Promise<Apdu> {
    return new Promise<Apdu>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = undefined;
        reject(new Error(`no reply from the BACnet device within ${this.o.timeoutMs} ms`));
      }, this.o.timeoutMs);
      this.waiter = {
        invokeId,
        resolve: (a) => {
          clearTimeout(timer);
          resolve(a);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      this.sock?.send(frame, this.o.port, this.o.host, (e) => {
        if (e) {
          clearTimeout(timer);
          reject(e);
        }
      });
    });
  }
}
