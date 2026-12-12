import { describe, expect, it } from 'vitest';
import {
  ApduParser,
  buildAsdu,
  commandElement,
  decodeCp56,
  encodeI,
  encodeS,
  encodeU,
  parseAsdu,
  TYPE,
} from '../src/index.js';
import { parseAddress } from '../src/address.js';
import { convert } from '../src/driver.js';

const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');
const bytes = (h: string) => new Uint8Array(Buffer.from(h.replace(/\s/g, ''), 'hex'));

describe('APCI framing', () => {
  it('encodes the well-known U-frames and the general interrogation', () => {
    expect(hex(encodeU('STARTDT_ACT'))).toBe('680407000000');
    expect(hex(encodeU('STARTDT_CON'))).toBe('68040b000000');
    expect(hex(encodeU('TESTFR_ACT'))).toBe('680443000000');
    expect(hex(encodeU('TESTFR_CON'))).toBe('680483000000');
    // C_IC_NA_1, cause activation, common address 1, IOA 0, QOI 20 (station interrogation)
    const gi = buildAsdu(TYPE.C_IC_NA_1, 6, 0, 1, 0, Uint8Array.of(20));
    expect(hex(encodeI(0, 0, gi))).toBe('680e0000000064010600010000000014');
  });

  it('keeps 15-bit sequence numbers in both directions', () => {
    const f = encodeI(300, 20000, Uint8Array.of(1, 1, 3, 0, 1, 0, 1, 0, 0, 1));
    const [a] = new ApduParser().push(f);
    expect(a).toMatchObject({ kind: 'I', ns: 300, nr: 20000 });
    expect(new ApduParser().push(encodeS(32767))).toEqual([{ kind: 'S', nr: 32767 }]);
  });

  it('reassembles frames split across TCP segments and several frames in one segment', () => {
    const p = new ApduParser();
    const a = encodeU('TESTFR_ACT');
    const b = encodeS(5);
    const all = new Uint8Array([...a, ...b]);
    expect(p.push(all.subarray(0, 3))).toEqual([]);
    expect(p.push(all.subarray(3, 8))).toEqual([{ kind: 'U', fn: 'TESTFR_ACT' }]);
    expect(p.push(all.subarray(8))).toEqual([{ kind: 'S', nr: 5 }]);
    expect(p.push(new Uint8Array([...a, ...a]))).toHaveLength(2);
  });

  it('refuses garbage: wrong start byte, impossible length, unknown U function', () => {
    expect(() => new ApduParser().push(Uint8Array.of(0x69, 4, 7, 0, 0, 0))).toThrow(/start byte/);
    expect(() => new ApduParser().push(Uint8Array.of(0x68, 3, 7, 0, 0))).toThrow(/length/);
    expect(() => new ApduParser().push(Uint8Array.of(0x68, 4, 0x0f, 0, 0, 0))).toThrow(/unknown U/);
  });
});

describe('ASDU decoding', () => {
  // header: type, vsq, cot(2), ca(2)
  const hdr = (type: number, vsq: number, cot = 3) =>
    `${type.toString(16).padStart(2, '0')}${vsq.toString(16).padStart(2, '0')}${cot.toString(16).padStart(2, '0')}00 0100`;

  it('single points, with the value in bit 0 and quality in the upper bits', () => {
    const { objects, header } = parseAsdu(bytes(`${hdr(1, 2)} 640000 01  650000 90`));
    expect(header).toMatchObject({ type: 1, count: 2, cause: 3, ca: 1, sequence: false });
    expect(objects[0]).toMatchObject({
      ioa: 100,
      value: 1,
      quality: { invalid: false, overflow: false },
    });
    expect(objects[1]).toMatchObject({
      ioa: 101,
      value: 0,
      quality: { invalid: true, blocked: true },
    });
  });

  it('a sequence (SQ=1) carries one address and consecutive objects', () => {
    const { objects } = parseAsdu(bytes(`${hdr(11, 0x83, 20)} 0a0000 0100 00  0200 00  fdff 00`));
    expect(objects.map((o) => [o.ioa, o.value])).toEqual([
      [10, 1],
      [11, 2],
      [12, -3],
    ]);
  });

  it('measured values: normalized, scaled, short float, step position, bitstring, counter', () => {
    expect(parseAsdu(bytes(`${hdr(9, 1)} 010000 0040 00`)).objects[0]?.value).toBe(0.5);
    expect(parseAsdu(bytes(`${hdr(9, 1)} 010000 0080 00`)).objects[0]?.value).toBe(-1);
    expect(parseAsdu(bytes(`${hdr(21, 1)} 010000 0040`)).objects[0]?.value).toBe(0.5);
    expect(parseAsdu(bytes(`${hdr(11, 1)} 010000 2efb 01`)).objects[0]).toMatchObject({
      value: -1234,
      quality: { overflow: true },
    });
    expect(
      parseAsdu(bytes(`${hdr(13, 1)} 010000 0000484 1 40`.replace(/ /g, ''))).objects[0]?.value,
    ).toBe(12.5);
    expect(parseAsdu(bytes(`${hdr(5, 1)} 010000 7b 00`)).objects[0]?.value).toBe(-5);
    expect(parseAsdu(bytes(`${hdr(7, 1)} 010000 efbeadde 00`)).objects[0]?.value).toBe(0xdeadbeef);
    // counter: value 123456, sequence 3, invalid
    const c = parseAsdu(bytes(`${hdr(15, 1)} 010000 40e20100 83`)).objects[0];
    expect(c).toMatchObject({ kind: 'counter', value: 123456, quality: { invalid: true } });
  });

  it('time tags: CP56Time2a is read, an invalid time is dropped, CP24 types are accepted', () => {
    // 2026-03-04 05:06:07.123 UTC
    const ms = 7123;
    const t = [ms & 0xff, ms >> 8, 6, 5, 4, 3, 26];
    expect(decodeCp56(Uint8Array.from(t), 0)).toBe(Date.UTC(2026, 2, 4, 5, 6, 7, 123));
    expect(decodeCp56(Uint8Array.from([...t.slice(0, 2), 0x86, ...t.slice(3)]), 0)).toBeUndefined();
    const withTime = parseAsdu(
      Uint8Array.from([...bytes(`${hdr(36, 1)} 010000`), 0, 0, 0x48, 0x41, 0, ...t]),
    );
    expect(withTime.objects[0]).toMatchObject({
      value: 12.5,
      timestamp: Date.UTC(2026, 2, 4, 5, 6, 7, 123),
    });
    const ta = parseAsdu(bytes(`${hdr(2, 1)} 010000 01 000000`));
    expect(ta.objects[0]).toMatchObject({ value: 1 });
    expect(ta.objects[0]?.timestamp).toBeUndefined();
  });

  it('control ASDUs expose their first address; truncated data is an error', () => {
    const a = parseAsdu(bytes(`${hdr(45, 1, 7)} 900100 01`));
    expect(a.objects).toEqual([]);
    expect(a.firstIoa).toBe(400);
    expect(() => parseAsdu(bytes(`${hdr(13, 1)} 010000 0000`))).toThrow(/truncated/);
    expect(() => parseAsdu(bytes('01 01'))).toThrow(/too short/);
  });
});

