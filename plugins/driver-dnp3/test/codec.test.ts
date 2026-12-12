import { describe, expect, it } from 'vitest';
import {
  CLASS,
  FC,
  Reassembler,
  analogOutput,
  crc16,
  crob,
  linkFrame,
  linkFrameLength,
  parseFragment,
  parseLinkFrame,
  parseObjects,
  request,
  segments,
} from '../src/dnp3.js';

describe('DNP3 link layer', () => {
  it('computes CRC-16/DNP (published check value)', () => {
    expect(crc16(Buffer.from('123456789'))).toBe(0xea82);
  });
  it('builds the IEEE 1815 integrity-poll frame (verified against the independent opendnp3 stack)', () => {
    // read classes 1,2,3,0 from outstation 10, master 1
    const app = request(0, FC.READ, Buffer.concat([CLASS.c1, CLASS.c2, CLASS.c3, CLASS.c0]));
    expect(app.toString('hex')).toBe('c001' + '3c0206' + '3c0306' + '3c0406' + '3c0106');
    const f = linkFrame(0xc4, 10, 1, Buffer.concat([Buffer.from([0xc0]), app]));
    expect(f.subarray(0, 8).toString('hex')).toBe('056414c40a000100');
    expect(parseLinkFrame(f)).toMatchObject({ control: 0xc4, dest: 10, src: 1 });
  });
  it('rejects corrupt frames', () => {
    const f = linkFrame(0xc4, 10, 1, Buffer.from([0xc0, 1, 2, 3]));
    const badHead = Buffer.from(f);
    badHead[4] ^= 1;
    expect(() => parseLinkFrame(badHead)).toThrow(/header CRC/);
    const badData = Buffer.from(f);
    badData[10] ^= 1;
    expect(() => parseLinkFrame(badData)).toThrow(/data CRC/);
    expect(() => parseLinkFrame(Buffer.from('0000000000000000000000', 'hex'))).toThrow(/start/);
  });
  it('frames long user data in 16-byte CRC blocks and measures it', () => {
    const data = Buffer.alloc(250, 7);
    const f = linkFrame(0xc4, 1, 2, data);
    expect(f.length).toBe(10 + 250 + 16 * 2);
    expect(linkFrameLength(f)).toBe(f.length);
    expect(parseLinkFrame(f).data).toEqual(data);
  });
  it('splits and reassembles transport segments', () => {
    const frag = Buffer.from(Array.from({ length: 700 }, (_, i) => i & 0xff));
    const segs = segments(frag, 62);
    expect(segs.length).toBe(3);
    expect(segs[0]![0]).toBe(0x40 | 62);
    expect(segs[1]![0]).toBe(63);
    expect(segs[2]![0]).toBe(0x80 | 0); // wraps at 64
    const r = new Reassembler();
    expect(r.push(segs[0]!)).toBeUndefined();
    expect(r.push(segs[1]!)).toBeUndefined();
    expect(r.push(segs[2]!)).toEqual(frag);
    // a gap restarts reassembly
    const r2 = new Reassembler();
    r2.push(segs[0]!);
    expect(r2.push(segs[2]!)).toBeUndefined();
  });
});

describe('DNP3 objects', () => {
  const resp = (iin: [number, number], objs: string) =>
    Buffer.concat([Buffer.from([0xc0, 0x81, ...iin]), Buffer.from(objs, 'hex')]);

  it('decodes packed binaries, double-bit and 32-bit counters (range qualifier)', () => {
    const f = parseFragment(
      resp(
        [0, 0],
        '010200' +
          '0001' +
          '81' +
          '01' +
          '030200' +
          '0000' +
          '81' +
          '1401000000' +
          '01' +
          'e8030000',
      ),
    );
    expect(f.parsed?.points).toEqual([
      { kind: 'bi', index: 0, value: 1, flags: 1 },
      { kind: 'bi', index: 1, value: 0, flags: 1 },
      { kind: 'dbi', index: 0, value: 2, flags: 1 },
      { kind: 'ct', index: 0, value: 1000, flags: 1 },
    ]);
  });
  it('decodes floats and events with time', () => {
    const f32 = Buffer.alloc(5);
    f32[0] = 1;
    f32.writeFloatLE(12.5, 1);
    const p = parseObjects(Buffer.concat([Buffer.from('1e050001', 'hex'), Buffer.from([1]), f32]));
    expect(p.points).toEqual([{ kind: 'ai', index: 1, value: 12.5, flags: 1 }]);
    const ev = Buffer.alloc(5 + 1 + 4 + 6);
    ev.set([32, 7, 0x17, 1, 3, 0x21]);
    ev.writeFloatLE(-2.5, 6);
    ev.writeUIntLE(1_700_000_000_123, 10, 6);
    expect(parseObjects(ev).points[0]).toMatchObject({
      kind: 'ai',
      index: 3,
      value: -2.5,
      flags: 0x21,
      time: 1_700_000_000_123,
    });
  });
  it('rejects truncated data', () => {
    expect(() => parseObjects(Buffer.from('1e050001', 'hex'))).toThrow(/truncated/);
  });
  it('encodes CROB and analog output blocks', () => {
    expect(crob(4, 0x03).toString('hex')).toBe(
      '0c0117' + '01' + '04' + '03' + '01' + '00000000' + '00000000' + '00',
    );
    expect(crob(300, 0x04).toString('hex').slice(0, 14)).toBe('0c012801002c01');
    expect(analogOutput(1, 3, 1.5).toString('hex')).toBe(
      '2903' + '28' + '0100' + '0100' + '0000c03f' + '00',
    );
    expect(analogOutput(2, 2, -2).toString('hex')).toBe(
      '2902' + '28' + '0100' + '0200' + 'feff' + '00',
    );
  });
});
