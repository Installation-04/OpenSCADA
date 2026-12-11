import { describe, expect, it } from 'vitest';
import { DataType, decodePayload, encodePayload, toTagValue } from '../src/index.js';
import { refDecode, refEncode } from './protobuf.js';

describe('codec vs protobufjs (official sparkplug_b.proto)', () => {
  it('our encoding is read back by protobufjs', () => {
    const buf = encodePayload({
      timestamp: 1700000000123n,
      seq: 7n,
      metrics: [
        { name: 'bdSeq', datatype: DataType.Int64, value: 3n },
        {
          name: 'Temp',
          alias: 5n,
          timestamp: 1700000000000n,
          datatype: DataType.Float,
          value: 21.5,
        },
        { name: 'Level', datatype: DataType.Double, value: -0.125 },
        { name: 'Run', datatype: DataType.Boolean, value: true },
        { name: 'Name', datatype: DataType.String, value: 'héllo' },
        { name: 'Neg32', datatype: DataType.Int32, value: -5 },
        { name: 'Neg8', datatype: DataType.Int8, value: -1 },
        { name: 'U32', datatype: DataType.UInt32, value: 4000000000 },
        { name: 'Big', datatype: DataType.UInt64, value: 18446744073709551615n },
        { name: 'Null', datatype: DataType.Int32, isNull: true },
      ],
    });
    const d = refDecode(buf);
    expect(d.timestamp!.toString()).toBe('1700000000123');
    expect(d.seq!.toString()).toBe('7');
    const m = Object.fromEntries(d.metrics.map((x) => [x.name as string, x]));
    expect(m.bdSeq).toMatchObject({ datatype: 4, longValue: '3' });
    expect(m.Temp).toMatchObject({
      alias: '5',
      timestamp: '1700000000000',
      datatype: 9,
      floatValue: 21.5,
    });
    expect(m.Level).toMatchObject({ datatype: 10, doubleValue: -0.125 });
    expect(m.Run).toMatchObject({ datatype: 11, booleanValue: true });
    expect(m.Name).toMatchObject({ stringValue: 'héllo' });
    expect(m.Neg32).toMatchObject({ intValue: 4294967291 }); // two's complement as uint32
    expect(m.Neg8).toMatchObject({ intValue: 255 });
    expect(m.U32).toMatchObject({ intValue: 4000000000 });
    expect(m.Big).toMatchObject({ longValue: '18446744073709551615' });
    expect(m.Null).toMatchObject({ isNull: true });
    expect(m.Null).not.toHaveProperty('intValue');
  });

  it('we decode what protobufjs encodes, including negative integers and unknown fields', () => {
    const buf = refEncode({
      timestamp: 1700000000000,
      seq: 255,
      metrics: [
        { name: 'A', alias: 1, datatype: 3, intValue: 4294967291 },
        { name: 'B', datatype: 4, longValue: BigInt('18446744073709551615') },
        { name: 'C', datatype: 9, floatValue: 1.25 },
        { name: 'D', datatype: 10, doubleValue: 2.5 },
        { name: 'E', datatype: 11, booleanValue: false },
        { name: 'F', datatype: 12, stringValue: 'x' },
        { alias: 9, datatype: 3, intValue: 2, isHistorical: true },
      ],
    });
    const p = decodePayload(buf);
    expect(p.timestamp).toBe(1700000000000n);
    expect(p.seq).toBe(255n);
    expect(p.metrics.map((m) => toTagValue(m))).toEqual([-5, -1, 1.25, 2.5, false, 'x', 2]);
    expect(p.metrics[0]).toMatchObject({ name: 'A', alias: 1n, datatype: 3 });
    expect(p.metrics[6]).toMatchObject({ alias: 9n, isHistorical: true });
    expect(p.metrics[6]!.name).toBeUndefined();
  });

  it('round trip through both directions', () => {
    const original = {
      timestamp: 5n,
      seq: 1n,
      metrics: [{ name: 'X', datatype: DataType.Int16, value: -300 }],
    };
    const again = decodePayload(refEncode(refDecode(encodePayload(original)) as never) as never);
    expect(toTagValue(again.metrics[0]!)).toBe(-300);
  });

  it('rejects truncated payloads', () => {
    const buf = encodePayload({
      metrics: [{ name: 'abc', datatype: DataType.Boolean, value: true }],
    });
    expect(() => decodePayload(buf.subarray(0, buf.length - 2))).toThrow();
  });

  it('skips datasets/templates without failing', () => {
    // field 2 (metric) containing name + a dataset_value (field 17, length-delimited, empty)
    const metric = Uint8Array.from([0x0a, 1, 0x41, 0x8a, 0x01, 0]);
    const buf = Uint8Array.from([0x12, metric.length, ...metric]);
    const p = decodePayload(buf);
    expect(p.metrics[0]).toMatchObject({ name: 'A', unsupportedValue: true });
  });
});
