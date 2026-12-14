import { describe, expect, it } from 'vitest';
import { decodePayload, encodePayload, parseAddress, parsePath } from '../src/index.js';

const b = (s: string) => new TextEncoder().encode(s);

describe('address', () => {
  it('splits topic and JSON path', () => {
    expect(parseAddress('plant/tank1/level')).toEqual({ topic: 'plant/tank1/level' });
    expect(parseAddress('plant/t#$.data.temps[2].v')).toEqual({
      topic: 'plant/t',
      path: ['data', 'temps', '2', 'v'],
    });
    expect(parseAddress('a/b#value').path).toEqual(['value']);
  });
  it('refuses wildcards and empty topics', () => {
    expect(() => parseAddress('a/+/b')).toThrow(/wildcards/);
    expect(() => parseAddress('#x')).toThrow(/empty topic/);
  });
  it('parses paths', () => {
    expect(parsePath('$')).toEqual([]);
    expect(parsePath('$.a')).toEqual(['a']);
    expect(parsePath('a[0][1]')).toEqual(['a', '0', '1']);
  });
});

describe('decode', () => {
  it('raw numbers, booleans and strings', () => {
    const a = { topic: 't' };
    expect(decodePayload(b(' 12.5 '), a, 'float32')).toBe(12.5);
    expect(decodePayload(b('42'), a, 'int16')).toBe(42);
    expect(decodePayload(b('ON'), a, 'bool')).toBe(true);
    expect(decodePayload(b('0'), a, 'bool')).toBe(false);
    expect(decodePayload(b('hello world'), a, 'string')).toBe('hello world');
  });
  it('JSON scalars and JSON paths', () => {
    expect(decodePayload(b('"on"'), { topic: 't' }, 'bool')).toBe(true);
    const a = { topic: 't', path: ['data', 'v'] };
    expect(decodePayload(b('{"data":{"v":"3.5"}}'), a, 'float64')).toBe(3.5);
    expect(decodePayload(b('{"data":{"v":false}}'), a, 'bool')).toBe(false);
    expect(decodePayload(b('{"data":{"v":{"x":1}}}'), a, 'string')).toBe('{"x":1}');
  });
  it('rejects what cannot be a value', () => {
    const a = { topic: 't' };
    expect(() => decodePayload(b('abc'), a, 'float32')).toThrow(/not a number/);
    expect(() => decodePayload(b('maybe'), a, 'bool')).toThrow(/not a boolean/);
    expect(() => decodePayload(b(''), a, 'float32')).toThrow();
    expect(() => decodePayload(b('not json'), { topic: 't', path: ['x'] }, 'float32')).toThrow(
      /not JSON/,
    );
    expect(() => decodePayload(b('{"y":1}'), { topic: 't', path: ['x'] }, 'float32')).toThrow(
      /no value/,
    );
    expect(() => decodePayload(new Uint8Array([0xff, 0xfe]), a, 'string')).toThrow();
  });
});

describe('encode', () => {
  it('raw, json and nested path', () => {
    expect(encodePayload(true, { topic: 't' }, 'raw')).toBe('true');
    expect(encodePayload(12.5, { topic: 't' }, 'raw')).toBe('12.5');
    expect(encodePayload('x', { topic: 't' }, 'json')).toBe('"x"');
    expect(encodePayload(7, { topic: 't', path: ['a', 'b'] }, 'raw')).toBe('{"a":{"b":7}}');
    expect(encodePayload(7, { topic: 't', path: ['a', '1'] }, 'raw')).toBe('{"a":[null,7]}');
  });
});
