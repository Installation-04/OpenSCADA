/**
 * OpenSCADA plugin API, version 1.
 *
 * Semver applies to this package: breaking changes bump PLUGIN_API_VERSION and the package major.
 * Plugins declare the `apiVersion` they target in `openscada-plugin.json`.
 */

/** Major version of the plugin API implemented by this package. */
export const PLUGIN_API_VERSION = 1;

export type Quality = 'good' | 'uncertain' | 'bad' | 'stale';

/** Finer-grained reason attached to a quality other than `good`. */
export type SubQuality =
  | 'comm_failure'
  | 'not_connected'
  | 'out_of_range'
  | 'config_error'
  | 'sensor_fail'
  | 'no_data'
  | 'stale'
  | 'unknown';

export type TagValue = boolean | number | string | null;

export type TagType =
  'bool' | 'int16' | 'uint16' | 'int32' | 'uint32' | 'int64' | 'float32' | 'float64' | 'string';

export interface Logger {
  debug(msg: string, data?: Record<string, unknown>): void;
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
}

/** A driver-level address of one value (the meaning of `address` belongs to the driver). */
export interface ItemRef {
  address: string;
  type?: TagType;
}

export interface ItemResult {
  address: string;
  value: TagValue;
  quality: Quality;
  subQuality?: SubQuality;
  /** Source timestamp (ms since epoch) when the device provides one. */
  timestamp?: number;
}

/** A pushed update has the same shape as a read result. */
export type ItemUpdate = ItemResult;

export interface WriteOptions {
  /** Identifier of the actor, for diagnostics only; authorization happens in the core. */
  actor?: string;
}

export interface WriteResult {
  ok: boolean;
  error?: string;
}

export interface Subscription {
  unsubscribe(): Promise<void>;
}

export interface SubscribeOptions {
  /** Requested minimum update period, in milliseconds. */
  samplingMs?: number;
  /**
   * Called when the subscription can no longer deliver updates (link lost, session closed).
   * The core then reconnects the whole connection with backoff.
   */
  onError?: (error: Error) => void;
}

export interface BrowseNode {
  path: string;
  name: string;
  type?: TagType;
  /** True if the node has children that can be browsed. */
  hasChildren: boolean;
}

export interface DriverDiagnostics {
  /** Free-form protocol details, shown on the health page. */
  details?: Record<string, string | number | boolean>;
}

/**
 * Common contract of all drivers. A driver only speaks its protocol: reconnection with backoff,
 * quality handling on failures, polling schedule and timestamps are done by the core.
 */
export interface Driver {
  readonly info: { id: string; protocol: string };
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  read(items: ItemRef[]): Promise<ItemResult[]>;
  write(item: ItemRef, value: TagValue, options?: WriteOptions): Promise<WriteResult>;
  /** Optional push-style updates. If absent, the core polls with `read`. */
  subscribe?(
    items: ItemRef[],
    callback: (updates: ItemUpdate[]) => void,
    options?: SubscribeOptions,
  ): Promise<Subscription>;
  /** Optional discovery of addresses. */
  browse?(path?: string): Promise<BrowseNode[]>;
  diagnostics(): DriverDiagnostics;
}

export interface DriverContext {
  /** Connection name from the project configuration. */
  connectionName: string;
  logger: Logger;
  /** Current time in ms; injectable for deterministic tests. */
  now(): number;
}

export interface DriverFactory {
  /** Protocol identifier used in the `driver` field of a connection file, e.g. `modbus-tcp`. */
  protocol: string;
  /** JSON Schema of the connection's `options` object; the configuration is validated against it. */
  optionsSchema: Record<string, unknown>;
  /**
   * `file:` URL of the module whose default export is the plugin that registers this driver
   * (usually `import.meta.url` of the plugin entry point). Required to run the driver in a worker.
   */
  workerEntry?: string;
  /**
   * Where connections of this protocol run by default: `worker` isolates the driver in its own
   * worker thread (a crash, memory blow-up or blocked event loop cannot take the server down);
   * `inline` runs it in the server process. Default `inline`. A connection can override it with `isolation`.
   */
  defaultIsolation?: 'worker' | 'inline';
  create(context: DriverContext, options: Record<string, unknown>): Driver;
}

/** Description of one tag, as an integration sees it. */
export interface IntegrationTag {
  name: string;
  type: TagType;
  unit?: string;
  description?: string;
  access: 'read' | 'readwrite';
  min?: number;
  max?: number;
  groups: string[];
}

/** Current value of a tag. */
export interface IntegrationTagState {
  name: string;
  value: TagValue;
  quality: Quality;
  /** ms since epoch */
  timestamp: number;
}

/** What the server lets an integration do with tags. */
export interface IntegrationTags {
  list(): IntegrationTag[];
  state(name: string): IntegrationTagState | undefined;
  /** Called on every published change of any tag; returns the function that unsubscribes. */
  onChange(callback: (state: IntegrationTagState) => void): () => void;
  /**
   * Writes a tag through the server's write pipeline (type and range checks, driver write) and
   * records it in the audit trail as `integration:<name>`. The server refuses read-only tags,
   * tags that need a confirmation (`confirm`) and tags that need a role above `operator`.
   */
  write(name: string, value: TagValue): Promise<WriteResult>;
}

