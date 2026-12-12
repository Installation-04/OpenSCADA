import net from 'node:net';
import {
  FC,
  Reassembler,
  linkFrame,
  linkFrameLength,
  parseLinkFrame,
  segments,
} from '../src/dnp3.js';

/**
 * Minimal in-process DNP3 outstation (own implementation: evidence weaker than an independent stack).
 * Static data: BI 0..4, DBI 0..1, BO 0..3, AI 0..4 (float32), CT 0..1, FCT 0, AO 0..3 (float32).
 * Changes of binaries/analogs are queued as class 1 / class 2 events. Index 9 answers NOT_SUPPORTED.
 */
export class Dnp3Sim {
  server!: net.Server;
  port = 0;
  bi = [1, 0, 0, 0, 0];
  dbi = [2, 1];
  bo = [0, 1, 0, 0];
  ai = [0, 12.5, -7, 3, 4];
  aiFlags = [1, 1, 1, 0x21, 0];
  ct = [1000, 0];
  fct = [900];
  ao = [50, 0, 0, 0];
  restart = true;
  /** Splits responses into fragments of at most this many application bytes. */
  maxFragment = 2048;
  /** Commands received, in order: `select|operate|direct crob|ao index value`. */
  commands: string[] = [];
  requests: string[] = [];
  private events: { cls: 1 | 2 | 3; obj: Buffer }[] = [];
  private selected = new Set<string>();
  private sockets = new Set<net.Socket>();
  private conns: ((b: Buffer) => void)[] = [];
  private seq = 0;

  async start(port = 0): Promise<void> {
    this.server = net.createServer((s) => this.serve(s));
    await new Promise<void>((r) => this.server.listen(port, '127.0.0.1', r));
    this.port = (this.server.address() as net.AddressInfo).port;
  }
  async stop(): Promise<void> {
    this.dropAll();
    await new Promise((r) => this.server.close(r));
  }
  dropAll(): void {
    for (const s of this.sockets) s.destroy();
  }

  setAnalog(i: number, v: number, flags = 1): void {
    this.ai[i] = v;
    this.aiFlags[i] = flags;
    const b = Buffer.alloc(3 + 1 + 1 + 1 + 4 + 6);
    // g32v7 (float32 + time), qualifier 0x17 count 1 index i
    b.set([32, 7, 0x17, 1, i, flags]);
    b.writeFloatLE(v, 6);
    b.writeUIntLE(Date.now(), 10, 6);
    this.events.push({ cls: 2, obj: b });
  }
  setBinary(i: number, v: 0 | 1): void {
    this.bi[i] = v;
    const b = Buffer.alloc(5 + 1 + 6);
    b.set([2, 2, 0x17, 1, i, 0x01 | (v ? 0x80 : 0)]);
    b.writeUIntLE(Date.now(), 6, 6);
    this.events.push({ cls: 1, obj: b });
  }
  /** Sends an unsolicited response with a binary event to every connected master. */
  sendUnsolicited(i: number, v: 0 | 1): void {
    this.bi[i] = v;
    const o = Buffer.from([2, 1, 0x17, 1, i, 0x01 | (v ? 0x80 : 0)]);
    const frag = Buffer.concat([Buffer.from([0xf0 | (this.seq++ & 0xf), FC.UNSOLICITED, 0, 0]), o]);
    for (const c of this.conns) c(frag);
  }

  private iin(): Buffer {
    let b0 = this.restart ? 0x80 : 0;
    for (const e of this.events) b0 |= e.cls === 1 ? 0x02 : e.cls === 2 ? 0x04 : 0x08;
    return Buffer.from([b0, 0]);
  }

  private statics(): Buffer[] {
    const range = (g: number, v: number, n: number, one: (i: number) => Buffer) =>
      Buffer.concat([
        Buffer.from([g, v, 0x00, 0, n - 1]),
        ...Array.from({ length: n }, (_, i) => one(i)),
      ]);
    const f32 = (g: number, v: number, vals: number[], flags: number[]) =>
      range(g, v, vals.length, (i) => {
        const b = Buffer.alloc(5);
        b[0] = flags[i] as number;
        b.writeFloatLE(vals[i] as number, 1);
        return b;
      });
    const u32 = (g: number, v: number, vals: number[]) =>
      range(g, v, vals.length, (i) => {
        const b = Buffer.alloc(5);
        b[0] = 1;
        b.writeUInt32LE(vals[i] as number, 1);
        return b;
      });
    const bits = (g: number, vals: number[]) =>
      range(g, 2, vals.length, (i) => Buffer.from([1 | ((vals[i] as number) ? 0x80 : 0)]));
    return [
      bits(1, this.bi),
      range(3, 2, this.dbi.length, (i) => Buffer.from([1 | ((this.dbi[i] as number) << 6)])),
      bits(10, this.bo),
      f32(30, 5, this.ai, this.aiFlags),
      u32(20, 1, this.ct),
      u32(21, 1, this.fct),
      f32(
        40,
        3,
        this.ao,
        this.ao.map(() => 1),
      ),
    ];
  }

