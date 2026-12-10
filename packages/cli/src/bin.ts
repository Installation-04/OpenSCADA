#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  ConfigError,
  consoleLogger,
  PluginRegistry,
  importTagsCsv,
  loadProject,
  loadProjectHeader,
  tagsToYaml,
  type ImportProfile,
} from '@openscada/core';
import modbus from '@openscada/driver-modbus';
import opcua from '@openscada/driver-opcua';
import simulator from '@openscada/driver-simulator';
import { createServer, SERVER_VERSION } from '@openscada/server';
import { openSqliteStorage } from '@openscada/storage';

const USAGE = `OpenSCADA ${SERVER_VERSION}

Usage:
  openscada validate <projectDir>
  openscada start <projectDir> [--host <addr>] [--port <n>] [--web-root <dir>]
  openscada db info <projectDir>
  openscada db backup <projectDir> <destination.db>
  openscada browse <projectDir> <connection> [<node>]
  openscada import-tags <file.csv> --connection <name> [--profile generic|studio5000]
                        [--scan <period>] [--out <tags.yaml>]

validate  checks the project files against the JSON Schemas and cross-references
browse     lists what a connection's device exposes (OPC UA address space), one level at a time;
          the printed node ids can be used as tag addresses
db info    shows the size and row counts of the project's SQLite database
db backup  consistent online copy of the database (safe while the server is running)
start     runs the server (REST, WebSocket and WebUI); stop with Ctrl+C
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
      scan: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [cmd, dir, extra, node] = positionals;
  if (values.help || !cmd || !dir) {
    console.log(USAGE);
    return cmd || values.help ? 0 : 1;
  }

  if (cmd === 'validate') {
    const reg = new PluginRegistry();
    await reg.add(simulator);
    await reg.add(modbus);
    await reg.add(opcua);
    try {
      const p = loadProject(dir, {
        knownDrivers: reg.driverNames(),
        driverSchemas: reg.driverSchemas(),
      });
      console.log(
        `OK: project "${p.project.name}" — ${p.connections.length} connection(s), ${p.tags.length} tag(s) (${p.tags.filter((t) => t.history).length} historized), ${p.alarms.length} alarm(s), ${p.screens.length} screen(s), storage: ${p.project.storage ? p.project.storage.driver : 'memory'}`,
      );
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
    await reg.add(simulator);
    await reg.add(modbus);
    await reg.add(opcua);
    const p = loadProject(dir, {
      knownDrivers: reg.driverNames(),
      driverSchemas: reg.driverSchemas(),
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
    const file = path.resolve(project, storage.path);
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
    const server = await createServer({
      projectDir: dir,
      logger: true,
      ...(values.host ? { host: values.host } : {}),
      ...(values.port ? { port: Number(values.port) } : {}),
      ...(values['web-root'] ? { webRoot: values['web-root'] } : {}),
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

main().then(
  (code) => {
    if (code >= 0) process.exit(code);
  },
  (e) => {
    console.error(e instanceof ConfigError ? e.message : e);
    process.exit(1);
  },
);
