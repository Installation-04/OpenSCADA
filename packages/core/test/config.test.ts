import { describe, expect, it } from 'vitest';
import { ConfigError, loadProject } from '../src/index.js';
import { BASE_PROJECT, makeProject } from './helpers.js';

const tags = (body: string) => `schema: openscada/tags/v1\ntags:\n${body}`;

describe('loadProject', () => {
  it('loads a valid project with defaults', () => {
    const dir = makeProject({
      ...BASE_PROJECT,
      'tags/a.yaml': tags(
        '  - name: Tank/Level\n    connection: sim\n    address: lvl\n    type: float32\n    scan: 500ms\n    range: { min: 0, max: 100 }\n  - name: Mode\n    type: bool\n    access: readwrite\n    initial: false\n',
      ),
    });
    const p = loadProject(dir);
    expect(p.project.server).toEqual({ host: '127.0.0.1', port: 8080 });
    expect(p.tags).toHaveLength(2);
    expect(p.tags[0]).toMatchObject({
      name: 'Tank/Level',
      scanMs: 500,
      min: 0,
      max: 100,
      access: 'read',
    });
    expect(p.tags[1]).toMatchObject({ name: 'Mode', access: 'readwrite', initial: false });
  });

  it('reports file, line and path for schema errors', () => {
    const dir = makeProject({
      ...BASE_PROJECT,
      'tags/a.yaml': tags('  - name: A\n    type: float99\n'),
    });
    try {
      loadProject(dir);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const issue = (e as ConfigError).issues[0]!;
      expect(issue.file).toBe('tags/a.yaml');
      expect(issue.path).toBe('/tags/0/type');
      expect(issue.line).toBe(4);
      expect(issue.message).toContain('float32');
    }
  });

  it('detects semantic errors: duplicates, unknown connection, missing address, bad range', () => {
    const dir = makeProject({
      ...BASE_PROJECT,
      'tags/a.yaml': tags(
        [
          '  - { name: A, type: bool, initial: true }',
          '  - { name: A, type: bool, initial: true }',
          '  - { name: B, type: float32, connection: nope, address: x }',
          '  - { name: C, type: float32, connection: sim }',
          '  - { name: D, type: float32, range: { min: 5, max: 1 } }',
          '  - { name: E, type: float32, connection: sim, address: e, scan: 10ms }',
        ].join('\n'),
      ),
    });
    const messages = (() => {
      try {
        loadProject(dir);
        return [];
      } catch (e) {
        return (e as ConfigError).issues.map((i) => i.message);
      }
    })();
    expect(messages.join('\n')).toMatch(/duplicate tag "A"/);
    expect(messages.join('\n')).toMatch(/unknown connection "nope"/);
    expect(messages.join('\n')).toMatch(/requires "address"/);
    expect(messages.join('\n')).toMatch(/range\.min must be/);
    expect(messages.join('\n')).toMatch(/at least 50 ms/);
  });

  it('rejects unknown drivers when the list of known drivers is given', () => {
    const dir = makeProject({ ...BASE_PROJECT });
    expect(() => loadProject(dir, { knownDrivers: ['other'] })).toThrow(/unknown driver "fake"/);
  });

  it('rejects screens bound to unknown tags and unknown properties', () => {
    const dir = makeProject({
      ...BASE_PROJECT,
      'screens/s.json': JSON.stringify({
        schema: 'openscada/screen/v1',
        name: 's',
        width: 400,
        height: 300,
        widgets: [
          { id: 'w', type: 'value', x: 0, y: 0, w: 10, h: 10, props: { tag: 'Missing' }, bogus: 1 },
        ],
      }),
    });
    try {
      loadProject(dir);
      expect.unreachable();
    } catch (e) {
      const msgs = (e as ConfigError).issues.map((i) => i.message);
      expect(msgs.some((m) => m.includes('unknown property "bogus"'))).toBe(true);
    }
  });

  it('fails clearly when the project file is missing', () => {
    expect(() => loadProject(makeProject({}))).toThrow(/Project file not found/);
  });

  describe('storage section', () => {
    const load = (storage: string) =>
      loadProject(
        makeProject({
          ...BASE_PROJECT,
          'openscada.yaml': `schema: openscada/project/v1\nname: T\nstorage:\n${storage}\n`,
        }),
      ).project.storage;
    const fails = (storage: string) => {
      try {
        load(storage);
      } catch (e) {
        return (e as ConfigError).message;
      }
      return '';
    };

    it('defaults for postgres', () => {
      expect(
        load('  driver: postgres\n  postgres: { database: scada, user: u, passwordEnv: PW }'),
      ).toMatchObject({
        driver: 'postgres',
        postgres: {
          host: 'localhost',
          port: 5432,
          database: 'scada',
          user: 'u',
          passwordEnv: 'PW',
          ssl: 'disable',
          schema: 'public',
          poolSize: 4,
          timescale: false,
        },
      });
    });
    it('accepts a URL taken from the environment', () => {
      expect(
        load('  driver: postgres\n  postgres: { urlEnv: DATABASE_URL, timescale: true }')?.postgres,
      ).toMatchObject({ urlEnv: 'DATABASE_URL', timescale: true });
    });
    it('requires the postgres block, and a database or urlEnv', () => {
      expect(fails('  driver: postgres')).toMatch(/postgres/);
      expect(fails('  driver: postgres\n  postgres: { host: h }')).not.toBe('');
    });
    it('has no field for a password: only the name of an environment variable', () => {
      expect(fails('  driver: postgres\n  postgres: { database: d, password: secret }')).not.toBe(
        '',
      );
      expect(fails('  driver: postgres\n  postgres: { database: d, passwordEnv: "a b" }')).not.toBe(
        '',
      );
    });
    it('keeps sqlite as it was', () => {
      expect(load('  driver: sqlite')).toMatchObject({
        driver: 'sqlite',
        path: 'data/openscada.db',
      });
    });
  });
});
