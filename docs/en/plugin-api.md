# Plugin API (version 1)

OpenSCADA keeps its core small: everything protocol-, vendor- or site-specific is a **plugin**. This page is the contract. The source of truth is [`packages/plugin-api/src/index.ts`](../../packages/plugin-api/src/index.ts), which carries the types and comments; the walk-through for drivers is [Writing a driver](writing-a-driver.md).

## What a plugin can contribute

| Kind (`kind` in the manifest) | Registered with                      | Selected in the project by                           | Example plugin                           |
| ----------------------------- | ------------------------------------ | ---------------------------------------------------- | ---------------------------------------- |
| `driver`                      | `host.registerDriver(factory)`       | `driver:` of a file in `connections/`                | `plugins/driver-modbus`                  |
| `integration`                 | `host.registerIntegration(factory)`  | `type:` of a file in `integrations/`                 | `plugins/integration-notify`             |
| `auth`                        | `host.registerAuthProvider(factory)` | `type:` of an entry of `auth.providers`              | `plugins/auth-ldap`, `plugins/auth-oidc` |
| `calc-function`               | `host.registerFunction(name, fn)`    | the name, in an expression (calculated tags, alarms) | –                                        |

The kinds `widget`, `store` and `notifier` are **reserved** names in the manifest but have no registration call in version 1: widgets are part of the WebUI (`packages/web/src/widgets`), the storage back-ends (SQLite, PostgreSQL/TimescaleDB) are part of `@openscada/storage`, and notifications are integrations (`integration-notify`). A plugin that needs one of them today is a contribution to the core: open an issue first.

## Manifest: `openscada-plugin.json`

```json
{
  "id": "@acme/driver-widget",
  "version": "1.0.0",
  "apiVersion": 1,
  "kind": "driver",
  "main": "dist/index.js"
}
```

`main` is an ES module whose **default export** is `definePlugin({ register(host) { … } })`. The server refuses a plugin whose `apiVersion` differs from the one it provides, naming both numbers. A project loads external plugins with `plugins: [./path/to/plugin-dir]` in `openscada.yaml`; the built-in plugins (everything under `plugins/` in this repository) need no entry.

## Contracts in one table

| Factory               | You provide                                                                                        | The core provides                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `DriverFactory`       | `protocol`, `optionsSchema`, `create(ctx, options)` → `Driver`                                     | reconnection with backoff, polling schedule, quality on failure, timestamps, diagnostics, worker isolation |
| `IntegrationFactory`  | `type`, `optionsSchema`, `create(ctx, options)` → `Integration`                                    | `ctx.tags` (list, state, onChange, audited `write`), `ctx.alarms.onEvent`, `ctx.projectDir`, logger        |
| `AuthProviderFactory` | `type`, `optionsSchema`, `create(ctx, options)` → `PasswordAuthProvider` or `RedirectAuthProvider` | the login routes, sessions, throttling, audit, and the mapping of the identity's groups to a role          |

Rules every plugin follows:

- **Options are validated before `create` is called**, against your `optionsSchema` (JSON Schema draft-07; use `dependencies`, not `dependentSchemas`). Errors name the file, line and option.
- **No secret in a file.** Options that need a password or token take the _name of an environment variable_ (`passwordEnv`, `tokenEnv`, `bindPasswordEnv`, …); read it from `ctx.env` (auth) or `process.env`. Never log it or put it in an error message.
- **Do not throw for an unreachable peer at start**: retry internally and report `connecting` / `error` in `diagnostics()`.
- **A plugin never decides a role.** An identity provider returns who the user is and which groups they are in; the server maps groups to roles with the project's `roleMap`.
- **Writes go through the server.** An integration's `ctx.tags.write` is subject to the same checks as a user's write (type, range, read-only, `confirm`, `writeRole`) and is audited as `integration:<name>`.

## Versioning policy

- `PLUGIN_API_VERSION` is the **major** version of the contract (currently `1`) and is the package major of `@openscada/plugin-api`.
- **Additive changes keep version 1**: new optional fields, new optional methods, new context members (for example `ctx.alarms` and `ctx.projectDir` of integrations, and the `auth` kind, were added during the 0.x series without breaking existing plugins). Plugins must ignore members they do not know.
- **Breaking changes bump the version** (a plugin built for v1 is refused by a server that provides v2, with a clear message). A breaking release is announced in the [changelog](../../CHANGELOG.md) and the old version is supported in parallel for at least one minor release when that is technically possible.
- A plugin lists the `apiVersion` it targets; build it against the matching `@openscada/plugin-api`.

## A first plugin in five steps

1. Copy [`plugins/driver-simulator`](../../plugins/driver-simulator) (a driver) or [`plugins/integration-notify`](../../plugins/integration-notify) (an integration) to a new folder and rename it in `package.json` and `openscada-plugin.json`.
2. Describe your options as a JSON Schema in `optionsSchema`.
3. Implement the contract; keep protocol knowledge out of the core.
4. Test against a protocol simulator or a recorded exchange, and **say in your pull request what was tested against real hardware or services**. A driver not validated on real devices is marked `experimental`.
5. Point a project at it with `plugins: [../acme-driver]` and run `openscada validate <project>`.

See also: [CONTRIBUTING](../../CONTRIBUTING.md), [configuration reference](configuration-reference.md).
