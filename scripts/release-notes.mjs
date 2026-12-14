#!/usr/bin/env node
// Prints the release notes of one version: its CHANGELOG.md section plus the fixed footer.
// Usage: node scripts/release-notes.mjs 1.0.0-rc.1
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];
if (!version) {
  console.error('Usage: node scripts/release-notes.mjs <version>');
  process.exit(2);
}
const log = readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
const lines = log.split(/\r?\n/);
const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
if (start < 0) {
  console.error(`CHANGELOG.md has no section "## [${version}]".`);
  process.exit(1);
}
let end = lines.findIndex((l, i) => i > start && l.startsWith('## ['));
if (end < 0) end = lines.length;
const body = lines
  .slice(start + 1, end)
  .join('\n')
  .trim();
const pre = version.includes('-');

console.log(`${body}

---

**Read before use.** OpenSCADA is **not** a functional-safety system and **not** an emergency stop; never make it the only protection of people, property or the environment. ${
  pre
    ? 'This is a **release candidate**: no driver has been validated on real hardware yet (see docs/en/validation.md).'
    : 'See docs/en/validation.md for what has and has not been validated.'
}

**Files.** \`SHA256SUMS.txt\` lists the checksums. Windows files are **unsigned** unless this page says otherwise (see docs/en/windows.md, "Code signing"). The container image is on GHCR (\`ghcr.io/installation-04/openscada\`); see docs/en/docker.md.`);
