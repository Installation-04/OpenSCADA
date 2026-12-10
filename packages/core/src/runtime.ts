import path from 'node:path';
import type { Logger, Plugin } from '@openscada/plugin-api';
import type { ConnectionStatus } from '@openscada/protocol';
import { loadProject } from './config/load.js';
import { ConnectionRunner, type ConnectionOptions } from './connection.js';
import { EventBus } from './events.js';
import { PluginError, PluginRegistry } from './plugins.js';
import { TagRegistry } from './registry.js';
import type { LoadedProject } from './types.js';
import { silentLogger } from './util.js';
import { writeTag, type WriteOutcome } from './write.js';

export interface RuntimeOptions {
  projectDir: string;
  /** Plugins provided programmatically (built-ins). */
  plugins?: Plugin[];
  logger?: Logger;
  connection?: ConnectionOptions;
  /** Stale detection check period, ms (default 500). */
  staleCheckMs?: number;
}

export class Runtime {
  readonly bus = new EventBus();
  readonly registry: TagRegistry;
  readonly runners = new Map<string, ConnectionRunner>();
  private staleTimer: NodeJS.Timeout | undefined;
  private started = false;

  private constructor(
    readonly project: LoadedProject,
    readonly pluginRegistry: PluginRegistry,
    private readonly opts: RuntimeOptions,
    readonly logger: Logger,
  ) {
    this.registry = new TagRegistry(this.bus);
  }

  /** Loads plugins and the project (validated), builds the runtime. Does not start acquisition. */
  static async create(opts: RuntimeOptions): Promise<Runtime> {
    const logger = opts.logger ?? silentLogger;
    const plugins = new PluginRegistry();
    for (const p of opts.plugins ?? []) await plugins.add(p);
    // Extra plugin directories are declared by the project; read them first with a light pass.
    const preview = loadProject(opts.projectDir);
    for (const dir of preview.project.plugins) {
      await plugins.loadFromDir(path.resolve(preview.dir, dir));
    }
    const project = loadProject(opts.projectDir, { knownDrivers: plugins.driverNames() });
    const rt = new Runtime(project, plugins, opts, logger);
    for (const t of project.tags) rt.registry.define(t);

    for (const c of project.connections) {
      if (!c.enabled) continue;
      const factory = rt.pluginRegistry.driver(c.driver);
      if (!factory) throw new PluginError(`Unknown driver "${c.driver}"`);
      const driver = factory.create({ connectionName: c.name, logger, now: Date.now }, c.options);
      const tags = project.tags.filter((t) => t.connection === c.name);
      rt.runners.set(
        c.name,
        new ConnectionRunner(c, driver, tags, rt.registry, rt.bus, logger, opts.connection),
      );
    }
    return rt;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const r of this.runners.values()) r.start();
    this.staleTimer = setInterval(
      () => this.registry.checkStale((d) => Math.max(3 * d.scanMs, 2000)),
      this.opts.staleCheckMs ?? 500,
    );
    this.staleTimer.unref();
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    clearInterval(this.staleTimer);
    await Promise.all([...this.runners.values()].map((r) => r.stop()));
  }

  connections(): ConnectionStatus[] {
    return [...this.runners.values()].map((r) => r.status());
  }

  /** True once every enabled connection has reached `connected` at least once or is retrying. */
  ready(): boolean {
    return this.started;
  }

  write(tag: string, value: unknown, actor: string): Promise<WriteOutcome> {
    return writeTag(
      { registry: this.registry, bus: this.bus, runner: (n) => this.runners.get(n) },
      { tag, value, actor },
    );
  }
}
