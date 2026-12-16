#!/usr/bin/env node
// Releases a version: checks that everything is ready, then creates the version tag, which makes
// CI build the Docker image and the Windows installers and attach them to a GitHub release.
//
//   node scripts/release.mjs                 checks, then creates and pushes the tag (git)
//   node scripts/release.mjs 1.0.0           same, for an explicit version (must match the files)
//   node scripts/release.mjs --gh            creates the GitHub release (and so the tag) with the gh CLI instead of git push
//   node scripts/release.mjs --dry-run       only the checks, changes nothing
//
// Needs git (and, for the CI check and --gh, the GitHub CLI `gh`, logged in). Works on Windows,
// macOS and Linux. It never writes a secret and never force-pushes.
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const dryRun = flag('--dry-run');
const viaGh = flag('--gh');
const positional = args.filter((a) => !a.startsWith('--'));
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const run = (cmd, argv, opts = {}) =>
  execFileSync(cmd, argv, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  }).trim();
const tryRun = (cmd, argv) => {
  try {
    return run(cmd, argv);
  } catch {
    return undefined;
  }
};
const problems = [];
const warnings = [];
const fail = (m) => problems.push(m);
const step = (m) => console.log(`- ${m}`);

const version = positional[0] ?? run('node', ['-p', 'require("./package.json").version']);
if (!SEMVER.test(version)) {
  console.error(`"${version}" is not a version like 1.2.3 or 1.2.3-rc.1`);
  process.exit(1);
}
const tag = `v${version}`;
const prerelease = version.includes('-');
const hasGh = tryRun('gh', ['--version']) !== undefined;

// 1. every file carries this version
try {
  run('node', ['scripts/set-version.mjs', '--check']);
  const files = run('node', ['-p', 'require("./package.json").version']);
  if (files !== version)
    fail(
      `package.json says ${files}, not ${version} (run: node scripts/set-version.mjs ${version})`,
    );
  else step(`versions agree: ${version}`);
} catch (e) {
  fail(`version files disagree: ${(e.stdout || e.message).toString().trim()}`);
}

// 2. the changelog has notes for it
try {
  const notes = run('node', ['scripts/release-notes.mjs', version]);
  if (!notes.trim()) fail(`CHANGELOG.md has no notes for ${version}`);
  else step(`release notes found (${notes.split('\n').length} lines)`);
} catch (e) {
  fail(`no release notes for ${version}: ${(e.stderr || e.message).toString().trim()}`);
}

// 3. git state: clean, on main, level with origin
if (run('git', ['status', '--porcelain'])) fail('the working tree has uncommitted changes');
const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
if (branch !== 'main') fail(`you are on "${branch}"; release from main`);
tryRun('git', ['fetch', '--quiet', 'origin', 'main']);
const head = run('git', ['rev-parse', 'HEAD']);
const remote = tryRun('git', ['rev-parse', 'origin/main']);
if (remote && head !== remote)
  fail('local main is not the same commit as origin/main (pull or push first)');
else step(`on main at ${head.slice(0, 7)}, level with origin`);

// 4. the tag does not exist yet
if (tryRun('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]))
  fail(`tag ${tag} already exists locally`);
if (tryRun('git', ['ls-remote', '--tags', 'origin', tag]))
  fail(`tag ${tag} already exists on origin`);

// 5. CI is green on this commit
if (hasGh) {
  const url = tryRun('git', ['remote', 'get-url', 'origin']) ?? '';
  const slug = /github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/.exec(url)?.[1];
  const runs =
    slug &&
    tryRun('gh', [
      'api',
      `repos/${slug}/commits/${head}/check-runs?per_page=100`,
      '--jq',
      '[.check_runs[]|{n:.name,s:.status,c:.conclusion}]|tojson',
    ]);
  if (!runs) warnings.push('could not read the CI result (gh not logged in?): check it yourself');
  else {
    const list = JSON.parse(runs);
    const bad = list.filter(
      (r) => r.s !== 'completed' || !['success', 'skipped', 'neutral'].includes(r.c),
    );
    if (list.length === 0) fail('no CI result for this commit yet');
    else if (bad.length)
      fail(
        `CI is not green on this commit: ${bad.map((r) => `${r.n} (${r.c ?? r.s})`).join(', ')}`,
      );
    else step(`CI is green (${list.length} checks)`);
  }
} else warnings.push('gh (GitHub CLI) not found: the CI result was not checked');

for (const w of warnings) console.log(`! ${w}`);
if (problems.length) {
  console.error('\nNot ready:');
  for (const p of problems) console.error(`  x ${p}`);
  process.exit(1);
}
if (dryRun) {
  console.log(`\nReady to release ${tag} (dry run: nothing was changed).`);
  process.exit(0);
}

// 6. make the tag
if (viaGh) {
  if (!hasGh) {
    console.error('--gh needs the GitHub CLI (gh), logged in');
    process.exit(1);
  }
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'openscada-release-'));
  try {
    const notesFile = path.join(tmp, 'notes.md');
    writeFileSync(notesFile, run('node', ['scripts/release-notes.mjs', version]));
    // publishing the release creates the tag on GitHub; CI then attaches the installers
    run('gh', [
      'release',
      'create',
      tag,
      '--target',
      head,
      '--title',
      `OpenSCADA ${version}`,
      '--notes-file',
      notesFile,
      ...(prerelease ? ['--prerelease'] : []),
    ]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  step(`GitHub release ${tag} created on ${head.slice(0, 7)}`);
} else {
  run('git', ['tag', '-a', tag, '-m', `OpenSCADA ${version}`]);
  try {
    run('git', ['push', 'origin', tag]);
  } catch (e) {
    run('git', ['tag', '-d', tag]); // do not leave a local tag that was never pushed
    console.error(`Could not push the tag: ${(e.stderr || e.message).toString().trim()}`);
    process.exit(1);
  }
  step(`tag ${tag} pushed`);
}
console.log(
  `\n${tag} released. CI now builds the image (GHCR) and the installers and ${viaGh ? 'attaches them to the release' : 'drafts a GitHub release'}.\n` +
    'Then: review and publish the release on GitHub, and make the GHCR package public (first release only).',
);
