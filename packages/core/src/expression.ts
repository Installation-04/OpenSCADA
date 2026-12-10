import type { CalcFunction, Quality, SubQuality, TagValue } from '@openscada/plugin-api';

/**
 * Expression language for calculated tags and alarm conditions.
 *
 *   {Tank1/Level} * 0.5                      tag references are written in braces
 *   {A} > 10 and not {B}                     and / or / not  (also && || !)
 *   if({A} > 0, {A}, 0)   {A} > 0 ? 1 : 2   conditional
 *   min, max, avg, sum, abs, round(x[,n]), floor, ceil, sqrt, pow, clamp(x,lo,hi),
 *   prev({A})  previous value of a tag, isbad({A})  true when the tag's quality is bad
 *
 * It is parsed by a dedicated parser (no eval, no access to the host). Quality propagates:
 * the result carries the worst quality of the tag references it actually evaluated.
 */

export class ExpressionError extends Error {
  constructor(
    message: string,
    public readonly position?: number,
  ) {
    super(position === undefined ? message : `${message} (at column ${position + 1})`);
    this.name = 'ExpressionError';
  }
}

export type Node =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'bool'; v: boolean }
  | { k: 'null' }
  | { k: 'ref'; name: string; pos: number }
  | { k: 'un'; op: '-' | '!'; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'cond'; c: Node; a: Node; b: Node }
  | { k: 'call'; fn: string; args: Node[]; pos: number };

type Tok =
  | { t: 'num'; v: number; pos: number }
  | { t: 'str'; v: string; pos: number }
  | { t: 'ref'; v: string; pos: number }
  | { t: 'id'; v: string; pos: number }
  | { t: 'op'; v: string; pos: number }
  | { t: 'end'; pos: number };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const pos = i;
    if (c === '{') {
      const end = src.indexOf('}', i + 1);
      if (end < 0) throw new ExpressionError('Unclosed "{"', pos);
      const name = src.slice(i + 1, end).trim();
      if (!name) throw new ExpressionError('Empty tag reference', pos);
      out.push({ t: 'ref', v: name, pos });
      i = end + 1;
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(
        src.slice(i),
      ) as RegExpExecArray;
      out.push({ t: 'num', v: Number(m[0]), pos });
      i += m[0].length;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) j++;
        s += src[j];
        j++;
      }
      if (j >= src.length) throw new ExpressionError('Unterminated string', pos);
      out.push({ t: 'str', v: s, pos });
      i = j + 1;
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i)) as RegExpExecArray;
      out.push({ t: 'id', v: m[0], pos });
      i += m[0].length;
    } else {
      const two = src.slice(i, i + 2);
      if (['==', '!=', '<=', '>=', '&&', '||', '**'].includes(two)) {
        out.push({ t: 'op', v: two, pos });
        i += 2;
      } else if ('+-*/%<>!?:(),'.includes(c)) {
        out.push({ t: 'op', v: c, pos });
        i++;
      } else {
        throw new ExpressionError(`Unexpected character "${c}"`, pos);
      }
    }
  }
  out.push({ t: 'end', pos: src.length });
  return out;
}

class Parser {
  private i = 0;
  constructor(private readonly toks: Tok[]) {}

  private get cur(): Tok {
    return this.toks[this.i] as Tok;
  }
  private isOp(v: string): boolean {
    return this.cur.t === 'op' && this.cur.v === v;
  }
  private isWord(v: string): boolean {
    return this.cur.t === 'id' && this.cur.v === v;
  }
  private expectOp(v: string): void {
    if (!this.isOp(v)) throw new ExpressionError(`Expected "${v}"`, this.cur.pos);
    this.i++;
  }

  parse(): Node {
    const n = this.ternary();
    if (this.cur.t !== 'end') throw new ExpressionError('Unexpected token', this.cur.pos);
    return n;
  }

