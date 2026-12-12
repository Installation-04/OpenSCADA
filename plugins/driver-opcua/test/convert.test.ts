import { describe, expect, it } from 'vitest';
import { int64ToNumber, numberToInt64, qualityOf, scalarToTag } from '../src/convert.js';

describe('OPC UA conversions', () => {
  it('maps status severity and names to quality', () => {
    expect(qualityOf({ value: 0, name: 'Good' })).toEqual({ quality: 'good' });
    expect(qualityOf({ value: 0x40930000, name: 'UncertainSensorNotAccurate' })).toMatchObject({
      quality: 'uncertain',
      subQuality: 'sensor_fail',
    });
    expect(qualityOf({ value: 0x80340000, name: 'BadNodeIdUnknown' })).toEqual({
      quality: 'bad',
      subQuality: 'config_error',
    });
    expect(qualityOf({ value: 0x80050000, name: 'BadCommunicationError' })).toMatchObject({
      subQuality: 'comm_failure',
    });
    expect(qualityOf({ value: 0x80320000, name: 'BadWaitingForInitialData' })).toMatchObject({
      subQuality: 'no_data',
    });
    expect(qualityOf({ value: 0x80ff0000, name: 'BadSomethingNew' })).toMatchObject({
      quality: 'bad',
      subQuality: 'unknown',
    });
  });

  it('converts 64-bit integers in both directions', () => {
    expect(int64ToNumber([0, 5], true)).toBe(5);
    expect(int64ToNumber([0xffffffff, 0xfffffffe], true)).toBe(-2);
    expect(int64ToNumber([0xffffffff, 0xfffffffe], false)).toBeUndefined(); // > 2^53
    expect(int64ToNumber([0x00200000, 0], false)).toBeUndefined(); // 2^53 is not "safe"
    expect(int64ToNumber(12n, true)).toBe(12);
    for (const n of [0, 1, -1, 4294967296, -4294967297, 9007199254740991, -9007199254740991])
      expect(int64ToNumber(numberToInt64(n), true)).toBe(n);
  });

  it('converts scalars and refuses what a tag cannot hold', () => {
    expect(scalarToTag('Double', 1.5)).toBe(1.5);
    expect(scalarToTag('Boolean', 0)).toBe(false);
    expect(scalarToTag('String', 'x')).toBe('x');
    expect(scalarToTag('DateTime', new Date(1000))).toBe(1000);
    expect(scalarToTag('LocalizedText', { text: 'hi' })).toBe('hi');
    expect(scalarToTag('ByteString', Buffer.from('a'))).toBeUndefined();
    expect(scalarToTag('Double', 'nope')).toBeUndefined();
  });
});
