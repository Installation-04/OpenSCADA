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

By default the server listens on `127.0.0.1` with no login. If you bind another address (`--host 0.0.0.0`) without enabling login, **all writes are refused**. To expose the server, enable `auth.mode: local` and HTTPS (see [security](security.md)). Do not expose it to an untrusted network.

## Next steps and limits

- Connect real devices: [drivers](drivers.md). All drivers are `experimental`: none has been validated on real hardware ([validation](validation.md)).
- Keep history and the alarm journal: add a `storage` section ([storage](storage.md); the demo has one).
- Edit screens in the browser (**✎ Edit**, engineer role, or loopback with login off): [screen editor](screen-editor.md).
- Expose the server safely (login, roles, HTTPS): [security](security.md); run it for a long time: [operations](operations.md).
- All project file keys: [configuration reference](configuration-reference.md). Write your own plugin: [plugin API](plugin-api.md).
