import { describe, expect, it } from 'vitest';
import { PluginRegistry, validateManifest } from '../src/index.js';
import { makeProject } from './helpers.js';

const manifest = (over: object = {}) => ({
  id: 'x',
  version: '1.0.0',
  apiVersion: 1,
  kind: 'driver',
  main: 'index.mjs',
  ...over,
});

describe('plugin manifest', () => {
  it('accepts a valid manifest', () => {
    expect(validateManifest(manifest()).id).toBe('x');
  });
  it('refuses an incompatible API version with an explanation', () => {
    expect(() => validateManifest(manifest({ apiVersion: 2 }))).toThrow(/targets plugin API v2/);
  });
  it('refuses unknown kinds and missing fields', () => {
    expect(() => validateManifest(manifest({ kind: 'weird' }))).toThrow(/kind/);
    expect(() => validateManifest(manifest({ id: '' }))).toThrow(/id/);
  });
});

describe('PluginRegistry.loadFromDir', () => {
  it('loads a plugin from a directory and registers its driver', async () => {
    const dir = makeProject({
      'openscada-plugin.json': JSON.stringify(manifest()),
      'index.mjs': `export default { register(h) { h.registerDriver({ protocol: 'ext', optionsSchema: {}, create() { return {}; } }); } };`,
    });
    const reg = new PluginRegistry();
    const m = await reg.loadFromDir(dir);
    expect(m.id).toBe('x');
    expect(reg.driverNames()).toEqual(['ext']);
  });
  it('rejects duplicate protocols and bad entry points', async () => {
    const reg = new PluginRegistry();
    const f = { protocol: 'p', optionsSchema: {}, create: () => ({}) as never };
    reg.registerDriver(f);
    expect(() => reg.registerDriver(f)).toThrow(/already registered/);
    const dir = makeProject({
      'openscada-plugin.json': JSON.stringify(manifest()),
      'index.mjs': 'export default {};',
    });
    await expect(new PluginRegistry().loadFromDir(dir)).rejects.toThrow(/register\(\)/);
  });
});

describe('plugins declared by a project', () => {
  it('loads plugin directories relative to the project and offers their drivers', async () => {
    const { Runtime } = await import('../src/index.js');
    const dir = makeProject({
      'openscada.yaml': 'schema: openscada/project/v1\nname: P\nplugins:\n  - plug\n',
      'plug/openscada-plugin.json': JSON.stringify(manifest()),
      'plug/index.mjs': `export default { register(h) { h.registerDriver({ protocol: 'ext', optionsSchema: {}, create() { return { info: { id: 'e', protocol: 'ext' }, connect: async () => {}, disconnect: async () => {}, read: async () => [], write: async () => ({ ok: true }), diagnostics: () => ({}) }; } }); } };`,
      'connections/c.yaml': 'schema: openscada/connection/v1\nname: c\ndriver: ext\n',
    });
    const rt = await Runtime.create({ projectDir: dir });
    expect(rt.pluginRegistry.driverNames()).toEqual(['ext']);
    expect(rt.runners.has('c')).toBe(true);
  });
});
