import { describe, expect, it } from 'vitest';
import { byteLength, decodeValue, encodeValue, parseAddress } from '../src/index.js';

describe('address', () => {
  it('parses data block, flag, input and output addresses', () => {
    expect(parseAddress('DB1.DBX0.3')).toEqual({ area: 'DB', db: 1, size: 'X', byte: 0, bit: 3 });
    expect(parseAddress('db12.dbw40')).toEqual({ area: 'DB', db: 12, size: 'W', byte: 40 });
    expect(parseAddress('DB3.DBD8')).toMatchObject({ db: 3, size: 'D', byte: 8 });
    expect(parseAddress('M0.0')).toEqual({ area: 'M', db: 0, size: 'X', byte: 0, bit: 0 });
    expect(parseAddress('MB10')).toMatchObject({ area: 'M', size: 'B', byte: 10 });
    expect(parseAddress('MW2')).toMatchObject({ size: 'W' });
    expect(parseAddress('QD4')).toMatchObject({ area: 'Q', size: 'D', byte: 4 });
    expect(parseAddress('I0.7')).toMatchObject({ area: 'I', bit: 7 });
    expect(parseAddress('DB1.DBB10:string[20]')).toMatchObject({ size: 'B', stringLen: 20 });
  });
  it('rejects malformed addresses', () => {
    for (const bad of [
      'DB0.DBX0.0',
      'DB1.DBX0',
      'DB1.DBW0.1',
      'X1',
      'DB1.DBW',
      'M0.8',
      'DB1.DBQ0',
      '',
    ])
      expect(() => parseAddress(bad), bad).toThrow();
  });
  it('checks that the address width matches the tag type', () => {
    expect(byteLength(parseAddress('DB1.DBX0.0'), 'bool')).toBe(1);
    expect(byteLength(parseAddress('DB1.DBW0'), 'int16')).toBe(2);
    expect(byteLength(parseAddress('DB1.DBD0'), 'float32')).toBe(4);
    expect(byteLength(parseAddress('DB1.DBD0'), 'float64')).toBe(8);
    expect(byteLength(parseAddress('DB1.DBB0:string[10]'), 'string')).toBe(12);
    expect(() => byteLength(parseAddress('DB1.DBW0'), 'float32')).toThrow(/32-bit/);
    expect(() => byteLength(parseAddress('DB1.DBD0'), 'bool')).toThrow(/bit/);
    expect(() => byteLength(parseAddress('DB1.DBB0'), 'string')).toThrow(/length/);
  });
});

describe('codec (big-endian)', () => {
  it('round-trips every type', () => {
    const cases: Array<[Parameters<typeof encodeValue>[0], number | boolean | string]> = [
      ['bool', true],
      ['int16', -1234],
      ['uint16', 65000],
      ['int32', -2_000_000_000],
      ['uint32', 4_000_000_000],
      ['int64', -9_007_199_254_740_991],
      ['float32', 1.5],
      ['float64', Math.PI],
    ];
    for (const [t, v] of cases) expect(decodeValue(t, encodeValue(t, v))).toBe(v);
    expect(decodeValue('string', encodeValue('string', 'héllo', 20))).toBe('héllo');
  });
  it('matches the S7 byte order', () => {
    expect([...encodeValue('uint16', 0x1234)]).toEqual([0x12, 0x34]);
    expect([...encodeValue('float32', 1)]).toEqual([0x3f, 0x80, 0, 0]);
    expect([...encodeValue('string', 'AB', 5)]).toEqual([5, 2, 0x41, 0x42, 0, 0, 0]);
  });
  it('refuses values that do not fit', () => {
    expect(() => encodeValue('int16', 40000)).toThrow(/fit/);
    expect(() => encodeValue('uint16', -1)).toThrow();
    expect(() => encodeValue('string', 'too long text', 4)).toThrow(/longer/);
    expect(() => encodeValue('float32', Number.NaN)).toThrow();
  });
});
