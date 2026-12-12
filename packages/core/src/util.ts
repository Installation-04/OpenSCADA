import path from 'node:path';
import type { Logger } from '@openscada/plugin-api';

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** Parses `500`, `"500ms"`, `"2s"`, `"1.5m"` into milliseconds. */
export function parseDuration(value: number | string): number {
  if (typeof value === 'number') return value;
  const m = /^([0-9]+(?:\.[0-9]+)?)(ms|s|m|h|d)$/.exec(value);
  if (!m) throw new Error(`Invalid duration: ${value}`);
  return Math.round(Number(m[1]) * (UNIT_MS[m[2] as string] as number));
}

export const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

export function consoleLogger(prefix = 'openscada'): Logger {
  const log =
    (level: 'debug' | 'info' | 'warn' | 'error') => (msg: string, data?: Record<string, unknown>) =>
      console[level === 'debug' ? 'log' : level](
        `[${prefix}] ${level.toUpperCase()} ${msg}${data ? ' ' + JSON.stringify(data) : ''}`,
      );
  return { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
}

/** Exponential backoff with jitter: base·2^attempt capped at max, ±20 %. */
export function backoffDelay(attempt: number, baseMs = 500, maxMs = 30_000, rnd = Math.random) {
  const raw = Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 20));
  return Math.round(raw * (0.8 + rnd() * 0.4));
}

/**
 * Resolves a path from the project configuration. Relative paths are relative to the project
 * directory, except that when `OPENSCADA_DATA_DIR` is set a path under `data/` (the default
 * location of the database and the users file) is relative to that directory instead. This lets
 * a container keep configuration (`/project`) and data (`/data`) on separate volumes.
 */
export function resolveProjectPath(
  projectDir: string,
  p: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const dataDir = env['OPENSCADA_DATA_DIR'];
  if (dataDir && !path.isAbsolute(p)) {
    const m = /^data[\\/](.*)$/.exec(p);
    if (m) return path.resolve(dataDir, m[1]!);
  }
  return path.resolve(projectDir, p);
}
