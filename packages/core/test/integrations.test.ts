import { afterEach, describe, expect, it } from 'vitest';
import {
  definePlugin,
  type Driver,
  type DriverFactory,
  type Integration,
  type IntegrationContext,
  type IntegrationFactory,
  type ItemRef,
  type TagValue,
} from '@openscada/plugin-api';
import type { ConfigError } from '../src/index.js';
import { Runtime, loadProject } from '../src/index.js';
import { makeProject } from './helpers.js';

const written: Array<[string, TagValue]> = [];
const driver: Driver = {
  info: { id: 'fake', protocol: 'fake' },
  async connect() {},
  async disconnect() {},
  async read(items: ItemRef[]) {
    return items.map((i) => ({ address: i.address, value: 1, quality: 'good' as const }));
  },
  async write(item: ItemRef, value: TagValue) {
    written.push([item.address, value]);
    return { ok: true };
  },
  diagnostics: () => ({}),
};
const driverFactory: DriverFactory = { protocol: 'fake', optionsSchema: {}, create: () => driver };

let ctx: IntegrationContext | undefined;
let started = 0;
let stopped = 0;
const integrationFactory: IntegrationFactory = {
  type: 'probe',
  optionsSchema: {
    type: 'object',
    required: ['target'],
    additionalProperties: false,
    properties: { target: { type: 'string' } },
  },
  create(c): Integration {
    ctx = c;
    return {
      async start() {
        started++;
      },
      async stop() {
        stopped++;
      },
      diagnostics: () => ({ state: 'connected', details: { probe: 1 } }),
    };
  },
};
const plugin = definePlugin({
  register(h) {
    h.registerDriver(driverFactory);
    h.registerIntegration(integrationFactory);
  },
});

const FILES: Record<string, string> = {
  'openscada.yaml': 'schema: openscada/project/v1\nname: T\n',
  'connections/c.yaml': 'schema: openscada/connection/v1\nname: c\ndriver: fake\n',
  'tags/t.yaml': `schema: openscada/tags/v1
tags:
  - { name: Ro, connection: c, address: ro, type: float32, scan: 100ms }
  - { name: Rw, connection: c, address: rw, type: float32, scan: 100ms, access: readwrite }
  - { name: Crit, connection: c, address: crit, type: bool, scan: 100ms, access: readwrite, confirm: true }
  - { name: Eng, connection: c, address: eng, type: float32, scan: 100ms, access: readwrite, writeRole: engineer }
`,
  'integrations/p.yaml':
    'schema: openscada/integration/v1\nname: p\ntype: probe\noptions: { target: x }\n',
};

let rt: Runtime | undefined;
afterEach(async () => {
  await rt?.stop();
  rt = undefined;
  written.length = 0;
  started = stopped = 0;
});

describe('integrations', () => {
  it('starts, reports status and stops with the runtime', async () => {
    rt = await Runtime.create({ projectDir: makeProject(FILES), plugins: [plugin] });
    rt.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(started).toBe(1);
    expect(rt.integrationStatus()).toEqual([
      { name: 'p', type: 'probe', state: 'connected', details: { probe: 1 } },
    ]);
    await rt.stop();
    rt = undefined;
    expect(stopped).toBe(1);
  });

  it('lists tags and routes writes through the policy, auditing as integration:<name>', async () => {
    rt = await Runtime.create({ projectDir: makeProject(FILES), plugins: [plugin] });
    rt.start();
    await new Promise((r) => setTimeout(r, 200));
    const tags = ctx!.tags;
    expect(tags.list().map((t) => t.name)).toEqual(['Ro', 'Rw', 'Crit', 'Eng']);
    expect(tags.state('Ro')?.quality).toBe('good');

    expect(await tags.write('Rw', 5)).toEqual({ ok: true });
    expect(written).toEqual([['rw', 5]]);
    for (const n of ['Ro', 'Crit', 'Eng', 'Nope']) expect((await tags.write(n, 1)).ok).toBe(false);
    expect(written).toHaveLength(1);

    const trail = await rt.audit.query({ limit: 50 });
    const mine = trail.filter((e) => e.user === 'integration:p');
    expect(mine.filter((e) => e.action === 'write' && e.ok)).toHaveLength(1);
    expect(mine.filter((e) => e.action === 'write_denied')).toHaveLength(4);
  });

  it('a throwing start does not stop the runtime', async () => {
    const bad = definePlugin({
      register(h) {
        h.registerDriver(driverFactory);
        h.registerIntegration({
          ...integrationFactory,
          create: () => ({
            async start() {
              throw new Error('boom');
            },
            async stop() {},
            diagnostics: () => ({}),
          }),
        });
      },
    });
    rt = await Runtime.create({ projectDir: makeProject(FILES), plugins: [bad] });
    rt.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(rt.integrationStatus()[0]).toMatchObject({ state: 'error', error: 'boom' });
    expect(rt.registry.get('Ro')).toBeDefined();
  });
});

describe('integration configuration', () => {
  const load = (files: Record<string, string>, known = ['probe']) =>
    loadProject(makeProject(files), {
      knownDrivers: ['fake'],
      knownIntegrations: known,
      integrationSchemas: new Map([['probe', integrationFactory.optionsSchema]]),
    });
  const errors = (fn: () => unknown): string => {
    try {
      fn();
    } catch (e) {
      return JSON.stringify((e as { errors?: ConfigError[] }).errors ?? String(e));
    }
    return '';
  };

  it('accepts a valid integration', () => {
    expect(load(FILES).integrations).toHaveLength(1);
  });
  it('rejects an unknown type', () => {
    expect(errors(() => load(FILES, []))).toMatch(/probe/);
  });
  it('validates options against the integration schema', () => {
    const bad = {
      ...FILES,
      'integrations/p.yaml': FILES['integrations/p.yaml']!.replace('target: x', 'wrong: 1'),
    };
    expect(errors(() => load(bad))).toMatch(/target|wrong/);
  });
  it('rejects duplicate names', () => {
    const dup = { ...FILES, 'integrations/q.yaml': FILES['integrations/p.yaml']! };
    expect(errors(() => load(dup))).toMatch(/Duplicate|duplicate/);
  });
});
