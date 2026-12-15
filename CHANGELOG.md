# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/) (the plugin API has its own major version, see [docs/en/plugin-api.md](docs/en/plugin-api.md)).

## [1.0.0-rc.1] - 2026-12-11

- IEC 60870-5-104 driver (experimental), tested against lib60870-C.
- Mitsubishi MC protocol / SLMP driver (3E binary frame, experimental), tested against our own responder and frame-checked against `pymcprotocol`.
- Kafka export integration (`type: kafka`: tag changes and alarm events as JSON, keyed by tag name; experimental), tested against Apache Kafka 3.9 including a broker restart and TLS + SASL (PLAIN, SCRAM-SHA-256/512) against a secured broker.
- RADIUS login provider (`type: radius`: PAP over UDP, groups from Filter-Id/Class/Reply-Message; experimental), tested against FreeRADIUS 3.2.
- SQL Server storage backend (`storage.driver: mssql`; experimental): same tables and REST API, transactional migrations under an application lock, `migrate-data` both ways, TLS (`require`/`verify-full`); tested against SQL Server 2022 on Linux. SQL logins only (no Windows/Azure AD authentication, no named instances).
- MariaDB storage backend (`storage.driver: mysql`; experimental): same tables and REST API, `migrate-data` both ways, migration under a named lock; tested against MariaDB 11. MySQL itself untested.
- HTTP webhook integration (tag changes and alarm events as JSON; token, HMAC signature), tested against a real Node-RED; Node-RED flow and Grafana/Prometheus example (dashboard, alert rules) in `examples/`. See docs/en/integrations.md.
- DNP3 master driver (TCP; integrity and event polls, unsolicited, CROB and analog output commands; experimental), tested against its own in-process outstation only.
- BACnet/IP driver (ReadProperty, ReadPropertyMultiple, WriteProperty; experimental), tested against a bacpypes3 device.
- Omron FINS driver (UDP and FINS/TCP, experimental), tested against our own responder and frame-checked against the `fins` Python client.

First release candidate. Everything below is new. **No driver has been validated on real hardware**; see [docs/en/validation.md](docs/en/validation.md) for what was tested, against what, and what was not built.

### Core and configuration

- Project-agnostic core: connections, tags, alarms, screens and integrations come from JSON/YAML files validated by JSON Schema (with file and line in error messages).
- Unified tag model: types, units, scaling, dead band, ranges, groups, quality and sub-quality, calculated tags (expression language, extensible by plugins), CSV import (generic and Studio 5000, experimental).
- Alarms in the spirit of ISA-18.2: priorities, states, acknowledgement, return to normal, first-out, journal with CSV export, escalation.
- Plugin API v1 (drivers, integrations, identity providers, calculation functions), worker-thread isolation of drivers.

### Drivers (all experimental)

- Simulator, Modbus TCP/RTU, OPC UA, MQTT, Sparkplug B (host application), Siemens S7, EtherNet/IP (Logix).

### Server and WebUI

- REST and WebSocket API, ISA-101 style WebUI (value, indicator, trend, alarm table, button, set-point widgets), drag-and-drop screen editor with server-side validation, dark theme and kiosk mode, French and English.
- Local accounts with roles (viewer, operator, engineer, admin), server-side validated writes, confirmation of critical commands, audit trail, HTTPS, login rate limiting.
- LDAP/LDAPS and OpenID Connect sign-in (group to role mapping).
- Alarm notifications (webhook, e-mail, Telegram) with routing, flood limiting and retries; Prometheus `/metrics`.

### Storage and integrations

- SQLite (WAL) by default; PostgreSQL and TimescaleDB; `openscada migrate-data` between them; online `db backup`; InfluxDB 2 export; MQTT publishing; Home Assistant discovery.

### Packaging

- Container image (linux/amd64 and arm64) with compose and Nginx examples.
- Windows: server as a service, station installer, client (Tauri 2) installer. Unsigned unless a certificate is configured.
- CI: lint, build, unit and integration tests on Linux and Windows, browser end-to-end tests, and jobs against real Mosquitto, PostgreSQL, TimescaleDB, InfluxDB, OpenLDAP and Keycloak and against independent S7 and EtherNet/IP servers.

### Also

- WebUI **Diagnostics** page: connections (state, latency, counters), integrations and, for engineers, storage.

### Not included

cloud-specific integrations; Oracle storage; SAML; automatic updates. See [docs/en/validation.md](docs/en/validation.md).

[1.0.0-rc.1]: https://github.com/Installation-04/OpenSCADA/releases/tag/v1.0.0-rc.1
