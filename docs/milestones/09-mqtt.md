# Milestone 9 — MQTT, Sparkplug B, Home Assistant

## Delivered

- **Plugin API v1, additive**: a new plugin kind, the **integration** (`registerIntegration`, `IntegrationFactory`, `IntegrationContext` with a narrow `tags` API). Core: `integrations/*.yaml` files validated by `openscada/integration/v1` and by each integration's options schema, `IntegrationManager` (start/stop with the runtime, failures isolated), writes from integrations through the normal pipeline plus a stricter policy (no read-only, `confirm` or elevated-role tags) and audit as `integration:<name>`, `GET /api/v1/integrations`.
- **`@openscada/driver-mqtt`** (`driver: mqtt`): topics as tags, JSON paths, retained values, publish on write, `passwordEnv`, TLS files, worker isolation.
- **`@openscada/driver-sparkplug`** (`driver: sparkplug-b`): Sparkplug B 3.0 host application — STATE with will, births/deaths/data with aliases, sequence checks and rebirth requests, NCMD/DCMD writes, browse; a hand-written protobuf codec.
- **`@openscada/integration-mqtt`**: `mqtt-publish` and `homeassistant` (MQTT Discovery; binary_sensor/sensor/switch/number/text, availability, birth republish).
- Built-in plugin list shared by the server and CLI (`builtinPlugins`); `openscada validate` now checks integrations; `examples/mqtt` (+ Mosquitto compose) added to `validate:demo`.
- **CI**: new job “MQTT against a real Mosquitto broker”.
- **Docs**: [MQTT guide](../en/mqtt.md) (FR: [guide MQTT](../fr/mqtt.md)).

## Tested

| Area                                                                                    | How                                                 |
| --------------------------------------------------------------------------------------- | --------------------------------------------------- |
| MQTT driver: retained/live, JSON path, coercion, auth, reconnection, write (15 tests)   | in-process broker (aedes)                           |
| Sparkplug B: codec both ways vs `protobufjs` + the official `.proto` (5); driver (11)   | aedes + simulated edge node                         |
| Publisher and Home Assistant bridge (17 tests), loader and write policy/audit (7 tests) | aedes; runtime with a fake driver                   |
| Publisher ↔ driver round trip, retained state, command, HA discovery, Sparkplug birth   | **real Mosquitto 2** (Docker), local run and CI job |
| Example project started with the CLI against Mosquitto; status API and topics checked   | manual, development session                         |

**Not tested**: real Sparkplug edge devices and vendor gateways, other brokers, TLS/client certificates to a broker, WebSocket transport, MQTT 5 specifics, a real Home Assistant instance, throughput, Sparkplug templates/datasets/properties (ignored).

## Deliberate limitations / not built

- Sparkplug: one group per connection, node/device metrics only; no templates, datasets or metric properties; no primary-host handover logic.
- Home Assistant: entities of removed tags are not deleted; no device triggers, no `climate`/`cover` mapping.
- No web UI page for integrations yet (status via the API only).
- `commands` are off by default and cannot reach tags that need a confirmation or the engineer role.
- The proto file used by the Sparkplug tests (`plugins/driver-sparkplug/test/fixtures/sparkplug_b.proto`, EPL-2.0, Eclipse Tahu) is a test fixture only and is not shipped.
