import path from 'node:path';
import type { Logger, Plugin } from '@openscada/plugin-api';
import type { ConnectionStatus, StorageStatus } from '@openscada/protocol';
import { AlarmEngine, MemoryJournal, type AlarmJournal } from './alarms.js';
import { CalcEngine } from './calc.js';
import { loadProject, loadProjectHeader } from './config/load.js';
import { ConnectionRunner, type ConnectionOptions } from './connection.js';
import { EventBus } from './events.js';
import { HistoryRecorder } from './history.js';
import { IntegrationManager, type IntegrationStatus } from './integrations.js';
import { PluginError, PluginRegistry } from './plugins.js';
import { WorkerDriver } from './worker/worker-driver.js';
import { TagRegistry } from './registry.js';
import { MemoryAudit, type AuditStore } from './auth/audit.js';
import type { Storage, StorageFactory } from './storage.js';
import type { LoadedProject, StorageConfig } from './types.js';
import { silentLogger } from './util.js';
import { writeTag, type WriteOutcome } from './write.js';

export interface RuntimeOptions {
  projectDir: string;
  /** Plugins provided programmatically (built-ins). */
  plugins?: Plugin[];
  logger?: Logger;
  connection?: ConnectionOptions;
  /** Where alarm events are recorded (default: the storage's journal, else in memory). */
  journal?: AlarmJournal;
  /** Opens the persistence layer described by the project's `storage` section. */
  storage?: StorageFactory;
  /** Overrides the project's `storage` section (tests, CLI flags). */
  storageConfig?: StorageConfig;
  /** Stale detection check period, ms (default 500). */
  staleCheckMs?: number;
}

export class Runtime {
  readonly bus = new EventBus();
  readonly registry: TagRegistry;
  readonly runners = new Map<string, ConnectionRunner>();
  readonly journal: AlarmJournal;
  /** Audit trail: the storage's table, else a bounded in-memory list. */
  readonly audit: AuditStore;
  readonly calc: CalcEngine;
  readonly alarms: AlarmEngine;
  readonly recorder: HistoryRecorder | undefined;
  /** Integrations declared in `integrations/` (MQTT publishing, Home Assistant, …). */
  readonly integrations: IntegrationManager;
  /** Undefined when nothing is persisted (no `storage` section). */
  readonly storage: Storage | undefined;
  private pruneTimer: NodeJS.Timeout | undefined;
  private offAlarmState: (() => void) | undefined;
  private alarmStateWrites: Promise<void> = Promise.resolve();
  private staleTimer: NodeJS.Timeout | undefined;
  private started = false;

