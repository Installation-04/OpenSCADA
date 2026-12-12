#!/usr/bin/env node
// Sets one version everywhere it is written down (packages, plugin manifests, desktop client).
// Usage: node scripts/set-version.mjs 1.0.0-rc.1        (writes)
//        node scripts/set-version.mjs --check            (exits 1 if the files disagree)
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = process.argv[2];
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** Every file that carries the version, with how to read and rewrite it. */
function targets() {
  const list = [{ file: 'package.json', kind: 'json' }];
  for (const dir of ['packages', 'plugins']) {
    for (const d of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      for (const f of ['package.json', 'openscada-plugin.json']) {
        if (existsSync(path.join(root, dir, d.name, f))) {
          list.push({ file: `${dir}/${d.name}/${f}`, kind: 'json' });
        }
      }
    }
  }
  list.push({ file: 'apps/desktop/src-tauri/tauri.conf.json', kind: 'json' });
  list.push({ file: 'apps/desktop/src-tauri/Cargo.toml', kind: 'cargo' });
  list.push({ file: 'apps/desktop/src-tauri/Cargo.lock', kind: 'cargolock' });
  for (const f of [
    'docker/compose.yaml',
    'docs/en/docker.md',
    'docs/fr/docker.md',
    'wiki/Docker.md',
  ]) {
    list.push({ file: f, kind: 'image' });
  }
  return list;
}

const reCargo = /^(name = "openscada-client"\r?\nversion = ")([^"]+)(")/m;
const reLock = /(\[\[package\]\]\r?\nname = "openscada-client"\r?\nversion = ")([^"]+)(")/;

// The container image is pinned to the release in the documentation and the compose file.
const reImage = /(ghcr\.io\/installation-04\/openscada:)([0-9][0-9A-Za-z.+-]*)/;

function read(t) {
  const text = readFileSync(path.join(root, t.file), 'utf8');
  if (t.kind === 'image') return { text, version: text.match(reImage)?.[2] };
  if (t.kind === 'json') return { text, version: JSON.parse(text).version };
  const m = text.match(t.kind === 'cargo' ? reCargo : reLock);
  return { text, version: m?.[2] };
}

function write(t, text, version) {
  let out;
  if (t.kind === 'image') {
    out = text.replace(new RegExp(reImage.source, 'g'), `$1${version}`);
  } else if (t.kind === 'json') {
    out = text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${version}$2`);
  } else {
    out = text.replace(t.kind === 'cargo' ? reCargo : reLock, `$1${version}$3`);
  }
  writeFileSync(path.join(root, t.file), out);
}

const all = targets();
if (arg === '--check') {
  const versions = new Map(all.map((t) => [t.file, read(t).version]));
  const distinct = new Set(versions.values());
  if (distinct.size !== 1) {
    for (const [f, v] of versions) console.error(`${v ?? '(none)'}\t${f}`);
    console.error('Versions differ: run `node scripts/set-version.mjs <version>`.');
    process.exit(1);
  }
  console.log(`All ${all.length} files are at ${[...distinct][0]}`);
} else if (arg && SEMVER.test(arg)) {
  for (const t of all) write(t, read(t).text, arg);
  console.log(`Set ${all.length} files to ${arg}`);
} else {
  console.error('Usage: node scripts/set-version.mjs <x.y.z[-prerelease]> | --check');
  process.exit(2);
}
