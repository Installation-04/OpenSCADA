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

> In milestone 1 drivers run in the server process. Worker-thread isolation is planned with the first network drivers (milestone 4).