/** An alarm event as an integration sees it (journal entry: activation, acknowledgement, return, escalation). */
export interface IntegrationAlarmEvent {
  /** Journal id, increasing. */
  id: number;
  time: number;
  alarm: string;
  event: 'activate' | 'ack' | 'rtn' | 'rtn_ack' | 'escalate';
  priority: 'critical' | 'high' | 'medium' | 'low' | 'advisory';
  group?: string;
  description?: string;
  value?: TagValue;
  user?: string;
  comment?: string;
  /** Escalation target (an `escalate` event only), as written in the alarm's `escalate` list. */
  target?: string;
}

/** Read-only access to the alarm stream. */
export interface IntegrationAlarms {
  /** Called on every alarm event; returns the function that unsubscribes. */
  onEvent(callback: (event: IntegrationAlarmEvent) => void): () => void;
}

export interface IntegrationContext {
  /** Integration name from the project configuration. */
  name: string;
  logger: Logger;
  tags: IntegrationTags;
  /** Alarm events (added to plugin API v1 without breaking it: older integrations ignore it). */
  alarms: IntegrationAlarms;
  /** Directory of the project, to resolve relative file options (CA bundles…). */
  projectDir: string;
  now(): number;
}

/** A running integration (publishes data to, or takes commands from, an external system). */
export interface Integration {
  /** Connects; must not throw for a broker that is merely unreachable (retry internally). */
  start(): Promise<void>;
  stop(): Promise<void>;
  diagnostics(): DriverDiagnostics & { state?: 'connected' | 'connecting' | 'error' };
}

export interface IntegrationFactory {
  /** Identifier used in the `type` field of an integration file, e.g. `mqtt-publish`. */
  type: string;
  /** JSON Schema of the integration's `options` object; the configuration is validated against it. */
  optionsSchema: Record<string, unknown>;
  create(context: IntegrationContext, options: Record<string, unknown>): Integration;
}

/** Function usable in expressions (calculated tags, alarm conditions): `name(arg, …)`. */
export type CalcFunction = (...args: Array<TagValue>) => TagValue;

/** Who an identity provider says the user is. The server maps `groups` to a role; plugins never pick roles. */
export interface AuthIdentity {
  /** Stable user name (login name, `preferred_username`, …); the server prefixes it with the provider name. */
  name: string;
  /** Group names or identifiers the user belongs to. */
  groups: string[];
  displayName?: string;
}

export interface AuthProviderContext {
  /** Provider name from the project configuration. */
  name: string;
  logger: Logger;
  /** Environment of the server: where `…Env` options are resolved (secrets never live in files). */
  env: NodeJS.ProcessEnv;
  /** Directory of the project, to resolve relative file options (CA bundles…). */
  projectDir: string;
}

/** Checks a user name and a password typed in the login form (LDAP, RADIUS, …). */
export interface PasswordAuthProvider {
  kind: 'password';
  /**
   * Returns the identity when the credentials are valid, `undefined` when they are not.
   * Throws when the identity service itself cannot answer (the server reports "unavailable", not "wrong password").
   */
  authenticate(username: string, password: string): Promise<AuthIdentity | undefined>;
  close?(): Promise<void>;
}

/** A login that happens at an identity provider (OpenID Connect, SAML…). */
export interface RedirectAuthProvider {
  kind: 'redirect';
  /** Label for the login button. */
  label: string;
  /** Starts a login: the URL to send the browser to, and opaque data to hand back to `complete`. */
  begin(redirectUri: string): Promise<{ url: string; state: string; pending: unknown }>;
  /** Finishes the login with the query parameters the provider sent back. Throws when refused. */
  complete(
    params: Record<string, string>,
    pending: unknown,
    redirectUri: string,
  ): Promise<AuthIdentity>;
  close?(): Promise<void>;
}

export type AuthProvider = PasswordAuthProvider | RedirectAuthProvider;

export interface AuthProviderFactory {
  /** Identifier used in `type` of an entry of `auth.providers`, e.g. `ldap`. */
  type: string;
  /** JSON Schema of the provider's `options`; the configuration is validated against it. */
  optionsSchema: Record<string, unknown>;
  create(context: AuthProviderContext, options: Record<string, unknown>): AuthProvider;
}

/** What a plugin can contribute. */
export interface PluginHost {
  registerDriver(factory: DriverFactory): void;
  /** Adds a function to the expression language. Names are case-sensitive and must be unique. */
  registerFunction(name: string, fn: CalcFunction): void;
  /** Adds an integration type (files under `integrations/` select it with `type`). */
  registerIntegration(factory: IntegrationFactory): void;
  /** Adds an identity provider type (entries of `auth.providers` select it with `type`). */
  registerAuthProvider(factory: AuthProviderFactory): void;
}

export interface Plugin {
  register(host: PluginHost): void | Promise<void>;
}

export const PLUGIN_KINDS = [
  'driver',
  'widget',
  'integration',
  'store',
  'auth',
  'notifier',
  'calc-function',
] as const;
export type PluginKind = (typeof PLUGIN_KINDS)[number];

/** Content of `openscada-plugin.json`. */
export interface PluginManifest {
  id: string;
  version: string;
  apiVersion: number;
  kind: PluginKind;
  /** Entry point (ES module with a default export implementing `Plugin`), relative to the manifest. */
  main: string;
}

export function definePlugin(plugin: Plugin): Plugin {
  return plugin;
}
