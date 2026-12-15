#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  ConfigError,
  consoleLogger,
  PluginRegistry,
  importTagsCsv,
  loadProject,
  loadProjectHeader,
  isRole,
  ROLES,
  UserStore,
  resolveProjectPath,
  tagsToYaml,
  type ImportProfile,
} from '@openscada/core';
import { builtinPlugins, createServer, SERVER_VERSION } from '@openscada/server';
import { copyData, openConfiguredStorage, openSqliteStorage } from '@openscada/storage';

const USAGE = `OpenSCADA ${SERVER_VERSION}

Usage:
  openscada validate <projectDir>
  openscada start <projectDir> [--host <addr>] [--port <n>] [--web-root <dir>]
  openscada healthcheck [--port <n>]
  openscada db info <projectDir>
  openscada migrate-data <sourceProjectDir> <targetProjectDir> [--dry-run] [--batch <n>]
  openscada db backup <projectDir> <destination.db>
  openscada browse <projectDir> <connection> [<node>]
  openscada user add|passwd|role|disable|enable|remove <projectDir> <name> [--role <role>] [--password-stdin]
  openscada user list <projectDir>
  openscada import-tags <file.csv> --connection <name> [--profile generic|studio5000]
                        [--scan <period>] [--out <tags.yaml>]

validate  checks the project files against the JSON Schemas and cross-references
browse     lists what a connection's device exposes (OPC UA address space), one level at a time;
          the printed node ids can be used as tag addresses
user       manages the local users of a project with auth.mode: local (roles: viewer, operator,
          engineer, admin). Passwords are asked on the terminal (hidden) or read from stdin with
          --password-stdin; they are never accepted as arguments
db info    shows the size and row counts of the project's database (SQLite or PostgreSQL)
migrate-data  copies history, alarm journal, alarm state and audit trail from the storage of one
          project directory to the storage of another (e.g. SQLite → PostgreSQL). The target
          directory only needs an openscada.yaml with a storage section. Safe to repeat: an
          interrupted copy resumes. Stop the server first. --dry-run only counts
db backup  consistent online copy of the database (safe while the server is running)
start     runs the server (REST, WebSocket and WebUI); stop with Ctrl+C. Defaults can come from
          OPENSCADA_HOST, OPENSCADA_PORT and OPENSCADA_WEB_ROOT; OPENSCADA_DATA_DIR moves the
          data/ folder (database, users file) out of the project directory
healthcheck  asks the local server for /healthz (exit 0 if healthy); used by the container
import-tags converts a CSV (generic columns, or a Studio 5000 tag export — experimental)
          to a tags/*.yaml file; warnings list what was skipped
`;

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      host: { type: 'string' },
      port: { type: 'string' },
      'web-root': { type: 'string' },
      connection: { type: 'string' },
      profile: { type: 'string' },
      role: { type: 'string' },
      'password-stdin': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      batch: { type: 'string' },
      scan: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [cmd, dir, extra, node] = positionals;
  if (cmd === 'healthcheck') return healthcheck(values.port ?? process.env['OPENSCADA_PORT']);
  if (values.help || !cmd || !dir) {
    console.log(USAGE);
    return cmd || values.help ? 0 : 1;
  }

  if (cmd === 'validate') {
    const reg = new PluginRegistry();
    for (const plugin of builtinPlugins) await reg.add(plugin);
    try {
      const p = loadProject(dir, {
        knownDrivers: reg.driverNames(),
        driverSchemas: reg.driverSchemas(),
        knownIntegrations: reg.integrationTypes(),
        integrationSchemas: reg.integrationSchemas(),
        knownAuthProviders: reg.authProviderTypes(),
        authProviderSchemas: reg.authProviderSchemas(),
      });
      console.log(
        `OK: project "${p.project.name}" — ${p.connections.length} connection(s), ${p.tags.length} tag(s) (${p.tags.filter((t) => t.history).length} historized), ${p.alarms.length} alarm(s), ${p.integrations.length} integration(s), ${p.screens.length} screen(s), storage: ${p.project.storage ? p.project.storage.driver : 'memory'}`,
      );
      const au = p.project.auth;
      const host = p.project.server.host;
      const loop = host === 'localhost' || host === '::1' || host.startsWith('127.');
      console.log(
        `auth: ${au.mode}${au.mode === 'local' ? ` (users: ${au.usersFile})` : ''}, tls: ${p.project.server.tls ? 'yes' : 'no'}`,
      );
      if (au.mode === 'none' && !loop)
        console.log(
          `warning: auth.mode is "none" and the server listens on ${host}: it will be read-only`,
        );
      if (
        au.mode === 'local' &&
        !loop &&
        !p.project.server.tls &&
        !au.secureCookies &&
        !au.allowInsecureHttp
      ) {
        console.error(
          `error: auth.mode "local" on ${host} needs server.tls (or auth.secureCookies behind a TLS proxy)`,
        );
        return 1;
      }
      return 0;
    } catch (e) {
      if (e instanceof ConfigError) {
        console.error(e.message);
        return 1;
      }
      throw e;
    }
  }

  if (cmd === 'browse') {
    if (!extra) {
      console.log(USAGE);
      return 1;
    }
    const reg = new PluginRegistry();
    for (const plugin of builtinPlugins) await reg.add(plugin);
    const p = loadProject(dir, {
      knownDrivers: reg.driverNames(),
      driverSchemas: reg.driverSchemas(),
      knownIntegrations: reg.integrationTypes(),
      integrationSchemas: reg.integrationSchemas(),
      knownAuthProviders: reg.authProviderTypes(),
      authProviderSchemas: reg.authProviderSchemas(),
    });
    const def = p.connections.find((c) => c.name === extra);
    if (!def) {
      console.error(
        `Unknown connection "${extra}" (have: ${p.connections.map((c) => c.name).join(', ')})`,
      );
      return 1;
    }
    const factory = reg.driver(def.driver);
    const driver = factory?.create(
      { connectionName: def.name, logger: consoleLogger('browse'), now: Date.now },
      def.options,
    );
    if (!driver?.browse) {
      console.error(`Driver "${def.driver}" does not support browsing`);
      return 1;
    }
    await driver.connect();
    try {
      for (const n of await driver.browse(node)) {
        console.log(
          `${n.hasChildren ? '[+]' : '   '} ${n.name}\t${n.path}${n.type ? `\t${n.type}` : ''}`,
        );
      }
    } finally {
      await driver.disconnect();
    }
    return 0;
  }

  if (cmd === 'db') {
    const project = extra;
    if ((dir !== 'info' && dir !== 'backup') || !project || (dir === 'backup' && !positionals[3])) {
      console.log(USAGE);
      return 1;
    }
    const storage = loadProjectHeader(project).storage;
    if (!storage) {
      console.error('This project has no "storage" section: nothing is persisted.');
      return 1;
    }
    if (storage.driver === 'postgres' || storage.driver === 'mysql' || storage.driver === 'mssql') {
      if (dir === 'backup') {
        console.error(
          `db backup is for SQLite. For ${storage.driver === 'mysql' ? 'MariaDB/MySQL use mariadb-dump / mysqldump' : storage.driver === 'mssql' ? 'SQL Server use BACKUP DATABASE' : 'PostgreSQL use pg_dump'} (or your platform backup) on the database.`,
        );
        return 1;
      }
      const pgs = await openConfiguredStorage(storage, project);
      try {
        const st = await pgs.status();
        console.log(
          `${pgs.driver} ${pgs.location}\n  size: ${((st.sizeBytes ?? 0) / 1048576).toFixed(2)} MiB\n  history samples: ${st.historyRows}\n  alarm journal events: ${st.journalRows}`,
        );
      } finally {
        await pgs.close();
      }
      return 0;
    }
    const file = resolveProjectPath(project, storage.path);
    if (!existsSync(file)) {
      console.error(`No database yet at ${file} (it is created when the server first starts).`);
      return 1;
    }
    const s = await openSqliteStorage(file);
    try {
      if (dir === 'backup') {
        const dest = path.resolve(positionals[3] as string);
        if (existsSync(dest)) {
          console.error(`${dest} already exists; refusing to overwrite.`);
          return 1;
        }
        await s.backup(dest);
        console.log(`Backup written to ${dest}`);
      } else {
        const st = await s.status();
        console.log(
          `${file}\n  size: ${((st.sizeBytes ?? 0) / 1048576).toFixed(2)} MiB\n  history samples: ${st.historyRows}\n  alarm journal events: ${st.journalRows}`,
        );
      }
    } finally {
      await s.close();
    }
    return 0;
  }

  if (cmd === 'migrate-data') {
    const target = extra;
    if (!target) {
      console.log(USAGE);
      return 1;
    }
    const from = loadProjectHeader(dir).storage;
    const to = loadProjectHeader(target).storage;
    if (!from || !to) {
      console.error('Both project directories need a "storage" section in openscada.yaml.');
      return 1;
    }
    const same =
      from.driver === to.driver &&
      (from.driver === 'sqlite'
        ? resolveProjectPath(dir, from.path) === resolveProjectPath(target, to.path)
        : from.driver === 'mysql'
          ? JSON.stringify(from.mysql) === JSON.stringify(to.mysql)
          : from.driver === 'mssql'
            ? JSON.stringify(from.mssql) === JSON.stringify(to.mssql)
            : JSON.stringify(from.postgres) === JSON.stringify(to.postgres));
    if (same) {
      console.error('The source and the target are the same database.');
      return 1;
    }
    if (from.driver === 'sqlite' && !existsSync(resolveProjectPath(dir, from.path))) {
      console.error(`No source database at ${resolveProjectPath(dir, from.path)}.`);
      return 1;
    }
    const batch = values.batch ? Number(values.batch) : undefined;
    if (batch !== undefined && (!Number.isInteger(batch) || batch < 1)) {
      console.error('--batch must be a positive integer');
      return 1;
    }
    const dry = !!values['dry-run'];
    const src = await openConfiguredStorage(from, dir);
    let dst: Awaited<ReturnType<typeof openConfiguredStorage>> | undefined;
    try {
      dst = await openConfiguredStorage(to, target);
      console.log(
        `${dry ? 'Counting' : 'Copying'}: ${src.driver} ${src.location} → ${dst.driver} ${dst.location}`,
      );
      let lastShown = 0;
      const reports = await copyData(src.db, dst.db, {
        ...(batch ? { batchSize: batch } : {}),
        dryRun: dry,
        onProgress: (t, n, total) => {
          if (Date.now() - lastShown > 1000) {
            lastShown = Date.now();
            console.log(`  ${t}: ${n}/${total}`);
          }
        },
      });
      for (const r of reports)
        console.log(
          `  ${r.table.padEnd(14)} source ${String(r.source).padStart(9)}  already there ${String(r.destBefore).padStart(9)}  copied ${String(r.copied).padStart(9)}  target now ${String(r.destAfter).padStart(9)}  ${dry ? '' : r.verified ? 'OK' : 'MISMATCH'}`,
        );
      if (!dry && reports.some((r) => !r.verified)) {
        console.error('Verification failed: the target does not match the source.');
        return 1;
      }
      if (!dry)
        console.log("Done. Point the project's storage section at the new database and restart.");
    } finally {
      await dst?.close();
      await src.close();
    }
    return 0;
  }

  if (cmd === 'user') {
    return userCommand(dir, extra, node, values);
  }

  if (cmd === 'import-tags') {
    if (!values.connection) {
      console.error('import-tags requires --connection <name>');
      return 1;
    }
    const profile = (values.profile ?? 'generic') as ImportProfile;
    if (profile !== 'generic' && profile !== 'studio5000') {
      console.error(`Unknown profile "${profile}" (generic, studio5000)`);
      return 1;
    }
    const result = importTagsCsv(readFileSync(dir, 'utf8'), {
      profile,
      connection: values.connection,
      ...(values.scan ? { scan: values.scan } : {}),
    });
    for (const w of result.warnings) console.error(`warning: ${w}`);
    const yaml = tagsToYaml(result.tags);
    if (values.out) {
      writeFileSync(values.out, yaml);
      console.error(`${result.tags.length} tag(s) written to ${values.out}`);
    } else process.stdout.write(yaml);
    return 0;
  }

  if (cmd === 'start') {
    const host0 = values.host ?? process.env['OPENSCADA_HOST'];
    const port0 = values.port ?? process.env['OPENSCADA_PORT'];
    const webRoot0 = values['web-root'] ?? process.env['OPENSCADA_WEB_ROOT'];
    if (port0 !== undefined && !/^\d{1,5}$/.test(port0)) {
      console.error(`Invalid port "${port0}"`);
      return 1;
    }
    const server = await createServer({
      projectDir: dir,
      logger: true,
      ...(host0 ? { host: host0 } : {}),
      ...(port0 ? { port: Number(port0) } : {}),
      ...(webRoot0 ? { webRoot: webRoot0 } : {}),
    });
    const { host, port } = await server.listen();
    console.log(
      `\nOpenSCADA is running: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}\n`,
    );
    const stop = () => void server.close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return -1; // keep running
  }

  console.error(`Unknown command "${cmd}"\n\n${USAGE}`);
  return 1;
}

