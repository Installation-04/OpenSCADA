# Quick start

Requirements: Node.js ≥ 22 and pnpm 10 (`corepack enable`).

```bash
git clone https://github.com/Installation-04/OpenSCADA.git
cd OpenSCADA
pnpm install
pnpm demo
```

Open <http://127.0.0.1:8080>. You will see a simulated tank, pump and conveyor with live values and trends. `Ctrl+C` stops the server.

Useful URLs: `?kiosk=1` (full-screen, no header), `?theme=dark`, `/api/v1/tags`, `/api/v1/values`, `/api/v1/connections`, `/healthz`.

## Your own project

A project is a folder of text files (see `examples/demo`):

```
my-project/
  openscada.yaml          name, host, port
  connections/*.yaml      one connection = one driver instance
  tags/*.yaml             tags (name, connection, address, type, unit, scan, range…)
  screens/*.json          screens (widgets positioned on a canvas)
```

```bash
node packages/cli/dist/bin.js validate my-project   # errors show file, line and path
node packages/cli/dist/bin.js start my-project --port 8080
```

JSON Schemas for editor auto-completion are in `packages/core/schemas/` (see the `# yaml-language-server` comment at the top of the demo files).

## Network access and writes

By default the server listens on `127.0.0.1`. If you bind another address (`--host 0.0.0.0`), **all writes are refused**, because authentication does not exist yet (milestone 6). Do not expose it to an untrusted network.

## Current limitations

The simulator, Modbus (TCP/RTU) and OPC UA drivers exist (the last two are tested against simulated servers only; see [drivers](drivers.md)); there is no authentication and no HTTPS. History and the alarm journal persist only when the project has a `storage` section (the demo does; see [storage](storage.md)). Screens can be edited in the browser (**✎ Edit**, loopback only until milestone 6; see the [screen editor](screen-editor.md)). See the [roadmap](../../wiki/Feuille-de-route.md).
