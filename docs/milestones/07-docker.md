# Milestone 7 — Docker + WebUI, compose, HTTPS, reverse proxy

## Delivered

- **Image** (`Dockerfile`): multi-stage (build → `node:22-bookworm-slim`), production dependencies only (`pnpm deploy --prod`), non-root user, `HEALTHCHECK`, OCI labels. With no project on `/project` it starts the bundled read-only demo.
- **Configuration vs data**: `OPENSCADA_DATA_DIR` moves `data/…` paths (database, users file) to a separate volume; `OPENSCADA_HOST`, `OPENSCADA_PORT`, `OPENSCADA_WEB_ROOT` set the `start` defaults; new command `openscada healthcheck`. New core helper `resolveProjectPath`.
- **Compose** (`docker/compose.yaml`, `.env.example`): read-only root filesystem, no capabilities, `no-new-privileges`, loopback-only port, named data volume, optional `nginx` profile; `docker/nginx.conf` (TLS, WebSocket, forwarded headers); Traefik labels documented (untested).
- **Example project** `examples/docker` (login on, `secureCookies`, `trustProxy`), validated in CI with the other examples.
- **CI** (`.github/workflows/docker.yml`): amd64 smoke test, arm64 build under QEMU, and — on a `vX.Y.Z` tag only — multi-arch publish to GHCR (`latest`, version tags, SBOM and provenance).
- **Docs**: [Docker guide](../en/docker.md) (FR: [guide Docker](../fr/docker.md)).

## Tested

| Area                                                                                                                                                            | How                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `resolveProjectPath`, `healthcheck` (up/down, `OPENSCADA_PORT`), users file in `OPENSCADA_DATA_DIR`, bad port                                                   | Vitest (core, CLI on the built binary)            |
| Image build, start, `HEALTHCHECK` healthy, UI + API, uid ≠ 0, database in `/data`                                                                               | Real Docker 29 in the development session (amd64) |
| Compose stack with Nginx: HTTPS, login, Secure `__Host-` cookie, WebSocket, audit with client address, restart keeps users and audit; read-only root filesystem | Real Docker compose v5, self-signed certificate   |
| Same smoke test + compose validation + arm64 build                                                                                                              | GitHub Actions (`docker.yml`)                     |

**Not tested**: arm64 at runtime, publication to GHCR, Traefik, Docker Hub, Podman, Kubernetes, serial devices in a container, bind mounts owned by other users, a CA-signed certificate, Windows containers, image size optimisation (≈ 400 MB, mostly the OPC UA stack).

## Deliberate limitations

- GHCR only (Docker Hub not set up).
- Image tags are not pinned by digest, and the base image is not scanned in CI yet.
- `${secret:NAME}` references and Docker secrets files are not implemented; only environment variables.
- `healthcheck` follows `OPENSCADA_PORT`, not the project's `server.port`.
