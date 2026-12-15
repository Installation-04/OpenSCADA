# What is validated, what is not

OpenSCADA 1.0.0-rc.1 is a **release candidate**. This page is the one place that says, for every part, **what it was tested against** and **what was never tested**. Each guide has the details in its own _Tested / not tested_ section.

> **OpenSCADA is not a functional-safety system and not an emergency stop.** It must never be the only protection of people, property or the environment (IEC 61508 / ISO 13849 are out of scope). Commissioning on a real plant needs your own acceptance tests.

## Levels

| Level               | Meaning                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------ |
| **Real service**    | Tested in CI or locally against the real product (a container of the real server software) |
| **Independent sim** | Tested against a separate implementation of the protocol, not written for this project     |
| **Own sim / unit**  | Tested against a test double written for this project, or by unit tests only               |
| **Not tested**      | Built, but never run against anything real                                                 |
| **Not built**       | Planned in the mission, not part of this release                                           |

**No driver has been validated on real hardware** (no PLC, meter, drive, gateway or serial adapter). Every driver is therefore marked `experimental`.

## Drivers

| Driver                   | Tested against                                                   | Level           | Guide                       |
| ------------------------ | ---------------------------------------------------------------- | --------------- | --------------------------- |
| Simulator                | itself (deterministic generators)                                | Own sim / unit  | [quickstart](quickstart.md) |
| Modbus TCP               | `modbus-serial` server (independent implementation)              | Independent sim | [drivers](drivers.md)       |
| Modbus RTU               | scripted serial gateway over TCP; CRC published examples         | Own sim / unit  | [drivers](drivers.md)       |
| OPC UA                   | node-opcua server (subscriptions, security `Basic256Sha256`)     | Independent sim | [drivers](drivers.md)       |
| MQTT, Sparkplug B (host) | in-process broker and a real Mosquitto; Tahu `sparkplug_b.proto` | Real service    | [mqtt](mqtt.md)             |
| Siemens S7               | python-snap7 server                                              | Independent sim | [drivers](drivers.md)       |
| EtherNet/IP (Logix)      | cpppo server                                                     | Independent sim | [drivers](drivers.md)       |
| IEC 60870-5-104          | lib60870-C server (via c104)                                     | Independent sim | [drivers](drivers.md)       |
| BACnet/IP                | bacpypes3 device (independent BACnet stack)                      | Independent sim | [drivers](drivers.md)       |
| Mitsubishi MC / SLMP     | Own responder; frames identical to `pymcprotocol`                | Own sim / unit  | [drivers](drivers.md)       |
| Omron FINS               | Own responder (UDP + TCP); frames identical to the `fins` client | Own sim / unit  | [drivers](drivers.md)       |
| DNP3 (master)            | Own in-process outstation; frame layout checked vs `opendnp3`    | Own sim / unit  | [drivers](drivers.md)       |

## Storage and integrations

| Part                              | Tested against                                                                            | Level           |
| --------------------------------- | ----------------------------------------------------------------------------------------- | --------------- |
| SQLite (WAL)                      | the full storage contract, restarts, backup                                               | Real service    |
| PostgreSQL 16, TimescaleDB        | the same contract, concurrent migration, killed connections                               | Real service    |
| `migrate-data`                    | SQLite ↔ PostgreSQL, both ways, resume                                                    | Real service    |
| InfluxDB 2 export                 | writes read back with Flux                                                                | Real service    |
| MQTT publishing                   | Mosquitto                                                                                 | Real service    |
| Home Assistant discovery          | field names checked in its documentation only                                             | Own sim / unit  |
| Webhook, Telegram                 | a local HTTP server and a mock Bot API                                                    | Own sim / unit  |
| E-mail (SMTP)                     | `smtp-server`, an independent SMTP implementation                                         | Independent sim |
| Prometheus `/metrics`             | `promtool check metrics` (Prometheus itself)                                              | Real service    |
| HTTP webhook export               | local HTTP server and a real Node-RED (HTTP in)                                           | Independent sim |
| Grafana/Prometheus example        | dashboard and rules checked against `/metrics`; `promtool check rules`                    | Own sim / unit  |
| MariaDB 11 (`driver: mysql`)      | the same contract, concurrent migration, killed connection, `migrate-data`                | Real service    |
| Kafka export                      | Apache Kafka 3.9 (consumer read-back, broker restart, TLS + SASL PLAIN/SCRAM)             | Real service    |
| SQL Server 2022 (`driver: mssql`) | the same contract, concurrent migration, rollback, killed connection, TLS, `migrate-data` | Real service    |
| Oracle, cloud-specific plugins    | –                                                                                         | **Not built**   |

## Identity and security

| Part                                     | Tested against                                  | Level          |
| ---------------------------------------- | ----------------------------------------------- | -------------- |
| Local accounts, roles, audit             | every role against every endpoint; Chromium     | Own sim / unit |
| LDAP / LDAPS / StartTLS                  | OpenLDAP (osixia 1.5.0)                         | Real service   |
| OpenID Connect                           | Keycloak 26, plus a mock provider for forgeries | Real service   |
| Active Directory, Entra ID, Okta, Google | –                                               | **Not tested** |
| RADIUS (PAP)                             | FreeRADIUS 3.2 (+ scripted forgeries)           | Real service   |
| SAML, two-factor                         | –                                               | **Not built**  |
| Penetration test                         | –                                               | **Not done**   |

## Packaging and WebUI

| Part                                 | Tested                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------- |
| Container image, linux/amd64         | built, started, health check, smoke test in CI                          |
| Container image, linux/arm64         | **built under QEMU only**, never run                                    |
| Windows server service, station      | installed, started and removed in CI (windows-latest)                   |
| Windows client (Tauri 2)             | installed, started and removed in CI; the window content is not checked |
| Code signing                         | **never run** (no certificate); releases are unsigned                   |
| WebUI                                | Chromium (end-to-end); not other browsers, not touch screens            |
| Publication to GHCR / GitHub Release | runs on a version tag only; **not yet exercised**                       |
| Diagnostics page in the WebUI        | end-to-end test in Chromium (connection row, back to the screen)        |

## Never tested anywhere

Real PLCs and field devices; serial lines (RS-485 timing, Windows `COM` ports); thousands of tags or high alarm rates; very large databases; long-duration runs (days); clustered or redundant deployments; Windows 10 and ARM64 Windows; Podman, Kubernetes, Traefik; certificates from a real certification authority.

## What to do before relying on it

1. Run your own acceptance test against your devices, with the process in a safe state.
2. Keep every safety function in hardware or in a certified safety PLC.
3. Report what you find: a driver validated on real hardware is the most useful contribution (see [CONTRIBUTING](../../CONTRIBUTING.md)).
