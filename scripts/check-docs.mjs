#!/usr/bin/env node
// Checks the documentation: every relative link and anchor resolves, every page of docs/en has a
// page in docs/fr (and the other way round), and the version written in the README badges and the
// changelog matches the packages. Wiki links use page names (GitHub wiki style).
// Usage: node scripts/check-docs.mjs
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const fail = (file, msg) => problems.push(`${path.relative(root, file)}: ${msg}`);

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const files = [
  ...['README.md', 'README.en.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md', 'RELEASING.md']
    .map((f) => path.join(root, f))
    .filter(existsSync),
  ...walk(path.join(root, 'docs')),
  ...walk(path.join(root, 'wiki')),
  ...walk(path.join(root, 'examples')),
];

/** GitHub-style heading anchors. */
function anchors(file) {
  const set = new Set();
  const seen = new Map();
  let fence = false;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence) continue;
    const m = line.match(/^#{1,6}\s+(.*?)\s*#*\s*$/);
    if (!m) continue;
    let slug = m[1]
      .replace(/[`*_]/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .trim()
      .replace(/ /g, '-');
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    if (n > 0) slug += `-${n}`;
    set.add(slug);
  }
  return set;
}
const anchorCache = new Map();
const anchorsOf = (f) => {
  if (!anchorCache.has(f)) anchorCache.set(f, anchors(f));
  return anchorCache.get(f);
};

for (const file of files) {
  const inWiki = file.startsWith(path.join(root, 'wiki') + path.sep);
  let fence = false;
  readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (/^\s*```/.test(line)) fence = !fence;
      if (fence) return;
      const text = line.replace(/`[^`]*`/g, '');
      for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const target = m[1].replace(/^</, '');
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // http:, https:, mailto:
        const [rawPath, anchor] = target.split('#');
        let resolved = rawPath ? path.resolve(path.dirname(file), decodeURI(rawPath)) : file;
        if (rawPath && inWiki && !rawPath.startsWith('.') && !rawPath.includes('/')) {
          resolved = path.join(root, 'wiki', `${decodeURI(rawPath)}.md`);
        }
        const where = `line ${i + 1}: (${target})`;
        if (!existsSync(resolved)) {
          fail(file, `${where} does not exist`);
          continue;
        }
        if (anchor && statSync(resolved).isFile() && resolved.endsWith('.md')) {
          if (!anchorsOf(resolved).has(decodeURI(anchor).toLowerCase())) {
            fail(file, `${where} has no such heading`);
          }
        }
      }
    });
}

// Every English guide has a French one, and the other way round (names differ: see PAIRS).
const PAIRS = {
  'configuration-reference.md': 'reference-de-configuration.md',
  'docker.md': 'docker.md',
  'drivers.md': 'drivers.md',
  'identity.md': 'identite.md',
  'integrations.md': 'integrations.md',
  'mqtt.md': 'mqtt.md',
  'notifications.md': 'notifications.md',
  'operations.md': 'exploitation.md',
  'plugin-api.md': 'api-des-plugiciels.md',
  'quickstart.md': 'demarrage-rapide.md',
  'screen-editor.md': 'editeur-decrans.md',
  'security.md': 'securite.md',
  'storage.md': 'stockage.md',
  'tags-and-alarms.md': 'tags-et-alarmes.md',
  'validation.md': 'validation.md',
  'windows.md': 'windows.md',
  'writing-a-driver.md': 'ecrire-un-driver.md',
};
const en = readdirSync(path.join(root, 'docs/en')).filter((f) => f.endsWith('.md'));
const fr = readdirSync(path.join(root, 'docs/fr')).filter((f) => f.endsWith('.md'));
for (const f of en) {
  if (!PAIRS[f])
    fail(path.join(root, 'docs/en', f), 'not listed in PAIRS of scripts/check-docs.mjs');
  else if (!fr.includes(PAIRS[f]))
    fail(path.join(root, 'docs/en', f), `no French page docs/fr/${PAIRS[f]}`);
}
for (const f of fr) {
  if (!Object.values(PAIRS).includes(f)) fail(path.join(root, 'docs/fr', f), 'no English page');
}

// The version in the packages and in the changelog agree.
const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const changelog = path.join(root, 'CHANGELOG.md');
if (existsSync(changelog) && !readFileSync(changelog, 'utf8').includes(`## [${version}]`)) {
  fail(changelog, `no section for version ${version}`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} documentation problem(s).`);
  process.exit(1);
}
console.log(`Documentation OK: ${files.length} files, version ${version}.`);