  private ternary(): Node {
    const c = this.or();
    if (this.isOp('?')) {
      this.i++;
      const a = this.ternary();
      this.expectOp(':');
      const b = this.ternary();
      return { k: 'cond', c, a, b };
    }
    return c;
  }
  private or(): Node {
    let a = this.and();
    while (this.isOp('||') || this.isWord('or')) {
      this.i++;
      a = { k: 'bin', op: '||', a, b: this.and() };
    }
    return a;
  }
  private and(): Node {
    let a = this.eq();
    while (this.isOp('&&') || this.isWord('and')) {
      this.i++;
      a = { k: 'bin', op: '&&', a, b: this.eq() };
    }
    return a;
  }
  private eq(): Node {
    let a = this.rel();
    while (this.isOp('==') || this.isOp('!=')) {
      const op = (this.cur as { v: string }).v;
      this.i++;
      a = { k: 'bin', op, a, b: this.rel() };
    }
    return a;
  }
  private rel(): Node {
    let a = this.add();
    while (['<', '<=', '>', '>='].some((o) => this.isOp(o))) {
      const op = (this.cur as { v: string }).v;
      this.i++;
      a = { k: 'bin', op, a, b: this.add() };
    }
    return a;
  }
  private add(): Node {
    let a = this.mul();
    while (this.isOp('+') || this.isOp('-')) {
      const op = (this.cur as { v: string }).v;
      this.i++;
      a = { k: 'bin', op, a, b: this.mul() };
    }
    return a;
  }
  private mul(): Node {
    let a = this.unary();
    while (this.isOp('*') || this.isOp('/') || this.isOp('%')) {
      const op = (this.cur as { v: string }).v;
      this.i++;
      a = { k: 'bin', op, a, b: this.unary() };
    }
    return a;
  }
  private unary(): Node {
    if (this.isOp('-')) {
      this.i++;
      return { k: 'un', op: '-', a: this.unary() };
    }
    if (this.isOp('!') || this.isWord('not')) {
      this.i++;
      return { k: 'un', op: '!', a: this.unary() };
    }
    return this.pow();
  }
  private pow(): Node {
    const a = this.primary();
    if (this.isOp('**')) {
      this.i++;
      return { k: 'bin', op: '**', a, b: this.unary() }; // right associative
    }
    return a;
  }
  private primary(): Node {
    const t = this.cur;
    switch (t.t) {
      case 'num':
        this.i++;
        return { k: 'num', v: t.v };
      case 'str':
        this.i++;
        return { k: 'str', v: t.v };
      case 'ref':
        this.i++;
        return { k: 'ref', name: t.v, pos: t.pos };
      case 'id': {
        this.i++;
        if (t.v === 'true' || t.v === 'false') return { k: 'bool', v: t.v === 'true' };
        if (t.v === 'null') return { k: 'null' };
        if (!this.isOp('('))
          throw new ExpressionError(
            `Unknown identifier "${t.v}" (tag references use {braces})`,
            t.pos,
          );
        this.i++;
        const args: Node[] = [];
        if (!this.isOp(')')) {
          do args.push(this.ternary());
          while (this.isOp(',') && ++this.i);
        }
        this.expectOp(')');
        return { k: 'call', fn: t.v, args, pos: t.pos };
      }
      case 'op':
        if (t.v === '(') {
          this.i++;
          const n = this.ternary();
          this.expectOp(')');
          return n;
        }
        throw new ExpressionError(`Unexpected "${t.v}"`, t.pos);
      default:
        throw new ExpressionError('Unexpected end of expression', t.pos);
    }
  }
}

const BUILTIN_ARITY: Record<string, [number, number]> = {
  abs: [1, 1],
  min: [1, Infinity],
  max: [1, Infinity],
  avg: [1, Infinity],
  sum: [1, Infinity],
  round: [1, 2],
  floor: [1, 1],
  ceil: [1, 1],
  sqrt: [1, 1],
  pow: [2, 2],
  clamp: [3, 3],
  if: [3, 3],
  prev: [1, 1],
  isbad: [1, 1],
};

export interface CompiledExpression {
  source: string;
  ast: Node;
  /** Names of all referenced tags. */
  refs: string[];
}

