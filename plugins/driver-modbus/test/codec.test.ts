import { describe, expect, it } from 'vitest';
import {
  BYTE_ORDERS,
  crc16,
  decodeRegisters,
  encodeRegisters,
  parseAddress,
  rtuFrame,
  rtuResponseLength,
  span,
  type ByteOrder,
} from '../src/index.js';

describe('CRC-16/MODBUS (published examples)', () => {
  it('matches known frames', () => {
    // Modbus over Serial Line guide: 02 07 → CRC 0x1241 (sent 41 12)
    expect(crc16(Buffer.from([0x02, 0x07]))).toBe(0x1241);
    // Wikipedia: read 3 registers from 0x006B of unit 0x11 → 11 03 00 6B 00 03 76 87
    expect(rtuFrame(0x11, Buffer.from([0x03, 0x00, 0x6b, 0x00, 0x03])).toString('hex')).toBe(
      '1103006b00037687',
    );
    // ... and its response 11 03 06 AE41 5652 4340 49AD
    expect(rtuFrame(0x11, Buffer.from('0306ae4156524340', 'hex')).toString('hex')).toBe(
      '1103 06ae41565243 4049ad'.replace(/ /g, ''),
    );
    expect(rtuFrame(1, Buffer.from([3, 0, 0, 0, 10])).toString('hex')).toBe(
      '010300000 00ac5cd'.replace(/ /g, ''),
    );
  });

  it('knows how long a response is', () => {
    expect(rtuResponseLength(Buffer.from([1]))).toBeUndefined();
    expect(rtuResponseLength(Buffer.from([1, 3]))).toBeUndefined();
    expect(rtuResponseLength(Buffer.from([1, 3, 6]))).toBe(11);
    expect(rtuResponseLength(Buffer.from([1, 0x83]))).toBe(5);
    expect(rtuResponseLength(Buffer.from([1, 0x10]))).toBe(8);
    expect(rtuResponseLength(Buffer.from([1, 0x2b]))).toBeNaN();
  });
});

describe('register encoding', () => {
  it('reads 10.0 as float32 in each byte order', () => {
    const cases: Record<ByteOrder, number[]> = {
      ABCD: [0x4120, 0x0000],
      CDAB: [0x0000, 0x4120],
      BADC: [0x2041, 0x0000],
      DCBA: [0x0000, 0x2041],
    };
    for (const o of BYTE_ORDERS) {
      expect(decodeRegisters('float32', cases[o], o)).toBe(10);
      expect(encodeRegisters('float32', 10, o)).toEqual(cases[o]);
    }
  });

  it('round-trips every type in every order', () => {
    const values: Array<[Parameters<typeof encodeRegisters>[0], number]> = [
      ['int16', -1234],
      ['uint16', 65000],
      ['int32', -123456789],
      ['uint32', 4000000000],
      ['float32', 1.5],
      ['float64', Math.PI],
      ['int64', -9007199254740991],
    ];
    for (const o of BYTE_ORDERS)
      for (const [t, v] of values)
        expect(decodeRegisters(t, encodeRegisters(t, v, o), o)).toBe(t === 'float64' ? v : v);
  });

  it('decodes standard 32-bit integers', () => {
    expect(decodeRegisters('uint32', [0x0001, 0x0002], 'ABCD')).toBe(65538);
    expect(decodeRegisters('uint32', [0x0001, 0x0002], 'CDAB')).toBe(0x00020001);
    expect(decodeRegisters('int16', [0xffff], 'ABCD')).toBe(-1);
  });

  it('refuses values that do not fit', () => {
    expect(() => encodeRegisters('int16', 40000, 'ABCD')).toThrow(/does not fit/);
    expect(() => encodeRegisters('uint16', -1, 'ABCD')).toThrow();
    expect(() => encodeRegisters('uint16', 1.5, 'ABCD')).toThrow();
    expect(() => encodeRegisters('float32', Number.NaN, 'ABCD')).toThrow();
    expect(() => encodeRegisters('string', 'x', 'ABCD')).toThrow();
  });
});

describe('addresses', () => {
  it('parses the explicit syntax', () => {
    expect(parseAddress('holding:100')).toEqual({ area: 'holding', offset: 100 });
    expect(parseAddress('input:7:cdab')).toEqual({ area: 'input', offset: 7, order: 'CDAB' });
    expect(parseAddress('holding:10.3')).toEqual({ area: 'holding', offset: 10, bit: 3 });
    expect(parseAddress('coil:5')).toEqual({ area: 'coil', offset: 5 });
  });

  it('parses the classic 1-based notation', () => {
    expect(parseAddress('40001')).toEqual({ area: 'holding', offset: 0 });
    expect(parseAddress('400101')).toEqual({ area: 'holding', offset: 100 });
    expect(parseAddress('30010')).toEqual({ area: 'input', offset: 9 });
    expect(parseAddress('10001')).toEqual({ area: 'discrete', offset: 0 });
    expect(parseAddress('00005')).toEqual({ area: 'coil', offset: 4 });
  });

  it('rejects nonsense with a helpful message', () => {
    for (const a of [
      'holding',
      'holding:-1',
      'holding:70000',
      'coil:1.2',
      'holding:1:ZZZZ',
      'x:1',
      '40000',
    ])
      expect(() => parseAddress(a), a).toThrow();
  });

  it('computes spans', () => {
    expect(span(parseAddress('holding:1'), 'float32')).toBe(2);
    expect(span(parseAddress('holding:1'), 'float64')).toBe(4);
    expect(span(parseAddress('holding:1.2'), 'bool')).toBe(1);
    expect(() => span(parseAddress('holding:1'), 'string')).toThrow(/not supported/);
    expect(() => span(parseAddress('coil:1'), 'uint16')).toThrow(/bool/);
  });
});
