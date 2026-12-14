import type {
  Integration,
  IntegrationContext,
  IntegrationFactory,
  IntegrationTag,
  IntegrationTagState,
} from '@openscada/plugin-api';
import { handleCommand } from './publish.js';
import { linkProperties, MqttLink, type LinkOptions } from './link.js';
import { isNumeric, makeSelector, plainValue } from './util.js';

export interface HomeAssistantOptions extends LinkOptions {
  discoveryPrefix?: string;
  /** Used in topics and unique ids. Default: the integration name. */
  nodeId?: string;
  deviceName?: string;
  include?: string[];
  exclude?: string[];
  /** Expose writable tags as switch/number/text (default false: everything read-only). */
  commands?: boolean;
  version?: string;
}

export type Component = 'sensor' | 'binary_sensor' | 'switch' | 'number' | 'text';

export function componentFor(t: IntegrationTag, commands: boolean): Component {
  const rw = commands && t.access === 'readwrite';
  if (t.type === 'bool') return rw ? 'switch' : 'binary_sensor';
  if (t.type === 'string') return rw ? 'text' : 'sensor';
  return rw ? 'number' : 'sensor';
}

/** Home Assistant object ids allow [A-Za-z0-9_-]; collisions get a numeric suffix. */
export function objectIds(names: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const n of [...names].sort()) {
    const base = n.replace(/[^A-Za-z0-9_-]/g, '_');
    let id = base;
    for (let i = 2; used.has(id); i++) id = `${base}_${i}`;
    used.add(id);
    out.set(n, id);
  }
  return out;
}

export class HomeAssistantBridge implements Integration {
  private readonly link: MqttLink;
  private readonly prefix: string;
  private readonly node: string;
  private readonly base: string;
  private readonly select: (t: IntegrationTag) => boolean;
  private unsubscribe: (() => void) | undefined;
  private entities = new Map<string, { tag: IntegrationTag; id: string; component: Component }>();
  private commandTopics = new Map<string, IntegrationTag>();
  private accepted = 0;
  private refused = 0;

  constructor(
    private readonly ctx: IntegrationContext,
    private readonly o: HomeAssistantOptions,
    env?: Record<string, string | undefined>,
  ) {
    this.prefix = (o.discoveryPrefix ?? 'homeassistant').replace(/\/+$/, '');
    this.node = (o.nodeId ?? ctx.name).replace(/[^A-Za-z0-9_-]/g, '_');
    this.base = `openscada/${this.node}`;
    this.select = makeSelector({ include: o.include, exclude: o.exclude });
    this.link = new MqttLink(
      o,
      { topic: `${this.base}/status`, payload: 'offline' },
      { onConnect: () => this.onConnect(), onMessage: (t, p) => this.onMessage(t, p) },
      ctx.logger,
      env,
    );
  }

  async start(): Promise<void> {
    const tags = this.ctx.tags.list().filter(this.select);
    const ids = objectIds(tags.map((t) => t.name));
    this.entities = new Map(
      tags.map((t) => [
        t.name,
        { tag: t, id: ids.get(t.name) as string, component: componentFor(t, !!this.o.commands) },
      ]),
    );
    this.commandTopics = new Map();
    for (const e of this.entities.values())
      if (e.component === 'switch' || e.component === 'number' || e.component === 'text')
        this.commandTopics.set(this.topic(e.id, 'set'), e.tag);
    this.link.start();
    this.unsubscribe = this.ctx.tags.onChange((s) => this.onChange(s));
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    await this.link.stop([{ topic: `${this.base}/status`, payload: 'offline' }]);
  }

  diagnostics() {
    return {
      state: this.link.state,
      details: {
        entities: this.entities.size,
        published: this.link.published,
        commandsAccepted: this.accepted,
        commandsRefused: this.refused,
        ...(this.link.error ? { lastError: this.link.error } : {}),
      },
    };
  }

  private topic(id: string, leaf: 'state' | 'set' | 'availability'): string {
    return `${this.base}/${id}/${leaf}`;
  }

