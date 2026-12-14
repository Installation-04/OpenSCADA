import type {
  IntegrationContext,
  IntegrationTag,
  IntegrationTagState,
  TagValue,
  WriteResult,
} from '@openscada/plugin-api';
import { integrationWriteDenied } from '@openscada/core';

/** Minimal stand-in for the server's tag API, applying the same write policy. */
export class FakeTags {
  states = new Map<string, IntegrationTagState>();
  listeners = new Set<(s: IntegrationTagState) => void>();
  writes: Array<{ name: string; value: TagValue }> = [];
  defs: Array<IntegrationTag & { confirm?: boolean; writeRole?: string }> = [];

  add(def: Partial<IntegrationTag> & { name: string; type: IntegrationTag['type'] }, extra = {}) {
    this.defs.push({ access: 'read', groups: [], ...def, ...extra });
  }

  set(name: string, value: TagValue, quality: IntegrationTagState['quality'] = 'good') {
    const s = { name, value, quality, timestamp: Date.now() };
    this.states.set(name, s);
    for (const l of this.listeners) l(s);
  }

  context(name = 'test'): IntegrationContext {
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    return {
      name,
      logger,
      now: Date.now,
      tags: {
        list: () => this.defs,
        state: (n) => this.states.get(n),
        onChange: (cb) => {
          this.listeners.add(cb);
          return () => this.listeners.delete(cb);
        },
        write: async (n, v): Promise<WriteResult> => {
          const def = this.defs.find((d) => d.name === n);
          const denied = def ? integrationWriteDenied(def) : 'Unknown tag';
          if (denied) return { ok: false, error: denied };
          this.writes.push({ name: n, value: v });
          this.set(n, v);
          return { ok: true };
        },
      },
    };
  }
}

export async function waitFor(cond: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}
