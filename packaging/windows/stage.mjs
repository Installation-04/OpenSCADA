// Builds the Windows server layout (portable folder) that the installer packages:
//
//   <out>/node/node.exe             official Node.js (checksum pinned in versions.json)
//   <out>/app/                      @openscada/cli + production dependencies + web UI
//   <out>/openscada-service.exe     WinSW service wrapper (MIT, checksum pinned)
//   <out>/openscada-service.xml.in  service definition template
//   <out>/openscada.cmd             command line wrapper
//   <out>/starter/                  starter project copied to %ProgramData% on first install
//
// Usage: node packaging/windows/stage.mjs --out <dir> [--no-download]   (run after `pnpm build`)
// --no-download skips Node/WinSW (used by the Linux test of the layout).
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const args = process.argv.slice(2);
const out = path.resolve(args[args.indexOf('--out') + 1] ?? 'dist-win/stage');
const download = !args.includes('--no-download');
const versions = JSON.parse(readFileSync(path.join(here, 'versions.json'), 'utf8'));

function run(cmd, a, opts = {}) {
  execFileSync(cmd, a, {
    stdio: 'inherit',
    cwd: root,
    shell: process.platform === 'win32',
    ...opts,
  });
}

async function fetchVerified(spec, dest) {
  console.log(`download ${spec.url}`);
  const res = await fetch(spec.url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${spec.url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sum = createHash('sha256').update(buf).digest('hex');
  if (sum !== spec.sha256)
    throw new Error(`${spec.url}: SHA-256 mismatch (got ${sum}, expected ${spec.sha256})`);
  writeFileSync(dest, buf);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// 1. app: production dependencies only, hoisted (no symlinks/junctions: safe for any installer).
const app = path.join(out, 'app');
run('pnpm', ['--filter', '@openscada/cli', 'deploy', '--prod', '--legacy', app], {
  env: { ...process.env, npm_config_node_linker: 'hoisted' },
});
cpSync(path.join(root, 'packages/web/dist'), path.join(app, 'web'), { recursive: true });
// .bin folders only hold command shims/symlinks of dependencies: not needed at run time.
function dropBins(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.name === '.bin') rmSync(p, { recursive: true, force: true });
    else if (e.isDirectory()) dropBins(p);
  }
}
dropBins(path.join(app, 'node_modules'));

// 2. starter project: the demo process, with login enabled (the administrator is created at install).
const starter = path.join(out, 'starter');
for (const d of ['alarms', 'connections', 'screens', 'tags'])
  cpSync(path.join(root, 'examples/demo', d), path.join(starter, d), { recursive: true });
writeFileSync(
  path.join(starter, 'openscada.yaml'),
  `schema: openscada/project/v1
name: OpenSCADA starter (simulated process)
description: Replace the connections, tags, alarms and screens with your own. Documentation - docs/en/windows.md
server:
  host: 127.0.0.1 # the service sets OPENSCADA_HOST / OPENSCADA_PORT (see the installer)
  port: 8080
auth:
  mode: local # create the administrator with "Create administrator" in the Start menu
storage:
  driver: sqlite
  path: data/openscada.db # stored in %ProgramData%\\OpenSCADA\\data
  retention: { history: 30d, journal: 365d, audit: 730d }
`,
);

// 3. wrapper, service template, licences
for (const f of ['openscada.cmd', 'openscada-service.xml.in', 'LICENSE-WinSW.txt'])
  cpSync(path.join(here, f), path.join(out, f));
cpSync(path.join(root, 'LICENSE'), path.join(out, 'LICENSE.txt'));

// 4. Node.js and WinSW (pinned, verified)
if (download) {
  const tmp = path.join(out, '.dl');
  mkdirSync(tmp, { recursive: true });
  const zip = path.join(tmp, 'node.zip');
  await fetchVerified(versions.node, zip);
  mkdirSync(path.join(out, 'node'), { recursive: true });
  // bsdtar (Windows 10+) reads zip archives.
  run('tar', ['-xf', zip, '-C', tmp, versions.node.member]);
  cpSync(path.join(tmp, versions.node.member), path.join(out, 'node/node.exe'));
  await fetchVerified(versions.winsw, path.join(out, 'openscada-service.exe'));
  rmSync(tmp, { recursive: true, force: true });
} else if (!existsSync(path.join(out, 'app/dist/bin.js'))) {
  throw new Error('app/dist/bin.js missing');
}
console.log(`staged in ${out}`);