/** Parses and statically checks an expression. Throws ExpressionError. */
export function compile(
  source: string,
  extraFunctions: ReadonlyMap<string, CalcFunction> = new Map(),
): CompiledExpression {
  const ast = new Parser(tokenize(source)).parse();
  const refs = new Set<string>();
  const walk = (n: Node): void => {
    switch (n.k) {
      case 'ref':
        refs.add(n.name);
        break;
      case 'un':
        walk(n.a);
        break;
      case 'bin':
        walk(n.a);
        walk(n.b);
        break;
      case 'cond':
        walk(n.c);
        walk(n.a);
        walk(n.b);
        break;
      case 'call': {
        const ar = BUILTIN_ARITY[n.fn];
        if (ar) {
          if (n.args.length < ar[0] || n.args.length > ar[1]) {
            throw new ExpressionError(
              `${n.fn}() takes ${ar[0] === ar[1] ? ar[0] : `${ar[0]}–${ar[1] === Infinity ? 'n' : ar[1]}`} argument(s)`,
              n.pos,
            );
          }
        } else if (!extraFunctions.has(n.fn)) {
          throw new ExpressionError(`Unknown function "${n.fn}"`, n.pos);
        }
        if ((n.fn === 'prev' || n.fn === 'isbad') && n.args[0]?.k !== 'ref') {
          throw new ExpressionError(`${n.fn}() requires a tag reference like {Tag}`, n.pos);
        }
        n.args.forEach(walk);
        break;
      }
      default:
    }
  };
  walk(ast);
  return { source, ast, refs: [...refs] };
}

export interface RefValue {
  value: TagValue;
  quality: Quality;
  subQuality?: SubQuality;
  /** Value before the most recent change. */
  prev?: TagValue;
}

export interface EvalContext {
  get(name: string): RefValue | undefined;
  functions?: ReadonlyMap<string, CalcFunction>;
}

export interface EvalResult {
  value: TagValue;
  quality: Quality;
  subQuality?: SubQuality;
}

const QUALITY_RANK: Record<Quality, number> = { good: 0, uncertain: 1, stale: 2, bad: 3 };

class EvalFailure extends Error {
  constructor(
    message: string,
    readonly sub: SubQuality,
  ) {
    super(message);
  }
}

