<div align="center">

# OpenSCADA

**An open source, modular, vendor-neutral web SCADA/HMI platform.**

_Connect a PLC by editing a file. Build your screens without touching code._

![Version](https://img.shields.io/badge/version-1.0.0--rc.1-orange)
![CI](https://github.com/Installation-04/OpenSCADA/actions/workflows/ci.yml/badge.svg)
![License](https://img.shields.io/badge/license-Apache--2.0-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-Node.js%20%2B%20React-3178c6)

[Français](README.md) · [Documentation](docs/en/quickstart.md) · [Wiki](wiki/Home.md) · [Validation](docs/en/validation.md) · [Changelog](CHANGELOG.md)

</div>

---

> ⚠️ **Release candidate 1.0.0-rc.1.** Everything works and is tested automatically, but **no driver has been validated on real hardware**: all of them are marked `experimental`. The page [What is validated, what is not](docs/en/validation.md) says, for each part, what it was tested against and what was not built.
>
> 🛑 **OpenSCADA is not a functional-safety system and not an emergency stop.** It must never be the only protection of people, property or the environment.

## ✨ Why OpenSCADA

- 🔌 **Project-agnostic**: no PLC, tag or process hard-coded. Everything comes from JSON/YAML files validated with JSON Schema, with the file and line in error messages.
- 🧩 **Modular**: a tiny core plus plugins for drivers, integrations and identity providers, with a [versioned API](docs/en/plugin-api.md).
- 🖥️ **One codebase, four modes**: Docker, Windows server (service), Windows client, local station. Browser and desktop client share the same WebUI and API.
- 🗃️ **SQLite by default** (WAL), switchable by configuration to PostgreSQL, TimescaleDB, MariaDB or SQL Server, with a migration tool.
- 🎨 **ISA-101 style**: grey background, colour only for abnormal conditions, light/dark themes, kiosk mode, and a drag-and-drop **screen editor** in the browser.
- 🚨 **Alarms in the spirit of ISA-18.2**: priorities, acknowledgement, first-out, journal, escalation and notifications.
- 🔒 **Server-side validated writes**, roles, confirmation of critical commands, audit trail, HTTPS, no secret in files.

## 📦 What is included

| Area             | Content                                                                                                                                           | Level                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Drivers**      | Simulator, Modbus TCP/RTU, OPC UA, MQTT, Sparkplug B (host), Siemens S7, EtherNet/IP (Logix), IEC 104, BACnet/IP, Mitsubishi MC, Omron FINS, DNP3 | `experimental`, tested against simulators |
| **Tags**         | Types, units, scaling, dead band, ranges, groups, calculated tags, CSV import (incl. Studio 5000, experimental)                                   | tested                                    |
| **Alarms**       | States, acknowledgement, first-out, CSV journal, escalation, notifications (webhook, e-mail, Telegram)                                            | tested                                    |
| **Storage**      | SQLite, PostgreSQL, TimescaleDB, MariaDB, SQL Server, InfluxDB 2 export, `migrate-data`, online backup                                            | tested against real servers               |
| **Integrations** | MQTT publishing, Home Assistant (MQTT discovery), Prometheus metrics, HTTP webhook (Node-RED), Kafka, Grafana example                             | real MQTT and Prometheus tooling          |
| **Identity**     | Local accounts and roles, LDAP/LDAPS, RADIUS, OpenID Connect                                                                                      | real OpenLDAP, FreeRADIUS and Keycloak    |
| **Deployment**   | Docker image (amd64/arm64), Windows installers (server, station, Tauri 2 client)                                                                  | built in CI; unsigned                     |

**Not included**: cloud-specific integrations; Oracle; SAML; automatic updates. See [validation](docs/en/validation.md).

## 🚀 Quick start

Requirements: Node.js ≥ 22.13 and pnpm 10 (`corepack enable`).

```bash
git clone https://github.com/Installation-04/OpenSCADA.git
cd OpenSCADA
pnpm install
pnpm demo
```

Open <http://127.0.0.1:8080>: a simulated tank, pump and conveyor. Or with Docker: [Docker guide](docs/en/docker.md). On Windows: [Windows guide](docs/en/windows.md).

> By default (`auth.mode: none`) the server listens on `127.0.0.1` only and **refuses every write** if bound to another address. To expose it, enable login (`auth.mode: local`) and HTTPS: see [security](docs/en/security.md).

## 📚 Documentation

| To…                    | Read                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Get started            | [Quick start](docs/en/quickstart.md) · [Tags and alarms](docs/en/tags-and-alarms.md) · [Screen editor](docs/en/screen-editor.md)                        |
| Configure              | [Configuration reference](docs/en/configuration-reference.md) · [Drivers](docs/en/drivers.md) · [Storage](docs/en/storage.md) · [MQTT](docs/en/mqtt.md) |
| Secure                 | [Security](docs/en/security.md) · [Identity (LDAP, SSO)](docs/en/identity.md) · [Notifications and metrics](docs/en/notifications.md)                   |
| Deploy and operate     | [Docker](docs/en/docker.md) · [Windows](docs/en/windows.md) · [Operations](docs/en/operations.md)                                                       |
| Extend                 | [Plugin API](docs/en/plugin-api.md) · [Writing a driver](docs/en/writing-a-driver.md) · [CONTRIBUTING](CONTRIBUTING.md)                                 |
| Understand the choices | [Architecture](docs/architecture.md) (French) · [Milestones](wiki/Feuille-de-route.md) · [Releasing](RELEASING.md)                                      |

## 🧪 Honesty about testing

The repository has an automated test suite (core, server, WebUI, end to end with Chromium) and CI jobs against **real services**: Mosquitto, PostgreSQL, TimescaleDB, MariaDB, SQL Server, InfluxDB, Kafka, FreeRADIUS, Node-RED, OpenLDAP, Keycloak, `promtool`, and independent S7 and EtherNet/IP servers. What no test covers is stated in [validation](docs/en/validation.md): mostly real hardware, serial lines, heavy loads and long runs.

## 🛡️ Security

**OpenSCADA is not a functional-safety system and not an emergency stop.** To report a vulnerability, see [SECURITY.md](SECURITY.md) (do not open a public issue).

## 🤝 Contributing

Contributions are welcome, above all **validating a driver on real hardware**, new drivers and integrations. See [CONTRIBUTING](CONTRIBUTING.md).

## 📄 License

[Apache-2.0](LICENSE).

## ℹ️ About the name

An older free project has a very similar name ("OpenSCADA"). This repository has no connection with it. The naming question is tracked in [`docs/architecture.md`](docs/architecture.md), section 0.
