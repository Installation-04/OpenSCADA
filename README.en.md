<div align="center">

# OpenSCADA

**An open source, modular, vendor-neutral web SCADA/HMI platform.**

_Connect a PLC by editing a file. Build your screens without touching code._

![Status](<https://img.shields.io/badge/status-milestone%2012%20(alpha)-orange>)
![CI](https://github.com/Installation-04/OpenSCADA/actions/workflows/ci.yml/badge.svg)
![License](https://img.shields.io/badge/license-Apache--2.0-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-Node.js%20%2B%20React-3178c6)

[Français](README.md) · [Architecture](docs/architecture.md) · [Wiki](wiki/Home.md) · [Roadmap](wiki/Feuille-de-route.md)

</div>

---

> ⚠️ **Alpha — milestone 12 of 13.** Working: core, simulator, REST/WebSocket server, WebUI (value, indicator, trend, alarm table), scaled tags with deadband, calculated tags, CSV import, alarms with acknowledgement and CSV journal, **SQLite (WAL) storage: persistent history, alarm journal and alarm state**, **Modbus TCP/RTU and OPC UA drivers (experimental, tested against simulated servers), isolated in worker threads**, **in-browser screen editor** (drag and drop, properties, undo/redo, server-side validation), **login, roles (viewer, operator, engineer, admin), server-side write control with confirmation of critical commands, audit trail and HTTPS**, **Docker image (amd64/arm64) with compose and an Nginx example** ([guide](docs/en/docker.md)), **unsigned Windows installers (server as a service, Tauri 2 client, station)** ([guide](docs/en/windows.md)), **MQTT, Sparkplug B (host application) and Home Assistant (MQTT Discovery), experimental, tested against an in-process broker and a real Mosquitto** ([guide](docs/en/mqtt.md)), **PostgreSQL/TimescaleDB storage, a SQLite ↔ PostgreSQL migration tool and an InfluxDB 2 export, tested against real servers** ([guide](docs/en/storage.md)), **Siemens S7 and EtherNet/IP (Logix) drivers, experimental, tested only against software servers** ([guide](docs/en/drivers.md)), **LDAP and OpenID Connect single sign-on, tested against a real OpenLDAP and a real Keycloak** ([guide](docs/en/identity.md)), **alarm notifications (webhook, e-mail, Telegram) with escalation, and Prometheus metrics** ([guide](docs/en/notifications.md)), demo project. **Everything else listed below is still to come** (other protocols, validated Active Directory, more integrations…). No real PLC has been tested. See [milestone 1](docs/milestones/01-skeleton.md), [milestone 2](docs/milestones/02-tags-and-alarms.md), [milestone 3](docs/milestones/03-storage.md) [milestone 4](docs/milestones/04-drivers.md), [milestone 5](docs/milestones/05-screen-editor.md) [milestone 6](docs/milestones/06-security.md), [milestone 7](docs/milestones/07-docker.md), [milestone 8](docs/milestones/08-windows.md), [milestone 9](docs/milestones/09-mqtt.md), [milestone 10](docs/milestones/10-databases.md), [milestone 11](docs/milestones/11-industrial.md) and [milestone 12](docs/milestones/12-identity-notifications.md).

## ✨ Why OpenSCADA

- 🔌 **Project-agnostic**: no PLC, tag or process hard-coded. Everything comes from JSON/YAML files validated with JSON Schema.
- 🧩 **Modular**: a tiny core plus plugins for drivers, widgets, integrations, storage, authentication and notifications.
- 🖥️ **One codebase, four modes**: Docker, Windows server (service), Windows client, local station. Browser and desktop client share the same WebUI and API.
- 🗃️ **SQLite by default** (WAL), switchable by configuration to PostgreSQL, TimescaleDB, InfluxDB and others.
- 🎨 **ISA-101 style**: grey background, colour only for abnormal conditions, light/dark themes, kiosk mode.
- 🔒 **Server-side validated writes**, roles, audit of every command.

## 🧭 Planned scope

| Area             | Target                                                                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Drivers**      | Simulator, OPC UA, Modbus TCP/RTU, then EtherNet/IP, Siemens S7, Mitsubishi MC/SLMP, Omron FINS, BACnet/IP, DNP3, IEC 60870-5-104, MQTT/Sparkplug B |
| **Tags**         | Types, units, scaling, ranges, groups, calculated tags, CSV import (incl. Studio 5000), discovery                                                   |
| **Screens**      | In-browser drag-and-drop editor, JSON screens, animated SVG symbols                                                                                 |
| **Alarms**       | Priorities, states, first-out, journal, CSV export, escalation, notifications                                                                       |
| **History**      | Pluggable storage, live and historical trends, export                                                                                               |
| **Integrations** | Home Assistant, MQTT, Node-RED, SQL/time-series databases, Kafka, clouds, Grafana, Prometheus…                                                      |
| **Identity**     | Local accounts, LDAP/AD, OAuth2/OIDC                                                                                                                |
| **Diagnostics**  | Connection health, latency, audit, Prometheus metrics                                                                                               |

## 🚀 Quick start

Requirements: Node.js ≥ 22 and pnpm 10 (`corepack enable`).

```bash
git clone https://github.com/Installation-04/OpenSCADA.git
cd OpenSCADA
pnpm install
pnpm demo
```

Open <http://127.0.0.1:8080>: simulated tank, pump and conveyor. More: [quick start](docs/en/quickstart.md) · [tags and alarms](docs/en/tags-and-alarms.md) · [writing a driver](docs/en/writing-a-driver.md) · [security](docs/en/security.md).

> By default (`auth.mode: none`) the server listens on `127.0.0.1` only and **refuses all writes** when bound to another address. To expose it, enable login (`auth.mode: local`) and HTTPS: see [security](docs/en/security.md).

## 🧪 Testing honesty

Each milestone will state what was tested against a simulator or container versus real hardware or a real service. Drivers not validated on real PLCs stay flagged `experimental`.

## 🛡️ Safety

**OpenSCADA is not a functional-safety system nor an emergency stop.** It must never be the only protection for people, property or the environment.

## 🤝 Contributing · 📄 License

See [Contributing](wiki/Contribuer.md). Licensed under [Apache-2.0](LICENSE).
