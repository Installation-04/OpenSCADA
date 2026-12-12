import type { CalcFunction, Logger } from '@openscada/plugin-api';
import { normalizeRead } from './coerce.js';
import type { EventBus } from './events.js';
import { compile, evaluate, type CompiledExpression } from './expression.js';
import type { TagRegistry } from './registry.js';
import type { TagDef } from './types.js';

/**
 * Keeps calculated tags up to date: re-evaluates a tag whenever one of the tags it references
 * changes. Cycles are rejected when the project is loaded, so propagation always terminates.
 */
export class CalcEngine {
  private compiled = new Map<string, CompiledExpression>();
  private dependents = new Map<string, string[]>();
  private off: (() => void) | undefined;

  constructor(
    private readonly registry: TagRegistry,
    private readonly bus: EventBus,
    defs: TagDef[],
    private readonly functions: ReadonlyMap<string, CalcFunction>,
    private readonly logger: Logger,
  ) {
    for (const d of defs) {
      if (!d.expression) continue;
      const c = compile(d.expression, functions);
      this.compiled.set(d.name, c);
      for (const r of c.refs) this.dependents.set(r, [...(this.dependents.get(r) ?? []), d.name]);
    }
  }

  start(): void {
    this.off = this.bus.on('tag.changed', (s) => {
      for (const name of this.dependents.get(s.name) ?? []) this.recalc(name);
    });
    this.evaluateAll();
  }

  stop(): void {
    this.off?.();
  }

  /** Evaluates every calculated tag (used at start-up). Dependencies first. */
  evaluateAll(): void {
    for (const name of this.order()) this.recalc(name);
  }

  private recalc(name: string): void {
    const c = this.compiled.get(name);
    const def = this.registry.def(name);
    if (!c || !def) return;
    const r = evaluate(c, { get: (n) => this.registry.ref(n), functions: this.functions });
    if (r.quality === 'bad' && r.subQuality === 'config_error') {
      this.logger.warn('calculated tag evaluation error', { tag: name, expression: c.source });
    }
    this.registry.update(name, {
      value: r.value === null ? null : normalizeRead(def.type, r.value),
      quality: r.quality,
      ...(r.subQuality ? { subQuality: r.subQuality } : {}),
    });
  }

  private order(): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const visit = (n: string) => {
      if (seen.has(n)) return;
      seen.add(n);
      for (const r of this.compiled.get(n)?.refs ?? []) if (this.compiled.has(r)) visit(r);
      out.push(n);
    };
    for (const n of this.compiled.keys()) visit(n);
    return out;
  }
}

/** Finds a dependency cycle among calculated tags; returns the cycle path or undefined. */
export function findCalcCycle(calc: Map<string, string[]>): string[] | undefined {
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const dfs = (n: string): string[] | undefined => {
    state.set(n, 1);
    stack.push(n);
    for (const r of calc.get(n) ?? []) {
      if (!calc.has(r)) continue;
      if (state.get(r) === 1) return [...stack.slice(stack.indexOf(r)), r];
      if (!state.has(r)) {
        const c = dfs(r);
        if (c) return c;
      }
    }
    stack.pop();
    state.set(n, 2);
    return undefined;
  };
  for (const n of calc.keys()) {
    if (!state.has(n)) {
      const c = dfs(n);
      if (c) return c;
    }
  }
  return undefined;
}
