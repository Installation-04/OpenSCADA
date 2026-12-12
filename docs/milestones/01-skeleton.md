# Milestone 1 — skeleton, core, simulator, three widgets

## Delivered

- Monorepo (pnpm, TypeScript strict, ESLint/Prettier, Vitest, Playwright, GitHub Actions on Linux and Windows).
- `@openscada/plugin-api` v1: `Driver`, `DriverFactory`, `Plugin`, manifest (`openscada-plugin.json`), semver `apiVersion` check.
- `@openscada/core`: tag registry with quality (`good/uncertain/bad/stale`), typed event bus, configuration loader (YAML/JSON + JSON Schema, errors with file/line/path, cross-reference checks), connection runner (automatic reconnection with exponential backoff and jitter, poll groups, per-operation timeouts, diagnostics), stale detection, server-side write pipeline (type, range, access checks; every attempt emits a `write` event), plugin host (programmatic and from a project-declared directory).
- `@openscada/driver-simulator`: sine, ramp, square, noise, random, counter, writable memory, and a tank that fills/drains depending on a pump signal; deterministic with a seed; optional simulated outage.
- `@openscada/server`: REST `/api/v1` (info, tags, values, connections, screens, write), WebSocket `/ws/v1` (snapshot + batched updates, correlated writes), health endpoints, security headers, static WebUI.
- `@openscada/web`: WebUI with three widgets (value, indicator, trend), ISA-101 style grey theme (light/dark), kiosk mode (`?kiosk=1`), French/English strings, automatic reconnection with data turning bad on link loss.
- `@openscada/cli`: `openscada validate <project>` and `openscada start <project>`.
- Demo project `examples/demo` (tank, pump, conveyor, simulated).

## Tested

| Area                                                                          | How                                                                   | Result                      |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------- |
| Config loading, plugin host, runtime (reconnection, stale, writes), simulator | Vitest, fake timers                                                   | automated                   |
| REST and WebSocket server                                                     | Vitest against a real listening server                                | automated                   |
| WebUI                                                                         | Vitest (pure logic) + Playwright/Chromium end-to-end against the demo | automated, Chromium only    |
| Windows                                                                       | CI matrix (build, lint, tests)                                        | runs in CI; not run by hand |

**Not tested**: any real PLC or network protocol (the simulator is the only driver), other browsers, load/performance targets, long-duration runs, HTTPS/reverse proxy.

## Deliberate limitations and deviations from `docs/architecture.md`

- Drivers run **in-process**; worker-thread isolation (architecture §4.3) is deferred to milestone 4, when the first network drivers need it.
- JSON Schemas live in `packages/core/schemas/` (not a root `schemas/` folder) so they ship with the core package.
- **No authentication**: the server listens on `127.0.0.1` by default and **refuses all writes on non-loopback binds**.
- Trends use a client-side buffer (last 15 minutes since page load); server-side history arrives with milestone 3.
- Tag model is the basic subset (no scaling, calculated tags, CSV import, deadband): milestone 2.
- Git workflow: development stays on the single permitted branch, one commit per milestone, one growing PR, instead of one PR per milestone.
