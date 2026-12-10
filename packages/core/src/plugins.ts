import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  PLUGIN_API_VERSION,
  PLUGIN_KINDS,
  type DriverFactory,
  type Plugin,
  type PluginHost,
  type PluginManifest,
} from '@openscada/plugin-api';

export class PluginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginError';
  }
}

export function validateManifest(raw: unknown, where = 'manifest'): PluginManifest {
  const m = raw as Partial<PluginManifest> | null;
  if (!m || typeof m !== 'object') throw new PluginError(`${where}: not an object`);
  for (const k of ['id', 'version', 'main'] as const) {
    if (typeof m[k] !== 'string' || !m[k]) throw new PluginError(`${where}: "${k}" is required`);
  }
  if (!PLUGIN_KINDS.includes(m.kind as never)) {
    throw new PluginError(`${where}: "kind" must be one of ${PLUGIN_KINDS.join(', ')}`);
  }
  if (!Number.isInteger(m.apiVersion))
    throw new PluginError(`${where}: "apiVersion" must be an integer`);
  if (m.apiVersion !== PLUGIN_API_VERSION) {
    throw new PluginError(
      `${where}: plugin "${m.id}" targets plugin API v${m.apiVersion}, but this server provides v${PLUGIN_API_VERSION}`,
    );
  }
  return m as PluginManifest;
}

/** Registry that plugins contribute to; also the `PluginHost` handed to `Plugin.register`. */
export class PluginRegistry implements PluginHost {
  private drivers = new Map<string, DriverFactory>();
  readonly loaded: PluginManifest[] = [];

  registerDriver(factory: DriverFactory): void {
    if (this.drivers.has(factory.protocol)) {
      throw new PluginError(`Driver "${factory.protocol}" is already registered`);
    }
    this.drivers.set(factory.protocol, factory);
  }

  driver(protocol: string): DriverFactory | undefined {
    return this.drivers.get(protocol);
  }

  driverNames(): string[] {
    return [...this.drivers.keys()].sort();
  }

  async add(plugin: Plugin): Promise<void> {
    await plugin.register(this);
  }

  /** Loads a plugin directory containing `openscada-plugin.json` and an ES module entry point. */
  async loadFromDir(dir: string): Promise<PluginManifest> {
    const mf = path.join(dir, 'openscada-plugin.json');
    if (!existsSync(mf)) throw new PluginError(`${dir}: openscada-plugin.json not found`);
    const manifest = validateManifest(JSON.parse(readFileSync(mf, 'utf8')), mf);
    const entry = path.resolve(dir, manifest.main);
    if (!existsSync(entry))
      throw new PluginError(`${mf}: entry point "${manifest.main}" not found`);
    const mod = (await import(pathToFileURL(entry).href)) as { default?: Plugin };
    if (!mod.default || typeof mod.default.register !== 'function') {
      throw new PluginError(`${entry}: default export must be a plugin with register()`);
    }
    await this.add(mod.default);
    this.loaded.push(manifest);
    return manifest;
  }
}