/** Evaluates a compiled expression. Never throws: failures become bad quality. */
export function evaluate(expr: CompiledExpression, ctx: EvalContext): EvalResult {
  let worst: Quality = 'good';
  let worstSub: SubQuality | undefined;
  const note = (q: Quality, sub?: SubQuality) => {
    if (QUALITY_RANK[q] > QUALITY_RANK[worst]) {
      worst = q;
      worstSub = sub;
    }
  };

  const num = (v: TagValue, what: string): number => {
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    throw new EvalFailure(`${what} expects a number`, 'config_error');
  };
  const truthy = (v: TagValue): boolean => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    throw new EvalFailure('Logical operator expects a boolean or number', 'config_error');
  };

  const ev = (n: Node): TagValue => {
    switch (n.k) {
      case 'num':
      case 'str':
      case 'bool':
        return n.v;
      case 'null':
        return null;
      case 'ref': {
        const r = ctx.get(n.name);
        if (!r) throw new EvalFailure(`Unknown tag "${n.name}"`, 'config_error');
        note(r.quality, r.subQuality);
        if (r.quality === 'bad' || r.value === null) {
          throw new EvalFailure(`Tag "${n.name}" has no valid value`, r.subQuality ?? 'unknown');
        }
        return r.value;
      }
      case 'un': {
        const v = ev(n.a);
        return n.op === '-' ? -num(v, 'Unary minus') : !truthy(v);
      }
      case 'cond':
        return truthy(ev(n.c)) ? ev(n.a) : ev(n.b);
      case 'bin': {
        if (n.op === '&&') return truthy(ev(n.a)) && truthy(ev(n.b));
        if (n.op === '||') return truthy(ev(n.a)) || truthy(ev(n.b));
        const a = ev(n.a);
        const b = ev(n.b);
        switch (n.op) {
          case '==':
            return a === b;
          case '!=':
            return a !== b;
          case '+':
            if (typeof a === 'string' || typeof b === 'string') return String(a) + String(b);
            return num(a, '+') + num(b, '+');
          case '-':
            return num(a, '-') - num(b, '-');
          case '*':
            return num(a, '*') * num(b, '*');
          case '/': {
            const d = num(b, '/');
            if (d === 0) throw new EvalFailure('Division by zero', 'unknown');
            return num(a, '/') / d;
          }
          case '%': {
            const d = num(b, '%');
            if (d === 0) throw new EvalFailure('Modulo by zero', 'unknown');
            return num(a, '%') % d;
          }
          case '**':
            return num(a, '**') ** num(b, '**');
          case '<':
          case '<=':
          case '>':
          case '>=': {
            if (typeof a === 'string' && typeof b === 'string') {
              return n.op === '<' ? a < b : n.op === '<=' ? a <= b : n.op === '>' ? a > b : a >= b;
            }
            const x = num(a, n.op);
            const y = num(b, n.op);
            return n.op === '<' ? x < y : n.op === '<=' ? x <= y : n.op === '>' ? x > y : x >= y;
          }
          default:
            throw new EvalFailure(`Unknown operator ${n.op}`, 'config_error');
        }
      }
      case 'call': {
        if (n.fn === 'if')
          return truthy(ev(n.args[0] as Node)) ? ev(n.args[1] as Node) : ev(n.args[2] as Node);
        if (n.fn === 'prev' || n.fn === 'isbad') {
          const ref = n.args[0] as Extract<Node, { k: 'ref' }>;
          const r = ctx.get(ref.name);
          if (!r) throw new EvalFailure(`Unknown tag "${ref.name}"`, 'config_error');
          if (n.fn === 'isbad') return r.quality === 'bad' || r.value === null;
          note(r.quality, r.subQuality);
          if (r.prev === undefined || r.prev === null) {
            throw new EvalFailure(`No previous value for "${ref.name}"`, 'no_data');
          }
          return r.prev;
        }
        const args = n.args.map(ev);
        switch (n.fn) {
          case 'abs':
            return Math.abs(num(args[0] as TagValue, 'abs'));
          case 'min':
            return Math.min(...args.map((a) => num(a, 'min')));
          case 'max':
            return Math.max(...args.map((a) => num(a, 'max')));
          case 'sum':
            return args.reduce<number>((s, a) => s + num(a, 'sum'), 0);
          case 'avg':
            return args.reduce<number>((s, a) => s + num(a, 'avg'), 0) / args.length;
          case 'round': {
            const d = args[1] === undefined ? 0 : num(args[1], 'round');
            const f = 10 ** d;
            return Math.round(num(args[0] as TagValue, 'round') * f) / f;
          }
          case 'floor':
            return Math.floor(num(args[0] as TagValue, 'floor'));
          case 'ceil':
            return Math.ceil(num(args[0] as TagValue, 'ceil'));
          case 'sqrt': {
            const x = num(args[0] as TagValue, 'sqrt');
            if (x < 0) throw new EvalFailure('sqrt of a negative number', 'unknown');
            return Math.sqrt(x);
          }
          case 'pow':
            return num(args[0] as TagValue, 'pow') ** num(args[1] as TagValue, 'pow');
          case 'clamp':
            return Math.min(
              num(args[2] as TagValue, 'clamp'),
              Math.max(num(args[1] as TagValue, 'clamp'), num(args[0] as TagValue, 'clamp')),
            );
          default: {
            const f = ctx.functions?.get(n.fn);
            if (!f) throw new EvalFailure(`Unknown function "${n.fn}"`, 'config_error');
            try {
              return f(...args);
            } catch (e) {
              throw new EvalFailure(
                `${n.fn}() failed: ${e instanceof Error ? e.message : String(e)}`,
                'unknown',
              );
            }
          }
        }
      }
    }
  };

  try {
    const value = ev(expr.ast);
    if (typeof value === 'number' && !Number.isFinite(value)) {
      return { value: null, quality: 'bad', subQuality: 'unknown' };
    }
    return { value, quality: worst, ...(worstSub ? { subQuality: worstSub } : {}) };
  } catch (e) {
    if (e instanceof EvalFailure) {
      return { value: null, quality: 'bad', subQuality: e.sub };
    }
    throw e;
  }
}