/** Asks the local server for /healthz over HTTP, then HTTPS (loopback only, certificate not checked). */
async function healthcheck(portArg: string | undefined): Promise<number> {
  const port = portArg && /^\d{1,5}$/.test(portArg) ? Number(portArg) : 8080;
  for (const scheme of ['http', 'https'] as const) {
    const ok = await new Promise<boolean>((resolve) => {
      const lib = scheme === 'http' ? http : https;
      const req = lib.request(
        {
          host: '127.0.0.1',
          port,
          path: '/healthz',
          method: 'GET',
          timeout: 3000,
          rejectUnauthorized: false,
        } as https.RequestOptions,
        (res) => {
          res.resume();
          resolve(res.statusCode === 200);
        },
      );
      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve(false));
      req.end();
    });
    if (ok) return 0;
  }
  console.error(`No healthy OpenSCADA server on 127.0.0.1:${port}`);
  return 1;
}

/** Reads one line from the terminal without echoing it. */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stderr.write(question);
    let buf = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stderr.write('\n');
          return resolve(buf);
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          return reject(new Error('cancelled'));
        }
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function readPassword(fromStdin: boolean, confirm: boolean): Promise<string> {
  if (fromStdin) {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0] ?? '';
  }
  if (!process.stdin.isTTY) {
    throw new Error('no terminal: pipe the password and use --password-stdin');
  }
  const pw = await promptHidden('Password: ');
  if (confirm && (await promptHidden('Repeat the password: ')) !== pw)
    throw new Error('the two passwords differ');
  return pw;
}

