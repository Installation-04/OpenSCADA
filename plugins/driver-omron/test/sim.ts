import dgram from 'node:dgram';
import net from 'node:net';
import { AREAS, tcpFrame, tcpFrameLength } from '../src/fins.js';

const SIZE = 65536;
/** Areas shorter than the full 16-bit word range. */
const LIMIT = new Map<number, number>([[0x82, 32768]]);
/** word area code for each bit area code */
const BIT_TO_WORD = new Map<number, number>([
  [0x30, 0xb0],
  [0x31, 0xb1],
  [0x32, 0xb2],
  [0x33, 0xb3],
  [0x02, 0x82],
  [0x09, 0x89],
]);
for (let b = 0; b < 16; b++) BIT_TO_WORD.set(0x20 + b, 0xa0 + b);

/** Minimal FINS responder over UDP and FINS/TCP (our own, written from the FINS reference manual). */
export class FinsSim {
  readonly mem = new Map<number, Uint16Array>();
  readonly requests: Buffer[] = [];
  mute = false;
  /** Node number given to FINS/TCP clients and used as PLC node. */
  readonly plcNode = 10;
  private udp = dgram.createSocket('udp4');
  private tcp = net.createServer();
  private sockets = new Set<net.Socket>();
  port = 0;

  constructor() {
    for (const a of Object.values(AREAS)) this.mem.set(a.word, new Uint16Array(SIZE));
    for (let b = 0; b < 16; b++) this.mem.set(0xa0 + b, new Uint16Array(SIZE));
    this.udp.on('message', (m, rinfo) => {
      this.requests.push(Buffer.from(m));
      if (this.mute) return;
      this.udp.send(this.reply(m), rinfo.port, rinfo.address);
    });
    this.tcp.on('connection', (s) => {
      this.sockets.add(s);
      s.on('close', () => this.sockets.delete(s));
      s.on('error', () => undefined);
      let buf = Buffer.alloc(0);
      s.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          const n = tcpFrameLength(buf);
          if (n === undefined || buf.length < n) break;
          const f = buf.subarray(0, n);
          buf = buf.subarray(n);
          const cmd = f.readUInt32BE(8);
          if (cmd === 0) {
            const data = Buffer.alloc(8);
            data.writeUInt32BE(f.readUInt32BE(16) || 20, 0); // client node
            data.writeUInt32BE(this.plcNode, 4);
            s.write(tcpFrame(1, data));
          } else if (cmd === 2) {
            const inner = f.subarray(16);
            this.requests.push(Buffer.from(inner));
            if (!this.mute) s.write(tcpFrame(2, this.reply(inner)));
          }
        }
      });
    });
  }

  /** UDP and TCP share the port number. */
  async start(): Promise<number> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const udp = dgram.createSocket('udp4');
      try {
        await new Promise<void>((res, rej) => {
          udp.once('error', rej);
          udp.bind(0, '127.0.0.1', () => res());
        });
      } catch {
        continue;
      }
      const port = udp.address().port;
      try {
        await new Promise<void>((res, rej) => {
          this.tcp.once('error', rej);
          this.tcp.listen(port, '127.0.0.1', () => res());
        });
      } catch {
        udp.close();
        this.tcp.removeAllListeners('error');
        continue;
      }
      // swap in the bound socket
      this.udp.close();
      this.udp = udp;
      udp.on('message', (m, rinfo) => {
        this.requests.push(Buffer.from(m));
        if (this.mute) return;
        udp.send(this.reply(m), rinfo.port, rinfo.address);
      });
      this.port = port;
      return port;
    }
    throw new Error('no port');
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    this.udp.close();
    await new Promise<void>((r) => this.tcp.close(() => r()));
  }

  dropClients(): void {
    for (const s of this.sockets) s.destroy();
  }

  private answer(f: Buffer, end: number, data: Buffer = Buffer.alloc(0)): Buffer {
    const h = Buffer.alloc(14);
    h[0] = 0xc0;
    h[1] = 0;
    h[2] = 2;
    h[3] = f[6] as number; // destination = source of the request
    h[4] = f[7] as number;
    h[5] = f[8] as number;
    h[6] = f[3] as number;
    h[7] = f[4] as number;
    h[8] = f[5] as number;
    h[9] = f[9] as number; // service id
    f.copy(h, 10, 10, 12);
    h.writeUInt16BE(end, 12);
    return Buffer.concat([h, data]);
  }

  private reply(f: Buffer): Buffer {
    const cmd = f.readUInt16BE(10);
    if (cmd !== 0x0101 && cmd !== 0x0102) return this.answer(f, 0x0401);
    const code = f[12] as number;
    const word = f.readUInt16BE(13);
    const bit = f[15] as number;
    const count = f.readUInt16BE(16);
    const wordCode = BIT_TO_WORD.get(code) ?? code;
    const mem = this.mem.get(wordCode);
    if (!mem) return this.answer(f, 0x1101);
    const limit = LIMIT.get(wordCode) ?? SIZE;
    if (word >= limit) return this.answer(f, 0x1103);
    if (word + count > limit) return this.answer(f, 0x1104);
    if (count < 1) return this.answer(f, 0x1001);
    const isBit = BIT_TO_WORD.has(code);
    if (cmd === 0x0101) {
      if (isBit) return this.answer(f, 0x1101);
      const out = Buffer.alloc(count * 2);
      for (let i = 0; i < count; i++) out.writeUInt16BE(mem[word + i] as number, i * 2);
      return this.answer(f, 0, out);
    }
    const data = f.subarray(18);
    if (isBit) {
      if (data.length !== count) return this.answer(f, 0x1002);
      for (let i = 0; i < count; i++) {
        const b = bit + i;
        const w = word + (b >> 4);
        const mask = 1 << (b & 15);
        mem[w] = data[i] ? (mem[w] as number) | mask : (mem[w] as number) & ~mask;
      }
      return this.answer(f, 0);
    }
    if (data.length !== count * 2) return this.answer(f, 0x1002);
    for (let i = 0; i < count; i++) mem[word + i] = data.readUInt16BE(i * 2);
    return this.answer(f, 0);
  }
}
