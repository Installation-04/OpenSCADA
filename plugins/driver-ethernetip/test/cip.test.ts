import { describe, expect, it } from 'vitest';
import {
  decodeTagData,
  encodeTagData,
  multiService,
  parseMultiReply,
  parseReply,
  readTagRequest,
  symbolPath,
  typeField,
  unconnectedSend,
  writeTagRequest,
} from '../src/cip.js';
import { parseAddress } from '../src/driver.js';

describe('symbol path', () => {
  it('encodes names, members and indices with word padding', () => {
    expect(symbolPath('Tag').toString('hex')).toBe('910354616700'); // 91 03 "Tag" pad
    expect(symbolPath('Ab').toString('hex')).toBe('91024162');
    expect(symbolPath('Arr[3]').toString('hex')).toBe('9103417272' + '00' + '2803');
    expect(symbolPath('A.B').toString('hex')).toBe('9101410091' + '0142' + '00');
    expect(symbolPath('Program:Main.X').length % 2).toBe(0);
    expect(symbolPath('T[300]').toString('hex')).toBe('910154' + '00' + '2900' + '2c01');
    expect(symbolPath('T[2,5]').toString('hex')).toBe('910154' + '00' + '2802' + '2805');
  });
  it('rejects invalid names', () => {
    for (const bad of ['', '1abc', 'a b', 'a..b', 'a[', 'x'.repeat(41)])
      expect(() => symbolPath(bad), bad).toThrow();
  });
  it('splits a trailing bit number', () => {
    expect(parseAddress('Count.5')).toEqual({ tag: 'Count', bit: 5 });
    expect(parseAddress('Prog:Main.Arr[2].Flags.12')).toEqual({
      tag: 'Prog:Main.Arr[2].Flags',
      bit: 12,
    });
    expect(parseAddress('Arr[3]')).toEqual({ tag: 'Arr[3]' });
    expect(() => parseAddress('Count.99')).toThrow();
  });
});

describe('messages', () => {
  it('builds Read Tag, Write Tag, Multiple Service and Unconnected Send', () => {
    const p = symbolPath('Dint');
    expect(readTagRequest(p).toString('hex')).toBe('4c039104' + '44696e74' + '0100');
    expect(writeTagRequest(p, typeField('DINT'), encodeTagData('DINT', 1000)).toString('hex')).toBe(
      '4d039104' + '44696e74' + 'c400' + '0100' + 'e8030000',
    );
    const m = multiService([readTagRequest(p), readTagRequest(p)]);
    expect(m.subarray(0, 6).toString('hex')).toBe('0a0220022401');
    expect(m.readUInt16LE(6)).toBe(2);
    expect(m.readUInt16LE(8)).toBe(6); // first offset: after the count and two offsets
    const u = unconnectedSend(readTagRequest(symbolPath('A')), { port: 1, slot: 3 });
    expect(u.subarray(0, 8).toString('hex')).toBe('5202200624010a0e');
    expect(u.subarray(-4).toString('hex')).toBe('01000103');
  });
  it('parses replies and multi-service replies', () => {
    const r = parseReply(Buffer.from('cc000000c4001027000 0'.replace(/ /g, ''), 'hex'));
    expect(r).toMatchObject({ service: 0xcc, status: 0 });
    expect(decodeTagData(r.data)).toMatchObject({ value: 10000, typeKey: 'DINT' });
    const a = Buffer.from('cc000000c3002a00', 'hex');
    const b = Buffer.from('cc000500', 'hex');
    const head = Buffer.alloc(6);
    head.writeUInt16LE(2, 0);
    head.writeUInt16LE(6, 2);
    head.writeUInt16LE(6 + a.length, 4);
    const rs = parseMultiReply(Buffer.concat([head, a, b]), 2);
    expect(rs[0]?.status).toBe(0);
    expect(decodeTagData(rs[0]!.data).value).toBe(42);
    expect(rs[1]?.status).toBe(5);
  });
});

describe('data types', () => {
  it('decodes and encodes every elementary type', () => {
    const cases: Array<[string, number | boolean, number]> = [
      ['BOOL', true, 0xc1],
      ['SINT', -5, 0xc2],
      ['INT', -300, 0xc3],
      ['DINT', -70000, 0xc4],
      ['LINT', -123456789012, 0xc5],
      ['USINT', 200, 0xc6],
      ['UINT', 60000, 0xc7],
      ['UDINT', 4_000_000_000, 0xc8],
      ['ULINT', 123456789012, 0xc9],
      ['REAL', 1.5, 0xca],
      ['LREAL', Math.PI, 0xcb],
    ];
    for (const [key, v, code] of cases) {
      const tf = typeField(key);
      expect(tf.readUInt16LE(0)).toBe(code);
      const d = decodeTagData(Buffer.concat([tf, encodeTagData(key, v)]));
      expect(d.value).toBe(v);
    }
  });
  it('writes BOOL as 0xFF/0x00 and refuses values that do not fit', () => {
    expect([...encodeTagData('BOOL', true)]).toEqual([0xff]);
    expect(() => encodeTagData('SINT', 200)).toThrow(/fit/);
    expect(() => encodeTagData('UINT', -1)).toThrow();
    expect(() => encodeTagData('DINT', Number.NaN)).toThrow();
  });
  it('reads and writes the Logix STRING structure', () => {
    const wire = Buffer.concat([Buffer.from('a002ce0f', 'hex'), encodeTagData('STRING', 'Hello')]);
    expect(wire.length).toBe(4 + 88);
    expect(decodeTagData(wire)).toMatchObject({ value: 'Hello', typeKey: 'STRING' });
    expect(() => encodeTagData('STRING', 'x'.repeat(83))).toThrow(/longer/);
    expect(typeField('STRING').toString('hex')).toBe('a002ce0f');
  });
  it('flags 64-bit integers beyond 2^53', () => {
    const b = Buffer.alloc(10);
    b.writeUInt16LE(0xc5);
    b.writeBigInt64LE(2n ** 60n, 2);
    expect(decodeTagData(b).unsafe).toBe(true);
  });
  it('refuses unknown structures', () => {
    expect(() => decodeTagData(Buffer.from('a0021234' + '00000000', 'hex'))).toThrow(
      /not supported/,
    );
  });
});
