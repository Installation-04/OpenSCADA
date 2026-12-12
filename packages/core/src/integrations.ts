import type {
  Integration,
  IntegrationContext,
  IntegrationTag,
  IntegrationTagState,
  IntegrationTags,
  Logger,
  TagValue,
  WriteResult,
} from '@openscada/plugin-api';
import type { AuditStore } from './auth/audit.js';
import type { EventBus } from './events.js';
import type { PluginRegistry } from './plugins.js';
import { PluginError } from './plugins.js';
import type { TagRegistry } from './registry.js';
import type { IntegrationDef } from './types.js';
import type { WriteOutcome } from './write.js';

export interface IntegrationStatus {
  name: string;
  type: string;
  state: 'stopped' | 'connecting' | 'connected' | 'error';
  error?: string;
  details?: Record<string, string | number | boolean>;
}

/** Whether an integration may write a tag. Integrations cannot answer a confirmation prompt. */
export function integrationWriteDenied(def: {
  access: string;
  confirm?: boolean;
  writeRole?: string;
}): string | undefined {
  if (def.access !== 'readwrite') return 'Tag is read-only';
  if (def.confirm) return 'Tag requires a confirmation: not writable from an integration';
  if (def.writeRole && def.writeRole !== 'operator')
    return `Tag requires the ${def.writeRole} role: not writable from an integration`;
  return undefined;
}

interface Running {
  def: IntegrationDef;
  instance: Integration;
  state: IntegrationStatus['state'];
  error?: string;
}

/** Creates, starts and stops the integrations declared by the project. */
export class IntegrationManager {
  private readonly items: Running[] = [];

  constructor(
    defs: IntegrationDef[],
    private readonly deps: {
      plugins: PluginRegistry;
      registry: TagRegistry;
      bus: EventBus;
      audit: AuditStore;
      logger: Logger;
      projectDir: string;
      write: (tag: string, value: unknown, actor: string) => Promise<WriteOutcome>;
    },
  ) {
    for (const def of defs) {
      if (!def.enabled) continue;
      const factory = deps.plugins.integration(def.type);
      if (!factory) throw new PluginError(`Unknown integration type "${def.type}"`);
      const ctx: IntegrationContext = {
        name: def.name,
        logger: deps.logger,
        tags: this.tagsFor(def.name),
        alarms: {
          onEvent: (cb) =>
            deps.bus.on('alarm.event', (e) =>
              cb({
                id: e.id,
                time: e.time,
                alarm: e.alarm,
                event: e.event,
                priority: e.priority,
                ...(e.group !== undefined ? { group: e.group } : {}),
                ...(e.description !== undefined ? { description: e.description } : {}),
                ...(e.value !== undefined ? { value: e.value } : {}),
                ...(e.user !== undefined ? { user: e.user } : {}),
                ...(e.comment !== undefined ? { comment: e.comment } : {}),
                ...(e.target !== undefined ? { target: e.target } : {}),
              }),
            ),
        },
        projectDir: deps.projectDir,
        now: Date.now,
      };
      this.items.push({ def, instance: factory.create(ctx, def.options), state: 'stopped' });
    }
  }

  private tagsFor(integration: string): IntegrationTags {
    const { registry, bus, audit } = this.deps;
    const actor = `integration:${integration}`;
    return {
      list: (): IntegrationTag[] =>
        registry.defs().map((d) => ({
          name: d.name,
          type: d.type,
          ...(d.unit !== undefined ? { unit: d.unit } : {}),
          ...(d.description !== undefined ? { description: d.description } : {}),
          access: d.access,
          ...(d.min !== undefined ? { min: d.min } : {}),
          ...(d.max !== undefined ? { max: d.max } : {}),
          groups: d.groups,
        })),
      state: (name): IntegrationTagState | undefined => {
        const s = registry.get(name);
        return s && { name: s.name, value: s.value, quality: s.quality, timestamp: s.timestamp };
      },
      onChange: (cb) =>
        bus.on('tag.changed', (s) =>
          cb({ name: s.name, value: s.value, quality: s.quality, timestamp: s.timestamp }),
        ),
      write: async (name: string, value: TagValue): Promise<WriteResult> => {
        const def = registry.def(name);
        const denied = def ? integrationWriteDenied(def) : 'Unknown tag';
        const record = (ok: boolean, detail: string) =>
          audit
            .append({
              time: Date.now(),
              user: actor,
              action: ok ? 'write' : 'write_denied',
              target: name,
              ok,
              detail,
            })
            .catch(() => undefined);
        if (denied) {
          await record(false, denied);
          return { ok: false, error: denied };
        }
        const out = await this.deps.write(name, value, actor);
        await record(out.ok, out.ok ? `value ${String(value)}` : (out.error ?? 'failed'));
        return out.ok ? { ok: true } : { ok: false, error: out.error ?? 'Write failed' };
      },
    };
  }

  async start(): Promise<void> {
    await Promise.all(
      this.items.map(async (it) => {
        it.state = 'connecting';
        try {
          await it.instance.start();
          it.state = 'connected';
        } catch (err) {
          it.state = 'error';
          it.error = err instanceof Error ? err.message : String(err);
          this.deps.logger.error('integration failed to start', {
            integration: it.def.name,
            error: it.error,
          });
        }
      }),
    );
  }

  async stop(): Promise<void> {
    await Promise.all(
      this.items.map(async (it) => {
        try {
          await it.instance.stop();
        } catch (err) {
          this.deps.logger.warn('integration stop failed', {
            integration: it.def.name,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        it.state = 'stopped';
      }),
    );
  }

  status(): IntegrationStatus[] {
    return this.items.map((it) => {
      const d = it.instance.diagnostics();
      const state = it.state === 'error' ? 'error' : (d.state ?? it.state);
      return {
        name: it.def.name,
        type: it.def.type,
        state,
        ...(it.error ? { error: it.error } : {}),
        ...(d.details ? { details: d.details } : {}),
      };
    });
  }
}