  /** Discovery config of one entity (field names from the Home Assistant MQTT documentation). */
  config(e: { tag: IntegrationTag; id: string; component: Component }): Record<string, unknown> {
    const t = e.tag;
    const cfg: Record<string, unknown> = {
      name: t.description || t.name,
      unique_id: `openscada_${this.node}_${e.id}`,
      state_topic: this.topic(e.id, 'state'),
      availability: [{ topic: `${this.base}/status` }, { topic: this.topic(e.id, 'availability') }],
      availability_mode: 'all',
      device: {
        identifiers: [`openscada_${this.node}`],
        name: this.o.deviceName ?? `OpenSCADA ${this.node}`,
        manufacturer: 'OpenSCADA',
        ...(this.o.version ? { sw_version: this.o.version } : {}),
      },
    };
    if (e.component === 'binary_sensor' || e.component === 'switch') {
      cfg.payload_on = 'ON';
      cfg.payload_off = 'OFF';
    }
    if (e.component === 'switch' || e.component === 'number' || e.component === 'text')
      cfg.command_topic = this.topic(e.id, 'set');
    if (e.component === 'sensor' && isNumeric(t)) cfg.state_class = 'measurement';
    if ((e.component === 'sensor' || e.component === 'number') && t.unit)
      cfg.unit_of_measurement = t.unit;
    if (e.component === 'number') {
      if (t.min !== undefined) cfg.min = t.min;
      if (t.max !== undefined) cfg.max = t.max;
      cfg.step = t.type === 'float32' || t.type === 'float64' ? 0.01 : 1;
      cfg.mode = 'box';
    }
    return cfg;
  }

  private statePayload(s: IntegrationTagState, e: { tag: IntegrationTag }): string {
    if (e.tag.type === 'bool') return s.value ? 'ON' : 'OFF';
    return plainValue(s.value);
  }

  private publishState(s: IntegrationTagState): void {
    const e = this.entities.get(s.name);
    if (!e) return;
    const ok = s.quality === 'good' && s.value !== null;
    this.link.publish(this.topic(e.id, 'availability'), ok ? 'online' : 'offline', true);
    if (ok) this.link.publish(this.topic(e.id, 'state'), this.statePayload(s, e), true);
  }

  private publishAll(): void {
    for (const e of this.entities.values()) {
      this.link.publish(
        `${this.prefix}/${e.component}/${this.node}/${e.id}/config`,
        JSON.stringify(this.config(e)),
        true,
      );
      const s = this.ctx.tags.state(e.tag.name);
      if (s) this.publishState(s);
    }
  }

  private onConnect(): void {
    this.link.publish(`${this.base}/status`, 'online', true);
    this.publishAll();
    this.link.subscribe([`${this.prefix}/status`, ...this.commandTopics.keys()]);
  }

  private onChange(s: IntegrationTagState): void {
    if (this.link.connected) this.publishState(s);
  }

  private onMessage(topic: string, payload: Buffer): void {
    if (topic === `${this.prefix}/status`) {
      // Home Assistant restarted: it has forgotten the entities.
      if (payload.toString('utf8') === 'online') this.publishAll();
      return;
    }
    const t = this.commandTopics.get(topic);
    if (!t) return;
    void handleCommand(this.ctx, t, payload.toString('utf8'), (ok) => {
      if (ok) this.accepted++;
      else this.refused++;
    });
  }
}

export const homeAssistantOptionsSchema = {
  type: 'object',
  required: ['url'],
  additionalProperties: false,
  properties: {
    ...linkProperties,
    discoveryPrefix: { type: 'string', minLength: 1, default: 'homeassistant' },
    nodeId: { type: 'string', pattern: '^[A-Za-z0-9_-]+$' },
    deviceName: { type: 'string' },
    include: { type: 'array', items: { type: 'string' } },
    exclude: { type: 'array', items: { type: 'string' } },
    commands: {
      description: 'Expose writable tags as switch/number/text entities (default: no).',
      type: 'boolean',
      default: false,
    },
    version: { type: 'string' },
  },
} as const;

export const homeAssistantFactory: IntegrationFactory = {
  type: 'homeassistant',
  optionsSchema: homeAssistantOptionsSchema,
  create: (ctx, o) => new HomeAssistantBridge(ctx, o as unknown as HomeAssistantOptions),
};