  /** Echo of command objects with the status byte set. */
  private command(fn: number, objs: Buffer): Buffer {
    const out: Buffer[] = [];
    let p = 0;
    while (p < objs.length) {
      const g = objs[p] as number;
      const v = objs[p + 1] as number;
      const q = objs[p + 2] as number;
      const hdr = q === 0x17 ? 5 : 7;
      const idx = q === 0x17 ? (objs[p + 4] as number) : objs.readUInt16LE(p + 5);
      let body: number;
      if (g === 12) body = 11;
      else body = ({ 1: 4, 2: 2, 3: 4, 4: 8 } as Record<number, number>)[v]! + 1;
      const echo = Buffer.from(objs.subarray(p, p + hdr + body));
      const name = fn === FC.SELECT ? 'select' : fn === FC.OPERATE ? 'operate' : 'direct';
      let status = 0;
      let value: number;
      if (g === 12) value = echo[hdr] as number;
      else {
        const o = hdr;
        value =
          v === 1
            ? echo.readInt32LE(o)
            : v === 2
              ? echo.readInt16LE(o)
              : v === 3
                ? echo.readFloatLE(o)
                : echo.readDoubleLE(o);
      }
      this.commands.push(`${name} ${g === 12 ? 'crob' : 'ao' + v} ${idx} ${value}`);
      const key = `${g}:${idx}`;
      if (idx === 9) status = 4;
      else if (fn === FC.SELECT) this.selected.add(key);
      else {
        if (fn === FC.OPERATE && !this.selected.delete(key)) status = 2;
        if (!status) this.apply(g, idx, value);
      }
      echo[echo.length - 1] = status;
      out.push(echo);
      p += hdr + body;
    }
    return Buffer.concat(out);
  }
  private apply(g: number, idx: number, value: number): void {
    if (g === 12) {
      const on = (value & 0x0f) !== 4 && (value & 0xc0) !== 0x80;
      this.bo[idx] = on ? 1 : 0;
    } else this.ao[idx] = value;
  }

  private respond(send: (frag: Buffer) => void, seq: number, fn: number, objs: Buffer): void {
    if (fn === FC.READ) {
      const classes = this.readClasses(objs);
      const parts: Buffer[] = [];
      for (const c of [1, 2, 3] as const)
        if (classes.has(c)) {
          for (const e of this.events.filter((x) => x.cls === c)) parts.push(e.obj);
          this.events = this.events.filter((x) => x.cls !== c);
        }
      if (classes.has(0)) parts.push(...this.statics());
      this.fragments(send, seq, parts);
    } else if (fn === FC.WRITE) {
      if (objs[0] === 80) this.restart = false;
      this.fragments(send, seq, []);
    } else if (fn === FC.SELECT || fn === FC.OPERATE || fn === FC.DIRECT_OPERATE) {
      this.fragments(send, seq, [this.command(fn, objs)]);
    } else this.fragments(send, seq, []);
  }

  private readClasses(objs: Buffer): Set<number> {
    const s = new Set<number>();
    for (let p = 0; p + 2 < objs.length; p += 3)
      if (objs[p] === 60) s.add((objs[p + 1] as number) - 1);
    return s;
  }

  private fragments(send: (f: Buffer) => void, seq: number, parts: Buffer[]): void {
    const iin = this.iin();
    const groups: Buffer[][] = [[]];
    let size = 4;
    for (const p of parts) {
      if (size + p.length > this.maxFragment && (groups.at(-1) as Buffer[]).length) {
        groups.push([]);
        size = 4;
      }
      (groups.at(-1) as Buffer[]).push(p);
      size += p.length;
    }
    groups.forEach((g, i) => {
      const fir = i === 0 ? 0x80 : 0;
      const fin = i === groups.length - 1 ? 0x40 : 0;
      const con = fin ? 0 : 0x20;
      send(
        Buffer.concat([
          Buffer.from([fir | fin | con | ((seq + i) & 0x0f), FC.RESPONSE]),
          iin,
          ...g,
        ]),
      );
    });
  }

  private serve(s: net.Socket): void {
    this.sockets.add(s);
    s.on('close', () => this.sockets.delete(s));
    s.on('error', () => {});
    let master = 1;
    let tseq = 0;
    const send = (frag: Buffer) => {
      for (const seg of segments(frag, tseq)) {
        tseq = (tseq + 1) & 0x3f;
        s.write(linkFrame(0x44, master, 10, seg));
      }
    };
    this.conns.push(send);
    s.on('close', () => (this.conns = this.conns.filter((c) => c !== send)));
    const re = new Reassembler();
    let buf = Buffer.alloc(0);
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const n = linkFrameLength(buf);
        if (n === undefined || buf.length < n) return;
        const f = parseLinkFrame(buf.subarray(0, n));
        buf = buf.subarray(n);
        master = f.src;
        const frag = re.push(f.data);
        if (!frag) continue;
        const fn = frag[1] as number;
        this.requests.push(`fc${fn}`);
        if (fn === FC.CONFIRM) continue;
        this.respond(send, (frag[0] as number) & 0x0f, fn, frag.subarray(2));
      }
    });
  }
}
