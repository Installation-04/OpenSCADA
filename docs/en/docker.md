# Running OpenSCADA with Docker

The image runs the server and the web UI (one process, port 8080) as a non-root user (`node`, uid 1000). It is built for `linux/amd64` and `linux/arm64` and published to GHCR when a version tag is pushed: `ghcr.io/installation-04/openscada`.

> Not a safety system. Do not use OpenSCADA for emergency stops or functional safety (see [security](security.md)).

## Try it in one command

```bash
docker run --rm -p 127.0.0.1:8080:8080 ghcr.io/installation-04/openscada:1.0.0-rc.1
```

The image is pinned to a release. Release candidates are also tagged `next`; the tag `latest` follows the first stable release.

With nothing mounted on `/project`, the image starts the bundled **simulated demo** (read-only: login is off and the server listens on a non-loopback address inside the container, so writes are refused). Open <http://127.0.0.1:8080>.

## Volumes

| Mount      | Content                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| `/project` | Your configuration: `openscada.yaml`, `connections/`, `tags/`, `alarms/`, `screens/` (the editor writes here). |
| `/data`    | SQLite database and the users file (`OPENSCADA_DATA_DIR`). Back it up.                                         |

Relative paths starting with `data/` in the project (`storage.path: data/openscada.db`, `auth.usersFile`) are resolved inside `/data`, so the same project works outside Docker unchanged.

The container user must be able to write to both: use a named volume for `/data` (Docker initialises it with the right owner) and, for a bind-mounted `/project`, `chown -R 1000:1000` the directory if you want to save screens from the editor. A read-only `/project` works too; saving screens is then refused.

## docker compose

```bash
cp docker/.env.example docker/.env     # set OPENSCADA_ADMIN_PASSWORD (min. 10 characters)
docker compose -f docker/compose.yaml up -d
```

`docker/compose.yaml` runs the image with a read-only root filesystem, no capabilities and `no-new-privileges`, publishes the port on `127.0.0.1` only, and mounts `examples/docker` (login enabled, simulated process) as the project. Point `OPENSCADA_PROJECT_DIR` at your own project directory.

The first administrator is created from `OPENSCADA_ADMIN_USER` (default `admin`) and `OPENSCADA_ADMIN_PASSWORD` when that user does not exist yet; remove the variable afterwards. Further users: `docker compose exec openscada openscada user add /project <name> --role operator` (the password is asked on the terminal, or `--password-stdin`).

## Environment variables

| Variable                                           | Default (image)    | Meaning                                                  |
| -------------------------------------------------- | ------------------ | -------------------------------------------------------- |
| `OPENSCADA_HOST` / `OPENSCADA_PORT`                | `0.0.0.0` / `8080` | Listen address and port (the command line wins).         |
| `OPENSCADA_DATA_DIR`                               | `/data`            | Where `data/…` paths of the project live.                |
| `OPENSCADA_WEB_ROOT`                               | `/app/web`         | Built web UI.                                            |
| `OPENSCADA_ADMIN_USER`, `OPENSCADA_ADMIN_PASSWORD` | —                  | First administrator (only when the user does not exist). |

Secrets (the admin password, later database or broker credentials) go through the environment or your orchestrator's secrets, never into the project files. The `${secret:NAME}` references of the architecture plan are not implemented yet.

The container health check runs `openscada healthcheck` (asks `/healthz` on `127.0.0.1:$OPENSCADA_PORT`). If the project sets another `server.port`, set `OPENSCADA_PORT` to the same value.

## HTTPS

A login page must never be served in clear text: with `auth.mode: local` the server refuses to start on a non-loopback address unless it has TLS (`server.tls`), is told a proxy terminates TLS (`auth.secureCookies: true`), or you explicitly accept the risk. Two ways:

1. **Reverse proxy (recommended).** Terminate TLS in the proxy, set `auth.secureCookies: true` and `server.trustProxy` (the proxy's address or network) in the project. The proxy must forward `Host` unchanged (with its port), set `X-Forwarded-For` (overwriting, not appending client values) and upgrade WebSockets.
2. **TLS in OpenSCADA.** Mount the certificate and key (e.g. `/secrets/tls.crt`, `/secrets/tls.key`) and set `server.tls.certFile` / `keyFile` in the project.

### Nginx

`docker/nginx.conf` is a working example (TLS 1.2+, WebSocket upgrade, forwarded headers). Put your `tls.crt` and `tls.key` in `docker/tls/` (git-ignored) and start the `nginx` profile:

```bash
docker compose -f docker/compose.yaml --profile nginx up -d    # https://localhost:8443
```

### Traefik

Untested sketch (labels on the `openscada` service); Traefik forwards WebSockets and `Host` by default:

```yaml
labels:
  - traefik.enable=true
  - traefik.http.routers.scada.rule=Host(`scada.example.com`)
  - traefik.http.routers.scada.entrypoints=websecure
  - traefik.http.routers.scada.tls=true
  - traefik.http.services.scada.loadbalancer.server.port=8080
```

Set `server.trustProxy` to Traefik's network and keep `auth.secureCookies: true`.

## Updating and backups

- Update: `docker compose pull && docker compose up -d`. Configuration and data live in the volumes and are not touched; database migrations run at start.
- Back up `/project` (copy) and the database with the online backup: `docker compose exec openscada openscada db backup /project /data/backup.db`, then copy the file out. Also keep `/data/users.json`.
- Sessions are in memory: restarting the container signs everyone out.

## Fieldbus access

Reaching PLCs from a container needs a network path: Modbus/OPC UA over TCP work through the default bridge network. Serial Modbus RTU needs the device passed through (`devices: ['/dev/ttyUSB0']` and the right group) and was not tested in a container. Multicast/broadcast discovery protocols do not work on a bridge network (use `network_mode: host` on Linux).

## Tested / not tested

Tested (Linux, amd64, Docker 29, compose v5): image build, start as non-root with a read-only root filesystem, health check, web UI and API, first-administrator bootstrap, login/cookies/WebSocket/audit through the Nginx example with a self-signed certificate, data kept across a container restart. The same smoke test runs in CI on every relevant pull request.

**Not tested**: the arm64 image at runtime (it is only built, under QEMU, in CI), the publication to GHCR (it runs on a version tag), Traefik, Docker Hub, Podman, Kubernetes, serial devices, a bind-mounted `/project` with other owners than uid 1000, certificates from a real CA, Windows containers.