describe('commands', () => {
  it('encodes single, double, scaled, normalized and float commands, select or execute', () => {
    expect(hex(commandElement(TYPE.C_SC_NA_1, true, false))).toBe('01');
    expect(hex(commandElement(TYPE.C_SC_NA_1, false, true))).toBe('80');
    expect(hex(commandElement(TYPE.C_DC_NA_1, true, false))).toBe('02');
    expect(hex(commandElement(TYPE.C_DC_NA_1, false, true))).toBe('81');
    expect(hex(commandElement(TYPE.C_SE_NB_1, -2, false))).toBe('feff00');
    expect(hex(commandElement(TYPE.C_SE_NA_1, 0.5, true))).toBe('004080');
    expect(hex(commandElement(TYPE.C_SE_NC_1, 12.5, false))).toBe('0000484100');
    expect(() => commandElement(TYPE.C_SE_NB_1, 40000, false)).toThrow(/out of range/);
  });
});

describe('addresses', () => {
  it('parses IOA, common address and command', () => {
    expect(parseAddress('100')).toEqual({ ioa: 100 });
    expect(parseAddress('100@2')).toEqual({ ioa: 100, ca: 2 });
    expect(parseAddress('5000@7:nc')).toEqual({ ioa: 5000, ca: 7, command: 'nc' });
    expect(parseAddress('100>400:sc')).toEqual({ ioa: 100, commandIoa: 400, command: 'sc' });
    expect(parseAddress('100@2>400')).toEqual({ ioa: 100, ca: 2, commandIoa: 400 });
    for (const bad of ['', 'x', '1@0', '1@65535', '16777216', '1:zz', '-1', '1>', '1>16777216']) {
      expect(() => parseAddress(bad)).toThrow();
    }
  });
});

describe('value and quality conversion', () => {
  const q = (o: Partial<Record<string, boolean>> = {}) => ({
    invalid: false,
    notTopical: false,
    substituted: false,
    blocked: false,
    overflow: false,
    ...o,
  });
  it('maps station quality to OpenSCADA quality', () => {
    const p = (quality: ReturnType<typeof q>) => ({ value: 1, kind: 'scaled' as const, quality });
    expect(convert('a', p(q()), 'int16').quality).toBe('good');
    expect(convert('a', p(q({ invalid: true })), 'int16')).toMatchObject({
      quality: 'bad',
      subQuality: 'sensor_fail',
    });
    expect(convert('a', p(q({ notTopical: true })), 'int16')).toMatchObject({ quality: 'stale' });
    expect(convert('a', p(q({ overflow: true })), 'int16')).toMatchObject({
      quality: 'uncertain',
      subQuality: 'out_of_range',
    });
    expect(convert('a', p(q({ substituted: true })), 'int16').quality).toBe('uncertain');
    expect(convert('a', p(q({ blocked: true })), 'int16').quality).toBe('uncertain');
  });
  it('double points: ON/OFF map to a boolean, the intermediate and faulty states are uncertain', () => {
    const dp = (value: number) => ({ value, kind: 'double' as const, quality: q() });
    expect(convert('a', dp(2), 'bool')).toMatchObject({ value: true, quality: 'good' });
    expect(convert('a', dp(1), 'bool')).toMatchObject({ value: false, quality: 'good' });
    expect(convert('a', dp(0), 'bool')).toMatchObject({ value: null, quality: 'uncertain' });
    expect(convert('a', dp(3), 'bool')).toMatchObject({ value: null, quality: 'uncertain' });
    expect(convert('a', dp(2), 'int16')).toMatchObject({ value: 2 });
  });
  it('strings are refused as a configuration error', () => {
    expect(convert('a', { value: 1, kind: 'single', quality: q() }, 'string')).toMatchObject({
      quality: 'bad',
      subQuality: 'config_error',
    });
  });
});
