# Writing a driver

A driver is a plugin that speaks one protocol. It implements the `Driver` interface from `@openscada/plugin-api` and is exposed through a `DriverFactory`. The **core** handles reconnection with backoff, polling schedule, quality on failures, timestamps and diagnostics, so a driver stays small. The reference implementation is [`plugins/driver-simulator`](../../plugins/driver-simulator/src/index.ts).

## 1. Package layout

```
plugins/driver-acme/
  package.json
  openscada-plugin.json
  src/index.ts
```

`openscada-plugin.json`:

```json
{
  "id": "@acme/driver-acme",
  "version": "0.1.0",
  "apiVersion": 1,
  "kind": "driver",
  "main": "dist/index.js"
}
```

The server refuses a plugin whose `apiVersion` differs from the one it provides, with an explicit message.

## 2. The driver

```ts
import { definePlugin, type Driver, type DriverFactory } from '@openscada/plugin-api';

class AcmeDriver implements Driver {
  readonly info = { id: 'acme', protocol: 'acme' };
  async connect() {
    /* open the socket; throw on failure */
  }
  async disconnect() {
    /* close it */
  }
  async read(items) {
    // return one result per item: { address, value, quality: 'good' | 'bad' | ..., subQuality? }
    // throw if the whole read failed (the core marks the tags bad and reconnects)
  }
  async write(item, value) {
    return { ok: true };
  }
  diagnostics() {
    return { details: { someCounter: 1 } };
  }
}

const factory: DriverFactory = {
  protocol: 'acme',
  optionsSchema: { type: 'object' },
  create: (ctx, options) => new AcmeDriver(/* … */),
};

export default definePlugin({ register: (host) => host.registerDriver(factory) });
```

Optional methods: `subscribe` (push updates; otherwise the core polls with `read`) and `browse` (address discovery).

## 3. Using it

Declare the plugin directory in `openscada.yaml`:

```yaml
plugins:
  - ../plugins/driver-acme
```

and use it in `connections/plc1.yaml` with `driver: acme` and your `options`. Check with `openscada validate`.

## 4. Testing

Test your driver against a protocol simulator or a recorded exchange, and **state in your PR what was tested on real hardware**. Drivers not validated on real devices must be marked `experimental`.

## 5. Isolation, options and push drivers

- **Options are validated**: `optionsSchema` (JSON Schema, preferably `additionalProperties: false`) is checked against each connection's `options`; errors name the file, line and option.
- **Worker isolation**: set `workerEntry: import.meta.url` (the module whose default export registers the driver) and, for network drivers, `defaultIsolation: 'worker'`. The core then runs the driver in its own worker thread (one per connection, 512 MiB heap limit): a crash, an out-of-memory condition or a driver stuck in a loop affects that connection only, and a failed connection gets a fresh worker. A connection can force `isolation: inline` or `isolation: worker`. Everything crossing the boundary (options, items, values) must be structured-cloneable; `diagnostics()` is sampled once a second.
- **Push drivers**: when `subscribe` exists the core uses it instead of polling. Call `options.onError` when the session dies so the core reconnects; while a subscription is healthy the core keeps unchanged values `good` (it treats the subscription as proof of freshness).
- **`browse`** feeds `openscada browse <project> <connection> [node]`.

## Integrations (since milestone 9)

A plugin can also register an **integration** with `host.registerIntegration({ type, optionsSchema, create(ctx, options) })`. It returns `{ start(), stop(), diagnostics() }` and sees tags only through `ctx.tags` (`list`, `state`, `onChange`, `write`). `write` goes through the server's write pipeline and refuses read-only, `confirm` and elevated-role tags; it is audited as `integration:<name>`. `start()` must not throw for an unreachable peer: retry internally. See [MQTT guide](mqtt.md) and `plugins/integration-mqtt`.
