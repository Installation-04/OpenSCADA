<div align="center">

# OpenSCADA

**Plateforme SCADA/HMI web open source, modulaire et indépendante de tout automate.**

_Branche un automate en changeant un fichier. Construis ton écran sans toucher au code._

![Statut](<https://img.shields.io/badge/statut-jalon%2012%20(alpha)-orange>)
![CI](https://github.com/Installation-04/OpenSCADA/actions/workflows/ci.yml/badge.svg)
![Licence](https://img.shields.io/badge/licence-Apache--2.0-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-Node.js%20%2B%20React-3178c6)

[English](README.en.md) · [Architecture](docs/architecture.md) · [Wiki](wiki/Home.md) · [Feuille de route](wiki/Feuille-de-route.md)

</div>

---

> ⚠️ **Alpha — jalon 12 sur 13.** Fonctionnent : cœur, simulateur, serveur REST/WebSocket, WebUI (valeur, voyant, tendance, tableau d'alarmes), tags avec échelle et bande morte, tags calculés, import CSV, alarmes avec acquittement et journal CSV, **stockage SQLite (WAL) : historique, journal et état des alarmes persistants**, **drivers Modbus TCP/RTU et OPC UA (expérimentaux, testés contre des serveurs simulés), isolés en worker threads**, **éditeur d'écrans dans le navigateur** (glisser-déposer, propriétés, annuler/rétablir, validation serveur), **connexion, rôles (viewer, operator, engineer, admin), écritures validées côté serveur avec confirmation des commandes critiques, journal d'audit et HTTPS**, **image Docker (amd64/arm64) avec compose et exemple Nginx** ([guide](docs/fr/docker.md)), **installateurs Windows non signés (serveur en service, client Tauri 2, station)** ([guide](docs/fr/windows.md)), **MQTT, Sparkplug B (application hôte) et Home Assistant (découverte MQTT), expérimentaux, testés contre un broker en processus et un vrai Mosquitto** ([guide](docs/fr/mqtt.md)), **stockage PostgreSQL/TimescaleDB, outil de migration SQLite ↔ PostgreSQL et export InfluxDB 2, testés contre de vrais serveurs** ([guide](docs/fr/stockage.md)), **drivers Siemens S7 et EtherNet/IP (Logix), expérimentaux, testés seulement contre des serveurs logiciels** ([guide](docs/fr/drivers.md)), **connexion par LDAP et par authentification unique OpenID Connect, testée contre un vrai OpenLDAP et un vrai Keycloak** ([guide](docs/fr/identite.md)), **notifications d'alarmes (webhook, courriel, Telegram) avec escalade et métriques Prometheus** ([guide](docs/fr/notifications.md)), projet de démonstration. **Le reste de la liste ci-dessous est encore à venir** (autres protocoles, Active Directory validé, autres intégrations…). Aucun automate réel n'a été testé. Voir [jalon 1](docs/milestones/01-skeleton.md), [jalon 2](docs/milestones/02-tags-and-alarms.md), [jalon 3](docs/milestones/03-storage.md) [jalon 4](docs/milestones/04-drivers.md), [jalon 5](docs/milestones/05-screen-editor.md) [jalon 6](docs/milestones/06-security.md), [jalon 7](docs/milestones/07-docker.md), [jalon 8](docs/milestones/08-windows.md), [jalon 9](docs/milestones/09-mqtt.md), [jalon 10](docs/milestones/10-databases.md), [jalon 11](docs/milestones/11-industrial.md) et [jalon 12](docs/milestones/12-identity-notifications.md).

## ✨ Pourquoi OpenSCADA

- 🔌 **Agnostique du projet** : aucun automate, tag ou procédé écrit en dur. Tout vient de fichiers JSON/YAML validés par JSON Schema.
- 🧩 **Modulaire** : un cœur minuscule, et des plugins pour les drivers, widgets, intégrations, stockage, authentification et notifications.
- 🖥️ **Un seul code, quatre modes** : Docker, serveur Windows (service), client Windows, station locale. Le navigateur et le client bureau utilisent la même WebUI et la même API.
- 🗃️ **SQLite par défaut** (mode WAL), avec bascule par configuration vers PostgreSQL, TimescaleDB, InfluxDB et d'autres.
- 🎨 **Style ISA-101** : fond gris, couleur réservée aux anomalies, thèmes clair/sombre, mode kiosque.
- 🔒 **Écritures validées côté serveur**, rôles, audit de chaque commande.

## 🧭 Ce qui est prévu

| Domaine          | Cible                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Drivers**      | Simulateur, OPC UA, Modbus TCP/RTU, puis EtherNet/IP, Siemens S7, Mitsubishi MC/SLMP, Omron FINS, BACnet/IP, DNP3, IEC 60870-5-104, MQTT/Sparkplug B |
| **Tags**         | Types, unités, mise à l'échelle, plages, groupes, tags calculés, import CSV (dont Studio 5000), découverte                                           |
| **Écrans**       | Éditeur glisser-déposer dans le navigateur, écrans en JSON, symboles SVG animés                                                                      |
| **Alarmes**      | Priorités, états, first-out, journal, export CSV, escalade, notifications                                                                            |
| **Historique**   | Stockage pluggable, tendances temps réel et historiques, export                                                                                      |
| **Intégrations** | Home Assistant, MQTT, Node-RED, bases SQL/séries temporelles, Kafka, clouds, Grafana, Prometheus…                                                    |
| **Identité**     | Comptes locaux, LDAP/AD, OAuth2/OIDC                                                                                                                 |
| **Diagnostics**  | État des connexions, latence, audit, métriques Prometheus                                                                                            |

Le détail, les choix techniques et les jalons sont dans [`docs/architecture.md`](docs/architecture.md).

## 🚀 Démarrage rapide

Prérequis : Node.js ≥ 22 et pnpm 10 (`corepack enable`).

```bash
git clone https://github.com/Installation-04/OpenSCADA.git
cd OpenSCADA
pnpm install
pnpm demo
```

Ouvre <http://127.0.0.1:8080> : réservoir, pompe et convoyeur simulés. Détails : [démarrage rapide](docs/fr/demarrage-rapide.md) · [tags et alarmes](docs/fr/tags-et-alarmes.md) · [écrire un driver](docs/fr/ecrire-un-driver.md) · [sécurité](docs/fr/securite.md).

> Par défaut (`auth.mode: none`), le serveur n'écoute que sur `127.0.0.1` et **refuse toute écriture** s'il est lié à une autre adresse. Pour l'exposer, active la connexion (`auth.mode: local`) et HTTPS : voir [sécurité](docs/fr/securite.md).

## 🗺️ Feuille de route

13 jalons, un pull request par jalon, du squelette et du simulateur jusqu'à la release 1.0 : voir la [feuille de route](wiki/Feuille-de-route.md).

## 🧪 Honnêteté sur les tests

Chaque jalon indiquera ce qui a été testé contre un simulateur ou un conteneur, et ce qui l'a été sur du vrai matériel ou un vrai service. Tant qu'un driver n'a pas été validé sur du vrai automate, il sera marqué `experimental`.

## 🛡️ Sécurité

**OpenSCADA n'est pas un système de sécurité fonctionnelle ni un arrêt d'urgence.** Il ne doit jamais être la seule protection des personnes, des biens ou de l'environnement. Voir [SECURITY](wiki/Securite.md) pour le signalement de vulnérabilités (le fichier `SECURITY.md` officiel arrivera avec le jalon 1).

## 🤝 Contribuer

Les contributions sont bienvenues, surtout pour les drivers, widgets et intégrations. Pendant la phase de planification, le plus utile est de commenter le [plan d'architecture](docs/architecture.md). Voir [Contribuer](wiki/Contribuer.md).

## 📄 Licence

[Apache-2.0](LICENSE).

## ℹ️ À propos du nom

Un autre projet libre plus ancien porte un nom très proche (« OpenSCADA »). Ce dépôt n'a aucun lien avec lui. La question du nom est suivie dans [`docs/architecture.md`](docs/architecture.md), section 0.