  private constructor(
    readonly project: LoadedProject,
    readonly pluginRegistry: PluginRegistry,
    private readonly opts: RuntimeOptions,
    readonly logger: Logger,
    storage?: Storage,
  ) {
    this.registry = new TagRegistry(this.bus);
    this.storage = storage;
    this.journal = opts.journal ?? storage?.journal ?? new MemoryJournal();
    this.audit = storage?.audit ?? new MemoryAudit();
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
    this.integrations = new IntegrationManager(project.integrations, {
      plugins: pluginRegistry,
      registry: this.registry,
      bus: this.bus,
      audit: this.audit,
      logger,
      projectDir: project.dir,
      write: (tag, value, actor) => this.write(tag, value, actor),
    });
    if (storage) {
      this.recorder = new HistoryRecorder({
        registry: this.registry,
        bus: this.bus,
        store: storage.historian,
        tags: project.tags,
        logger,
      });
    }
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
      driverSchemas: plugins.driverSchemas(),
      knownFunctions: plugins.functions,
      knownIntegrations: plugins.integrationTypes(),
      integrationSchemas: plugins.integrationSchemas(),
      knownAuthProviders: plugins.authProviderTypes(),
      authProviderSchemas: plugins.authProviderSchemas(),
    });
    const storageCfg = opts.storageConfig ?? project.project.storage;
    const storage =
      storageCfg && opts.storage
        ? await opts.storage(storageCfg, { projectDir: project.dir, logger })
        : undefined;
    if (storageCfg && !opts.storage)
      logger.warn('project declares storage but no storage factory was provided; using memory');
    let rt: Runtime;
    try {
      rt = new Runtime(project, plugins, opts, logger, storage);
      if (storage) {
        const saved = await storage.alarmState.load();
        const lastId = (await rt.journal.lastId?.()) ?? 0;
        const n = rt.alarms.restore(saved, lastId);
        if (n > 0) logger.info('restored alarm state', { alarms: n });
      }
    } catch (err) {
      await storage?.close().catch(() => undefined);
      throw err;
    }
    for (const t of project.tags) rt.registry.define(t);

    for (const c of project.connections) {
      if (!c.enabled) continue;
      const factory = rt.pluginRegistry.driver(c.driver);
      if (!factory) throw new PluginError(`Unknown driver "${c.driver}"`);
      const isolation = c.isolation ?? factory.defaultIsolation ?? 'inline';
      if (isolation === 'worker' && !factory.workerEntry)
        throw new PluginError(
          `Driver "${c.driver}" cannot run in a worker (it declares no workerEntry); set "isolation: inline" on connection "${c.name}"`,
        );
      const driver =
        isolation === 'worker'
          ? new WorkerDriver({
              entry: factory.workerEntry as string,
              protocol: c.driver,
              connectionName: c.name,
              options: c.options,
              logger,
            })
          : factory.create({ connectionName: c.name, logger, now: Date.now }, c.options);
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
    if (this.storage) this.startPersistence(this.storage);
    for (const r of this.runners.values()) r.start();
    void this.integrations.start();
    this.staleTimer = setInterval(
      () => this.registry.checkStale((d) => Math.max(3 * d.scanMs, 2000)),
      this.opts.staleCheckMs ?? 500,
    );
    this.staleTimer.unref();
  }

  async stop(): Promise<void> {
    if (!this.started) {
      // Never started (e.g. startup refused): still release the storage handle.
      await this.storage?.close();
      return;
    }
    this.started = false;
    clearInterval(this.staleTimer);
    this.alarms.stop();
    this.calc.stop();
    await this.integrations.stop();
    await Promise.all([...this.runners.values()].map((r) => r.stop()));
    clearInterval(this.pruneTimer);
    this.offAlarmState?.();
    await this.recorder?.stop();
    await this.alarmStateWrites;
    await this.storage?.close();
  }

  private startPersistence(storage: Storage): void {
    // Alarm state is written on every change, in order; failures are logged, never thrown.
    this.offAlarmState = this.bus.on('alarm.changed', (snap) => {
      this.alarmStateWrites = this.alarmStateWrites
        .then(() => storage.alarmState.save(snap))
        .catch((err: unknown) =>
          this.logger.error('alarm state write failed', {
            alarm: snap.name,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
    });
    this.recorder?.start();
    const retention = (this.opts.storageConfig ?? this.project.project.storage)?.retention;
    if (
      retention &&
      (retention.historyMs > 0 || retention.journalMs > 0 || retention.auditMs > 0)
    ) {
      const prune = () =>
        storage.prune(retention).then(
          (n) => {
            if (n.history || n.journal || n.audit) this.logger.info('storage pruned', { ...n });
          },
          (err: unknown) =>
            this.logger.error('storage prune failed', {
              error: err instanceof Error ? err.message : String(err),
            }),
        );
      void prune();
      this.pruneTimer = setInterval(() => void prune(), 3_600_000);
      this.pruneTimer.unref();
    }
  }

  async storageStatus(): Promise<StorageStatus> {
    const rec = this.recorder?.stats();
    const base = { queued: rec?.queued ?? 0, dropped: rec?.dropped ?? 0 };
    if (!this.storage) return { driver: 'memory', ...base };
    let extra: Awaited<ReturnType<Storage['status']>> = {};
    let err: string | undefined = rec?.lastError;
    try {
      extra = await this.storage.status();
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    return {
      driver: this.storage.driver,
      location: this.storage.location,
      ...extra,
      ...base,
      ...(err ? { lastError: err } : {}),
    };
  }

  integrationStatus(): IntegrationStatus[] {
    return this.integrations.status();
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
