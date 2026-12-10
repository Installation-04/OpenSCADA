#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { ConfigError, PluginRegistry, loadProject } from '@openscada/core';
import simulator from '@openscada/driver-simulator';
import { createServer, SERVER_VERSION } from '@openscada/server';

const USAGE = `OpenSCADA ${SERVER_VERSION}

Usage:
  openscada validate <projectDir>
  openscada start <projectDir> [--host <addr>] [--port <n>] [--web-root <dir>]

validate  checks the project files against the JSON Schemas and cross-references
start     runs the server (REST, WebSocket and WebUI); stop with Ctrl+C
`;

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      host: { type: 'string' },
      port: { type: 'string' },
      'web-root': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [cmd, dir] = positionals;
  if (values.help || !cmd || !dir) {
    console.log(USAGE);
    return cmd || values.help ? 0 : 1;
  }

  if (cmd === 'validate') {
    const reg = new PluginRegistry();
    await reg.add(simulator);
    try {
      const p = loadProject(dir, { knownDrivers: reg.driverNames() });
      console.log(
        `OK: project "${p.project.name}" — ${p.connections.length} connection(s), ${p.tags.length} tag(s), ${p.screens.length} screen(s)`,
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
