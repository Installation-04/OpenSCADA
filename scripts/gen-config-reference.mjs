#!/usr/bin/env node
// Generates the configuration reference (EN and FR) from the JSON Schemas of packages/core/schemas.
// Usage: node scripts/gen-config-reference.mjs          (writes docs/en/configuration-reference.md and docs/fr/reference-de-configuration.md)
//        node scripts/gen-config-reference.mjs --check  (exits 1 if the files are out of date)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'packages/core/schemas');
const load = (n) => JSON.parse(readFileSync(path.join(dir, `${n}.schema.json`), 'utf8'));
const common = load('common');

const FILES = [
  ['project', 'openscada.yaml', 'openscada/project/v1'],
  ['connection', 'connections/*.yaml', 'openscada/connection/v1'],
  ['tags', 'tags/*.yaml', 'openscada/tags/v1'],
  ['alarms', 'alarms/*.yaml', 'openscada/alarms/v1'],
  ['screen', 'screens/*.json', 'openscada/screen/v1'],
  ['integration', 'integrations/*.yaml', 'openscada/integration/v1'],
];

const T = {
  en: {
    title: 'Configuration reference',
    intro:
      'Generated from the JSON Schemas in `packages/core/schemas` by `node scripts/gen-config-reference.mjs`; do not edit by hand. `openscada validate <project>` checks a project against these schemas and names the file, line and option of every problem. The `options` of a connection, integration or identity provider belong to the plugin that provides it: see the guide of that plugin ([drivers](drivers.md), [MQTT](mqtt.md), [storage](storage.md), [identity](identity.md), [notifications](notifications.md)).',
    file: 'File',
    key: 'Key',
    type: 'Type',
    def: 'Default',
    notes: 'Notes',
    req: 'required',
    items: 'items',
    one: 'One of',
  },
  fr: {
    title: 'Référence de configuration',
    intro:
      "Générée à partir des JSON Schemas de `packages/core/schemas` par `node scripts/gen-config-reference.mjs`; ne la modifie pas à la main. `openscada validate <projet>` vérifie un projet contre ces schémas et nomme le fichier, la ligne et l'option de chaque problème. Les `options` d'une connexion, d'une intégration ou d'un fournisseur d'identité appartiennent au plugiciel qui les fournit : voir le guide de ce plugiciel ([drivers](drivers.md), [MQTT](mqtt.md), [stockage](stockage.md), [identité](identite.md), [notifications](notifications.md)). Les notes viennent des schémas et sont en anglais.",
    file: 'Fichier',
    key: 'Clé',
    type: 'Type',
    def: 'Défaut',
    notes: 'Notes',
    req: 'requis',
    items: 'éléments',
    one: 'Un parmi',
  },
};

function resolve(node) {
  if (node && node.$ref) {
    const m = node.$ref.match(/^common\.json#\/\$defs\/(.+)$/);
    if (m && common.$defs[m[1]]) return { ...common.$defs[m[1]], ...omit(node, '$ref') };
  }
  return node;
}
const omit = (o, k) => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k));
const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const code = (v) => '`' + esc(JSON.stringify(v)) + '`';

function typeOf(n) {
  if (n.const !== undefined) return code(n.const);
  if (n.enum) return n.enum.map((v) => '`' + esc(String(v)) + '`').join(' \\| ');
  if (n.anyOf || n.oneOf) return (n.anyOf || n.oneOf).map((x) => typeOf(resolve(x))).join(' \\| ');
  const t = Array.isArray(n.type) ? n.type.join(' \\| ') : (n.type ?? '');
  return t ? '`' + t + '`' : '';
}

function constraints(n) {
  const c = [];
  if (n.pattern) c.push(`pattern \`${esc(n.pattern)}\``);
  for (const [k, label] of [
    ['minimum', 'min'],
    ['maximum', 'max'],
    ['minLength', 'min length'],
    ['maxLength', 'max length'],
    ['minItems', 'min items'],
    ['maxItems', 'max items'],
  ]) {
    if (n[k] !== undefined) c.push(`${label} ${n[k]}`);
  }
  if (n.additionalProperties === false) c.push('no other keys');
  return c;
}

function walk(node, prefix, required, rows, lang) {
  node = resolve(node);
  if (!node || typeof node !== 'object') return;
  const props = node.properties;
  if (props) {
    const req = new Set(node.required ?? []);
    for (const [k, raw] of Object.entries(props)) {
      const n = resolve(raw);
      const keyPath = prefix ? `${prefix}.${k}` : k;
      const notes = [];
      if (req.has(k)) notes.push(T[lang].req);
      if (n.description) notes.push(n.description.replace(/\.\s*$/, ''));
      notes.push(...constraints(n));
      let type = typeOf(n);
      if (n.type === 'array' && n.items) {
        const it = resolve(n.items);
        type = `\`array\` ${T[lang].items}: ${typeOf(it) || '`object`'}`;
      }
      rows.push({
        key: keyPath,
        type,
        def: n.default !== undefined ? code(n.default) : '',
        notes: notes.join('. '),
      });
      if (n.type === 'object' || n.properties) walk(n, keyPath, req, rows, lang);
      if (n.type === 'array' && n.items) walk(resolve(n.items), `${keyPath}[]`, req, rows, lang);
    }
  }
}

function build(lang) {
  const t = T[lang];
  const out = [`# ${t.title}`, '', t.intro, ''];
  for (const [name, file, schemaId] of FILES) {
    const s = load(name);
    out.push(
      `## \`${file}\``,
      '',
      `${t.file}: \`${file}\` · \`schema: ${schemaId}\` · ${s.title ?? ''}`,
      '',
    );
    const rows = [];
    walk(s, '', new Set(), rows, lang);
    out.push(`| ${t.key} | ${t.type} | ${t.def} | ${t.notes} |`, '| --- | --- | --- | --- |');
    for (const r of rows)
      out.push(`| \`${esc(r.key)}\` | ${r.type} | ${r.def} | ${esc(r.notes)} |`);
    out.push('');
  }
  return out.join('\n');
}

const targets = {
  en: path.join(root, 'docs/en/configuration-reference.md'),
  fr: path.join(root, 'docs/fr/reference-de-configuration.md'),
};
let stale = false;
const options = { ...(await prettier.resolveConfig(targets.en)), filepath: targets.en };
for (const lang of ['en', 'fr']) {
  const text = await prettier.format(build(lang), options);
  if (process.argv[2] === '--check') {
    if (!existsSync(targets[lang]) || readFileSync(targets[lang], 'utf8') !== text) {
      console.error(
        `${path.relative(root, targets[lang])} is out of date: run node scripts/gen-config-reference.mjs`,
      );
      stale = true;
    }
  } else {
    writeFileSync(targets[lang], text);
  }
}
if (stale) process.exit(1);
