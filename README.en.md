<div align="center">

# OpenSCADA

**An open source, modular, vendor-neutral web SCADA/HMI platform.**

*Connect a PLC by editing a file. Build your screens without touching code.*

![Status](https://img.shields.io/badge/status-planning-orange)
![License](https://img.shields.io/badge/license-Apache--2.0-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-Node.js%20%2B%20React-3178c6)

[Français](README.md) · [Architecture](docs/architecture.md) · [Wiki](wiki/Home.md) · [Roadmap](wiki/Feuille-de-route.md)

</div>

---

> ⚠️ **Planning phase.** The repository currently contains only the [architecture plan](docs/architecture.md) (written in French) and starter docs. **None of the features below is implemented yet.** This README describes the target, not the current state.

## ✨ Why OpenSCADA

- 🔌 **Project-agnostic**: no PLC, tag or process hard-coded. Everything comes from JSON/YAML files validated with JSON Schema.
- 🧩 **Modular**: a tiny core plus plugins for drivers, widgets, integrations, storage, authentication and notifications.
- 🖥️ **One codebase, four modes**: Docker, Windows server (service), Windows client, local station. Browser and desktop client share the same WebUI and API.
- 🗃️ **SQLite by default** (WAL), switchable by configuration to PostgreSQL, TimescaleDB, InfluxDB and others.
- 🎨 **ISA-101 style**: grey background, colour only for abnormal conditions, light/dark themes, kiosk mode.
- 🔒 **Server-side validated writes**, roles, audit of every command.

## 🧭 Planned scope

| Area | Target |
|---|---|
| **Drivers** | Simulator, OPC UA, Modbus TCP/RTU, then EtherNet/IP, Siemens S7, Mitsubishi MC/SLMP, Omron FINS, BACnet/IP, DNP3, IEC 60870-5-104, MQTT/Sparkplug B |
| **Tags** | Types, units, scaling, ranges, groups, calculated tags, CSV import (incl. Studio 5000), discovery |
| **Screens** | In-browser drag-and-drop editor, JSON screens, animated SVG symbols |
| **Alarms** | Priorities, states, first-out, journal, CSV export, escalation, notifications |
| **History** | Pluggable storage, live and historical trends, export |
| **Integrations** | Home Assistant, MQTT, Node-RED, SQL/time-series databases, Kafka, clouds, Grafana, Prometheus… |
| **Identity** | Local accounts, LDAP/AD, OAuth2/OIDC |
| **Diagnostics** | Connection health, latency, audit, Prometheus metrics |

## 🚀 Quick start

*Available from milestone 1.* The goal is to run the demo (tank, pump, conveyor, simulated) in under five minutes with Docker or the Windows installer. Exact commands will be published here once they exist.

## 🧪 Testing honesty

Each milestone will state what was tested against a simulator or container versus real hardware or a real service. Drivers not validated on real PLCs stay flagged `experimental`.

## 🛡️ Safety

**OpenSCADA is not a functional-safety system nor an emergency stop.** It must never be the only protection for people, property or the environment.

## 🤝 Contributing · 📄 License

See [Contributing](wiki/Contribuer.md). Licensed under [Apache-2.0](LICENSE).
