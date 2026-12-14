# MQTT, Sparkplug B and Home Assistant

Three things share one MQTT connection layer (`mqtt.js`), all **experimental**:

| What                    | Kind        | Id (`driver:` / `type:`) | Use                                                          |
| ----------------------- | ----------- | ------------------------ | ------------------------------------------------------------ |
| MQTT driver             | driver      | `mqtt`                   | read topics as tags, publish on write                        |
| Sparkplug B host driver | driver      | `sparkplug-b`            | read/write the metrics of Sparkplug B edge nodes and devices |
| MQTT publisher          | integration | `mqtt-publish`           | publish OpenSCADA tags to a broker                           |
| Home Assistant bridge   | integration | `homeassistant`          | announce tags to Home Assistant with MQTT Discovery          |

An example project with all of them is in [`examples/mqtt`](../../examples/mqtt) (`docker compose up` there starts a throw-away Mosquitto).

> **Not a safety system.** OpenSCADA is not a functional-safety system and never an emergency stop. Commands received over MQTT are as dangerous as the broker is open: read [Security](#security) before enabling `commands`.

## Integrations (new in plugin API v1)

A driver talks to a field device; an **integration** talks to the outside world about tags. Files live in `integrations/*.yaml`:

```yaml
schema: openscada/integration/v1
name: plant # unique
type: mqtt-publish # registered by a plugin
enabled: true # optional
options: { url: mqtt://broker:1883 } # validated against the integration's JSON Schema
```

Integrations see tags only through a narrow API (list, state, change events, `write`). A write from an integration goes through the **same server pipeline** as any other and is additionally refused when the tag is read-only, requires a confirmation (`confirm: true`) or a role above `operator`; every attempt is recorded in the audit trail as `integration:<name>`. An integration that fails to start is logged and shown in `GET /api/v1/integrations`; it never stops the server. A broker that is down is retried every `reconnectPeriodMs`.

## MQTT driver (`driver: mqtt`)

```yaml
schema: openscada/connection/v1
name: broker
driver: mqtt
options: { url: 'mqtt://broker:1883', username: scada, passwordEnv: MQTT_PASSWORD }
```

| Option                                                | Default       | Meaning                                                           |
| ----------------------------------------------------- | ------------- | ----------------------------------------------------------------- |
| `url`                                                 | –             | `mqtt://`, `mqtts://`, `ws://` or `wss://`                        |
| `username`, `passwordEnv`                             | –             | `passwordEnv` names an **environment variable**; never a password |
| `protocolVersion`                                     | 4             | 4 (MQTT 3.1.1) or 5                                               |
| `qos`                                                 | 1             | subscription QoS                                                  |
| `keepaliveS`, `connectTimeoutMs`                      | 30/5000       |                                                                   |
| `rejectUnauthorized`, `caFile`, `certFile`, `keyFile` | true          | TLS                                                               |
| `writeRetain`, `writeFormat`                          | false / `raw` | how writes are published (`raw` text or `json`)                   |

**Tag address**: `topic` or `topic#json.path` — e.g. `sensors/outdoor#temperature`, `plant/data#values[2]`. Wildcards are refused (one tag = one topic). Payloads: a bare number/boolean/text, or JSON. Retained messages arrive at subscription. A payload that cannot be decoded for the tag type makes the tag `bad` (`config_error`). **A write publishes** the value to the tag's topic (no confirmation from the receiver: a publish is not an acknowledgement).

A topic that never publishes keeps the tag `bad` (`no_data`): MQTT has no “read now”.

## Sparkplug B (`driver: sparkplug-b`)

OpenSCADA acts as a **host application** (Eclipse Sparkplug 3.0): it follows the nodes of **one group**.

```yaml
driver: sparkplug-b
options: { url: 'mqtt://broker:1883', groupId: Plant1, hostId: OpenSCADA }
```

`hostId` (default `openscada`) names the host; with `primaryHost: true` (default) the driver publishes the retained `spBv1.0/STATE/<hostId>` JSON `{"online":true,"timestamp":…}` with an `online:false` will, so edge nodes know the host is alive. Set `primaryHost: false` to be a passive consumer.

**Tag address**: `edge::metric` for a node metric, `edge/device::metric` for a device metric (e.g. `Line1/Mixer::Motor/Speed`).

Behaviour: `NBIRTH`/`DBIRTH` give the metric names, aliases and data types; `NDATA`/`DDATA` update values (aliases resolved); `NDEATH` (with `bdSeq` check, stale deaths are ignored) and `DDEATH` turn the tags `bad`; **a sequence gap or an unknown alias triggers a rebirth request** (`Node Control/Rebirth` NCMD, at most one per 5 s per node); historical (`is_historical`) metrics are ignored for real-time values. **Writes** are sent as `NCMD`/`DCMD` using the data type from the birth certificate; the new value shows only when the edge node reports it. `openscada browse <project> <connection>` lists the metrics seen so far. The payload codec is hand-written (no code generation) and is tested in both directions against `protobufjs` with the unmodified Eclipse Tahu `sparkplug_b.proto`.

## MQTT publisher (`type: mqtt-publish`)

```yaml
schema: openscada/integration/v1
name: plant
type: mqtt-publish
options:
  url: mqtt://broker:1883
  baseTopic: site1/plant # default: openscada/<name>
  include: ['group:Tank1', 'Pump*'] # tag patterns (* ?) or group:<name>; default: all
  exclude: ['Pump9/*']
  format: json # json {"v","q","t","u"} or value (plain)
  retain: true
  qos: 1
  minIntervalMs: 0 # throttle per tag (the latest value is always sent)
  commands: false # accept <baseTopic>/<tag>/set
```

Topics: `<baseTopic>/<tag>` (state), `<baseTopic>/status` (`online`/`offline`, retained, with a will), `<baseTopic>/<tag>/set` (commands, only if `commands: true` and only for writable tags). At every (re)connection the current value of every selected tag is published again. Command payloads: numbers, `true/false/on/off/1/0`, text for string tags; anything else is refused.

## Home Assistant (`type: homeassistant`)

```yaml
type: homeassistant
options: { url: 'mqtt://broker:1883', include: ['group:Tank1'], deviceName: Tank 1 }
```

Uses [MQTT Discovery](https://www.home-assistant.io/integrations/mqtt/#mqtt-discovery): a retained config message on `<discoveryPrefix>/<component>/<nodeId>/<objectId>/config` (default prefix `homeassistant`, `nodeId` = integration name) and the state on `openscada/<nodeId>/<objectId>/state`.

| Tag                                                               | Entity (`commands: false`, default) | With `commands: true`                       |
| ----------------------------------------------------------------- | ----------------------------------- | ------------------------------------------- |
| bool                                                              | `binary_sensor` (`ON`/`OFF`)        | `switch` if writable                        |
| number (unit → `unit_of_measurement`, `state_class: measurement`) | `sensor`                            | `number` (`min`, `max`, `step`) if writable |
| string                                                            | `sensor`                            | `text` if writable                          |

Every entity has `unique_id`, a shared `device` block (manufacturer `OpenSCADA`) and two availability topics (`availability_mode: all`): the bridge's status and its own — an entity becomes **unavailable** when its tag quality is not `good`. When Home Assistant publishes `homeassistant/status = online` (it restarted), everything is announced again. Object ids keep `[A-Za-z0-9_-]`; two tags that collapse to the same id get a numeric suffix. **Entities of a tag you remove are not deleted from Home Assistant** (publish an empty retained config on the same topic, or delete the device there).

## Security

- Use `mqtts://` with `caFile` outside a trusted network; keep `rejectUnauthorized: true`.
- Passwords come from environment variables (`passwordEnv`); none is ever written in a project file or on a command line.
- `commands` is **off by default**. When on, anyone who can publish `…/set` on your broker can write those tags: restrict publishing with broker ACLs (one user for OpenSCADA, one for Home Assistant). Tags with `confirm: true`, `writeRole` above `operator` or `access: read` can never be written by an integration.
- A broker is a shared bus: do not publish tags that should not leave the site (`include`/`exclude`).

## What was tested — and what was not

**Tested** (automated): MQTT driver and publisher/Home Assistant bridge against an in-process broker (`aedes`): retained and live values, JSON paths, type coercion, reconnection after the broker dropped the client, authentication, will/availability, throttling, command policy; Sparkplug B births, alias data, negative integers, historical data, STATE/will, `NDEATH`/stale `bdSeq`, sequence gaps and unknown aliases (rebirth), NCMD/DCMD writes, group isolation, malformed payloads, with a simulated edge node built on `protobufjs`; the loader (unknown type, option validation, duplicates) and the write policy with audit at runtime level. A **real Mosquitto 2** broker (Docker) is used by `plugins/integration-mqtt/test/real-broker.test.ts` (publisher ↔ driver round trip with retained values and a command, Home Assistant discovery retained, a Sparkplug birth) — run in CI and once locally; and the example project was started against it.

**Not tested**: any real Sparkplug edge device or vendor gateway, other brokers (EMQX, HiveMQ, cloud brokers), TLS and client certificates to a broker, WebSocket transport, MQTT 5 specifics (properties are unused), real Home Assistant (field names were checked against its documentation only), throughput and large tag counts, Sparkplug templates/datasets/properties (ignored), multiple primary hosts and the `primaryHost` handover.