async function userCommand(
  action: string,
  projectDir: string | undefined,
  name: string | undefined,
  values: { role?: string; 'password-stdin'?: boolean },
): Promise<number> {
  const actions = ['add', 'list', 'passwd', 'role', 'disable', 'enable', 'remove'];
  if (!actions.includes(action) || !projectDir) {
    console.error(`Usage: openscada user <${actions.join('|')}> <projectDir> [<name>]`);
    return 1;
  }
  let usersFile: string;
  try {
    const header = loadProjectHeader(projectDir);
    if (header.auth.mode !== 'local')
      console.error(
        'note: this project has auth.mode "none"; users are only used with auth.mode: local',
      );
    usersFile = resolveProjectPath(projectDir, header.auth.usersFile);
  } catch (e) {
    console.error(e instanceof ConfigError ? e.message : String(e));
    return 1;
  }
  const users = new UserStore(usersFile);
  if (action === 'list') {
    const list = users.list();
    if (!list.length) console.log('(no users)');
    for (const u of list)
      console.log(`${u.name.padEnd(24)} ${u.role.padEnd(9)} ${u.disabled ? 'disabled' : ''}`);
    return 0;
  }
  if (!name) {
    console.error(`"user ${action}" needs a user name`);
    return 1;
  }
  const done = (r: { ok: boolean; error?: string }, msg: string): number => {
    if (r.ok) {
      console.log(msg);
      return 0;
    }
    console.error(`error: ${r.error}`);
    return 1;
  };
  try {
    switch (action) {
      case 'add': {
        const role = values.role ?? 'operator';
        if (!isRole(role)) {
          console.error(`Unknown role "${role}" (${ROLES.join(', ')})`);
          return 1;
        }
        const pw = await readPassword(values['password-stdin'] === true, true);
        return done(await users.add(name, pw, role), `User ${name} created with role ${role}`);
      }
      case 'passwd': {
        const pw = await readPassword(values['password-stdin'] === true, true);
        return done(await users.setPassword(name, pw), `Password of ${name} changed`);
      }
      case 'role': {
        if (!values.role || !isRole(values.role)) {
          console.error(`--role <${ROLES.join('|')}> is required`);
          return 1;
        }
        return done(users.setRole(name, values.role), `${name} is now ${values.role}`);
      }
      case 'disable':
        return done(users.setDisabled(name, true), `${name} disabled`);
      case 'enable':
        return done(users.setDisabled(name, false), `${name} enabled`);
      default:
        return done(users.remove(name), `${name} removed`);
    }
  } catch (e) {
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

main().then(
  (code) => {
    if (code >= 0) process.exit(code);
  },
  (e) => {
    console.error(e instanceof ConfigError ? e.message : e);
    process.exit(1);
  },
);
