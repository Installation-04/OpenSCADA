import path from 'node:path';
import type { Logger, Plugin } from '@openscada/plugin-api';
import type { ConnectionStatus } from '@openscada/protocol';
import { AlarmEngine, MemoryJournal, type AlarmJournal } from './alarms.js';
import { CalcEngine } from './calc.js';
import { loadProject, loadProjectHeader } from './config/load.js';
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
  /** Where alarm events are recorded (default: in-memory). */
  journal?: AlarmJournal;
  /** Stale detection check period, ms (default 500). */
  staleCheckMs?: number;
}

export class Runtime {
  readonly bus = new EventBus();
  readonly registry: TagRegistry;
  readonly runners = new Map<string, ConnectionRunner>();
  readonly journal: AlarmJournal;
  readonly calc: CalcEngine;
  readonly alarms: AlarmEngine;
  private staleTimer: NodeJS.Timeout | undefined;
  private started = false;

  private constructor(
    readonly project: LoadedProject,
    readonly pluginRegistry: PluginRegistry,
    private readonly opts: RuntimeOptions,
    readonly logger: Logger,
  ) {
    this.registry = new TagRegistry(this.bus);
    this.journal = opts.journal ?? new MemoryJournal();
    this.calc = new CalcEngine(
      this.registry,
      this.bus,
      project.tags,
      pluginRegistry.functions,
      logger,
    );
    this.alarms = new AlarmEngine(
      {
        registry: this.registry,
        bus: this.bus,
        journal: this.journal,
        functions: pluginRegistry.functions,
        logger,
      },
      project.alarms,
    );
  }

  /** Loads plugins and the project (validated), builds the runtime. Does not start acquisition. */
  static async create(opts: RuntimeOptions): Promise<Runtime> {
    const logger = opts.logger ?? silentLogger;
    const plugins = new PluginRegistry();
    for (const p of opts.plugins ?? []) await plugins.add(p);
    // Extra plugin directories are declared by the project file; load them before the full load
    // so their drivers and functions are known to the validation.
    const header = loadProjectHeader(opts.projectDir);
    for (const dir of header.plugins) {
      await plugins.loadFromDir(path.resolve(opts.projectDir, dir));
    }
    const project = loadProject(opts.projectDir, {
      knownDrivers: plugins.driverNames(),
      knownFunctions: plugins.functions,
    });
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
    this.calc.start();
    this.alarms.start();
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
    this.alarms.stop();
    this.calc.stop();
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
