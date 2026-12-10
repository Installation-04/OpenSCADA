import type { WriteOptions } from '@openscada/plugin-api';
import type { TagValue } from '@openscada/plugin-api';
import { coerceForWrite } from './coerce.js';
import { toRaw } from './scale.js';
import type { ConnectionRunner } from './connection.js';
import type { EventBus } from './events.js';
import type { TagRegistry } from './registry.js';

export interface WriteOutcome {
  ok: boolean;
  error?: string;
}

/**
 * Server-side write pipeline (milestone 1 subset): tag exists → writable → strict type check →
 * range check → connection up → driver write. Authorization, interlocks, confirmation and
 * durable audit are added in milestone 6; every attempt already emits a `write` event.
 */
export async function writeTag(
  ctx: {
    registry: TagRegistry;
    bus: EventBus;
    runner: (connection: string) => ConnectionRunner | undefined;
    now?: () => number;
  },
  req: { tag: string; value: unknown; actor: string },
): Promise<WriteOutcome> {
  const now = ctx.now ?? Date.now;
  const finish = (outcome: WriteOutcome, value: unknown): WriteOutcome => {
    ctx.bus.emit('write', {
      tag: req.tag,
      value: value as TagValue,
      actor: req.actor,
      ok: outcome.ok,
      ...(outcome.error ? { error: outcome.error } : {}),
      timestamp: now(),
    });
    return outcome;
  };

  const def = ctx.registry.def(req.tag);
  if (!def) return finish({ ok: false, error: 'Unknown tag' }, req.value);
  if (def.access !== 'readwrite')
    return finish({ ok: false, error: 'Tag is read-only' }, req.value);

  // With scaling the published value is a float in engineering units.
  const c = coerceForWrite(def.scaling ? 'float64' : def.type, req.value);
  if (!c.ok) return finish({ ok: false, error: c.error }, req.value);
  const value = c.value;
  if (typeof value === 'number') {
    if (def.min !== undefined && value < def.min) {
      return finish({ ok: false, error: `Value below minimum (${def.min})` }, value);
    }
    if (def.max !== undefined && value > def.max) {
      return finish({ ok: false, error: `Value above maximum (${def.max})` }, value);
    }
  }

  if (!def.connection) {
    ctx.registry.update(def.name, { value, quality: 'good' });
    return finish({ ok: true }, value);
  }

  let wire: TagValue = value;
  if (def.scaling && typeof value === 'number') {
    const raw = toRaw(value, def.scaling);
    const isInt = !['float32', 'float64'].includes(def.type);
    const rc = coerceForWrite(def.type, isInt ? Math.round(raw) : raw);
    if (!rc.ok)
      return finish(
        { ok: false, error: `Scaled value is out of the raw range: ${rc.error}` },
        value,
      );
    wire = rc.value;
  }

  const runner = ctx.runner(def.connection);
  if (!runner?.isConnected()) {
    return finish({ ok: false, error: 'Connection is not available' }, value);
  }
  try {
    const opts: WriteOptions = { actor: req.actor };
    const res = await runner
      .getDriver()
      .write({ address: def.address as string, type: def.type }, wire, opts);
    return finish(res.ok ? { ok: true } : { ok: false, error: res.error ?? 'Write failed' }, value);
  } catch (err) {
    return finish({ ok: false, error: err instanceof Error ? err.message : String(err) }, value);
  }
}
