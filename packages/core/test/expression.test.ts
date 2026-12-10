import { describe, expect, it } from 'vitest';
import type { TagValue } from '@openscada/plugin-api';
import { compile, evaluate, ExpressionError, findCalcCycle, type RefValue } from '../src/index.js';

type Vars = Record<string, Partial<RefValue> & { value: TagValue }>;
const run = (src: string, vars: Vars = {}, fns = new Map()) =>
  evaluate(compile(src, fns), {
    get: (n) => (vars[n] ? { quality: 'good', ...vars[n] } : undefined) as RefValue | undefined,
    functions: fns,
  });
const val = (src: string, vars: Vars = {}) => run(src, vars).value;

describe('expressions: arithmetic and logic', () => {
  it('respects precedence and associativity', () => {
    expect(val('1 + 2 * 3')).toBe(7);
    expect(val('(1 + 2) * 3')).toBe(9);
    expect(val('2 ** 3 ** 2')).toBe(512); // right associative
    expect(val('-2 ** 2')).toBe(-4); // as in mathematics and Python: -(2 ** 2)
    expect(val('10 - 4 - 3')).toBe(3);
    expect(val('7 % 4')).toBe(3);
  });
  it('supports comparisons, and/or/not and ternary', () => {
    expect(val('3 > 2 and 2 >= 2')).toBe(true);
    expect(val('1 > 2 or not false')).toBe(true);
    expect(val('1 == 1 && 2 != 2')).toBe(false);
    expect(val('5 > 3 ? 10 : 20')).toBe(10);
    expect(val('if(1 > 2, 10, 20)')).toBe(20);
  });
  it('reads tag references, including names with slashes and spaces', () => {
    expect(val('{Tank1/Level} * 0.5', { 'Tank1/Level': { value: 80 } })).toBe(40);
    expect(val('{Pump 1.Run} and true', { 'Pump 1.Run': { value: true } })).toBe(true);
  });
  it('has string concatenation and comparison', () => {
    expect(val('"a" + "b"')).toBe('ab');
    expect(val('{S} == "run"', { S: { value: 'run' } })).toBe(true);
  });
  it('provides the built-in functions', () => {
    expect(val('min(3, 1, 2)')).toBe(1);
    expect(val('max(3, 1, 2)')).toBe(3);
    expect(val('avg(1, 2, 6)')).toBe(3);
    expect(val('sum(1, 2, 3)')).toBe(6);
    expect(val('abs(-4)')).toBe(4);
    expect(val('round(2.345, 2)')).toBe(2.35);
    expect(val('floor(2.9) + ceil(2.1)')).toBe(5);
    expect(val('sqrt(16)')).toBe(4);
    expect(val('pow(2, 10)')).toBe(1024);
    expect(val('clamp(15, 0, 10)')).toBe(10);
  });
  it('short-circuits and/or/conditionals so unused bad inputs do not poison the result', () => {
    const vars: Vars = { A: { value: true }, B: { value: null, quality: 'bad' } };
    expect(run('{A} or {B}', vars)).toMatchObject({ value: true, quality: 'good' });
    expect(run('{A} and {B}', vars)).toMatchObject({ value: null, quality: 'bad' });
    expect(run('isbad({B}) ? 0 : {B}', vars)).toMatchObject({ value: 0, quality: 'good' });
  });
});

describe('expressions: quality and errors', () => {
  it('propagates the worst quality of the references it used', () => {
    const r = run('{A} + {B}', {
      A: { value: 1 },
      B: { value: 2, quality: 'stale', subQuality: 'stale' },
    });
    expect(r).toMatchObject({ value: 3, quality: 'stale', subQuality: 'stale' });
    expect(
      run('{A} + {B}', { A: { value: 1, quality: 'uncertain' }, B: { value: 2 } }).quality,
    ).toBe('uncertain');
  });
  it('turns bad when an input is bad or missing', () => {
    expect(
      run('{A} + 1', { A: { value: null, quality: 'bad', subQuality: 'comm_failure' } }),
    ).toEqual({
      value: null,
      quality: 'bad',
      subQuality: 'comm_failure',
    });
    expect(run('{Nope} + 1')).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
  });
  it('turns bad (never throws or yields Infinity) on division by zero and bad types', () => {
    expect(run('1 / 0')).toMatchObject({ quality: 'bad' });
    expect(run('1 % 0')).toMatchObject({ quality: 'bad' });
    expect(run('sqrt(-1)')).toMatchObject({ quality: 'bad' });
    expect(run('"x" * 2')).toMatchObject({ quality: 'bad', subQuality: 'config_error' });
    expect(run('pow(10, 1000)')).toMatchObject({ quality: 'bad' });
  });
  it('supports prev() and isbad()', () => {
    expect(val('{A} - prev({A})', { A: { value: 10, prev: 7 } })).toBe(3);
    expect(run('prev({A})', { A: { value: 10 } })).toMatchObject({
      quality: 'bad',
      subQuality: 'no_data',
    });
    expect(val('isbad({A})', { A: { value: null, quality: 'bad' } })).toBe(true);
  });
});

describe('expressions: compile-time checks', () => {
  it('lists references', () => {
    expect(compile('{A} + {B} * {A}').refs.sort()).toEqual(['A', 'B']);
  });
  it.each([
    ['1 +', /Unexpected end/],
    ['(1 + 2', /Expected "\)"/],
    ['{A', /Unclosed/],
    ['{ }', /Empty tag/],
    ['foo', /Unknown identifier/],
    ['foo(1)', /Unknown function/],
    ['abs(1, 2)', /takes 1 argument/],
    ['prev(3)', /requires a tag reference/],
    ['1 $ 2', /Unexpected character/],
    ['"abc', /Unterminated/],
    ['1 2', /Unexpected token/],
  ])('rejects %s', (src, msg) => {
    expect(() => compile(src)).toThrow(ExpressionError);
    expect(() => compile(src)).toThrow(msg);
  });
  it('accepts plugin functions and calls them', () => {
    const fns = new Map([['double', (x: TagValue) => (x as number) * 2]]);
    expect(run('double(21)', {}, fns).value).toBe(42);
    const throwing = new Map([
      [
        'boom',
        () => {
          throw new Error('nope');
        },
      ],
    ]);
    expect(run('boom()', {}, throwing)).toMatchObject({ quality: 'bad' });
  });
  it('does not allow anything that looks like host access', () => {
    expect(() => compile('process.exit(1)')).toThrow(ExpressionError);
    expect(() => compile('constructor')).toThrow(ExpressionError);
    expect(() => compile('({}).constructor')).toThrow(ExpressionError);
  });
});

describe('findCalcCycle', () => {
  it('finds cycles and ignores acyclic graphs', () => {
    expect(
      findCalcCycle(
        new Map([
          ['A', ['B']],
          ['B', ['C']],
          ['C', ['A']],
        ]),
      ),
    ).toEqual(['A', 'B', 'C', 'A']);
    expect(findCalcCycle(new Map([['A', ['A']]]))).toEqual(['A', 'A']);
    expect(
      findCalcCycle(
        new Map([
          ['A', ['B', 'X']],
          ['B', ['X']],
        ]),
      ),
    ).toBeUndefined();
  });
});
