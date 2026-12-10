# Contributing / Contribuer

Thanks for helping! Contributions of all sizes are welcome: bug reports, docs, drivers, widgets, integrations, tests.

## Setup

Requirements: Node.js ≥ 22 and pnpm 10 (`corepack enable`).

```bash
pnpm install
pnpm build        # compiles all packages and the WebUI
pnpm test         # unit and integration tests (Vitest)
pnpm lint         # ESLint + Prettier check (pnpm format to fix)
pnpm e2e          # Playwright end-to-end tests (needs Chromium: pnpm exec playwright install chromium)
pnpm demo         # build and run the simulated demo on http://127.0.0.1:8080
```

## Repository layout

See [docs/architecture.md](docs/architecture.md) (French). In short: `packages/` (core, server, web, cli, shared contracts), `plugins/` (drivers and integrations), `examples/` (demo project), `docs/`.

## Guidelines

- TypeScript strict; no `any` without a reason. Code and API in English; docs and UI in French **and** English.
- Add tests with every change. For drivers and integrations, state clearly **what was tested against real hardware/services and what was only tested with simulators or containers**.
- Keep the core free of protocol-, vendor- or project-specific code: those belong in plugins.
- Never commit secrets, real tag exports or customer data.
- Small, focused pull requests with a clear description. Conventional-style commit messages are appreciated.

## Writing a plugin

See [Writing a driver](docs/en/writing-a-driver.md) · [Écrire un driver](docs/fr/ecrire-un-driver.md).

## License

By contributing you agree that your contribution is licensed under Apache-2.0 (see [LICENSE](LICENSE)).
