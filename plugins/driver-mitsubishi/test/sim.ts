import net from 'node:net';
import { DEVICES, frameLength } from '../src/mc.js';

/** Minimal MELSEC 3E-binary responder (our own, written from the protocol manual). */
export class McSim {
  readonly words = new Map<string, Uint16Array>();
  readonly bits = new Map<string, Uint8Array>();
  readonly requests: Buffer[] = [];
  /** Highest valid device number + 1 per device (default 10000). */
  limit = 10000;
  /** When set, the next replies are swallowed (to test timeouts). */
  mute = false;
  private server = net.createServer();
  private sockets = new Set<net.Socket>();
  port = 0;

  constructor(readonly series: 'q' | 'iqr' = 'q') {
    for (const [name, info] of Object.entries(DEVICES))
      if (info.bit) this.bits.set(name, new Uint8Array(this.limit));
      else this.words.set(name, new Uint16Array(this.limit));
    this.server.on('connection', (s) => {
      this.sockets.add(s);
      s.on('close', () => this.sockets.delete(s));
      s.on('error', () => undefined);
      let buf = Buffer.alloc(0);
      s.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          const n = frameLength(buf);
          if (n === undefined || buf.length < n) break;
          const f = buf.subarray(0, n);
          buf = buf.subarray(n);
          this.requests.push(Buffer.from(f));
          if (!this.mute) s.write(this.reply(f));
        }
      });
    });
  }

  async start(): Promise<number> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.port = (this.server.address() as net.AddressInfo).port;
    return this.port;
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  dropClients(): void {
    for (const s of this.sockets) s.destroy();
  }

  private answer(f: Buffer, end: number, data: Buffer = Buffer.alloc(0)): Buffer {
    const h = Buffer.alloc(11);
    h.writeUInt16BE(0xd000, 0);
    f.copy(h, 2, 2, 7); // network, pc, module io, station
    h.writeUInt16LE(2 + data.length, 7);
    h.writeUInt16LE(end, 9);
    return Buffer.concat([h, data]);
  }

  private reply(f: Buffer): Buffer {
    const cmd = f.readUInt16LE(11);
    const sub = f.readUInt16LE(13);
    const iqr = (sub & 2) !== 0;
    if ((iqr ? 'iqr' : 'q') !== this.series) return this.answer(f, 0xc059);
    if (cmd !== 0x0401 && cmd !== 0x1401) return this.answer(f, 0xc059);
    let o = 15;
    const num = iqr ? f.readUInt32LE(o) : f.readUIntLE(o, 3);
    o += iqr ? 4 : 3;
    const code = iqr ? f.readUInt16LE(o) : f[o];
    o += iqr ? 2 : 1;
    const points = f.readUInt16LE(o);
    o += 2;
    const name = Object.keys(DEVICES).find((n) => DEVICES[n]?.code === code);
    if (!name) return this.answer(f, 0xc051);
    const bit = (sub & 1) !== 0;
    if (bit !== (DEVICES[name]?.bit ?? false)) return this.answer(f, 0xc05b);
    if (num + points > this.limit) return this.answer(f, 0xc056);
    if (points < 1 || points > (bit ? 7168 : 960)) return this.answer(f, 0xc051);
    if (cmd === 0x0401) {
      if (bit) {
        const m = this.bits.get(name) as Uint8Array;
        const out = Buffer.alloc(Math.ceil(points / 2));
        for (let i = 0; i < points; i++)
          if (m[num + i]) out[i >> 1] = (out[i >> 1] as number) | (i % 2 === 0 ? 0x10 : 0x01);
        return this.answer(f, 0, out);
      }
      const m = this.words.get(name) as Uint16Array;
      const out = Buffer.alloc(points * 2);
      for (let i = 0; i < points; i++) out.writeUInt16LE(m[num + i] as number, i * 2);
      return this.answer(f, 0, out);
    }
    if (bit) {
      const m = this.bits.get(name) as Uint8Array;
      if (f.length - o !== Math.ceil(points / 2)) return this.answer(f, 0xc061);
      for (let i = 0; i < points; i++) {
        const v = f[o + (i >> 1)] as number;
        m[num + i] = (i % 2 === 0 ? v & 0x10 : v & 0x01) ? 1 : 0;
      }
    } else {
      const m = this.words.get(name) as Uint16Array;
      if (f.length - o !== points * 2) return this.answer(f, 0xc061);
      for (let i = 0; i < points; i++) m[num + i] = f.readUInt16LE(o + i * 2);
    }
    return this.answer(f, 0);
  }
}
