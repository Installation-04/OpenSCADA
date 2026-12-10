<div align="center">

# OpenSCADA

**Plateforme SCADA/HMI web open source, modulaire et indépendante de tout automate.**

*Branche un automate en changeant un fichier. Construis ton écran sans toucher au code.*

![Statut](https://img.shields.io/badge/statut-planification-orange)
![Licence](https://img.shields.io/badge/licence-Apache--2.0-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-Node.js%20%2B%20React-3178c6)

[English](README.en.md) · [Architecture](docs/architecture.md) · [Wiki](wiki/Home.md) · [Feuille de route](wiki/Feuille-de-route.md)

</div>

---

> ⚠️ **Projet en phase de planification.** À ce jour, le dépôt ne contient que le [plan d'architecture](docs/architecture.md) et la documentation de départ. **Aucune fonctionnalité décrite ci-dessous n'est encore implémentée.** Ce README décrit la cible, pas l'état actuel.

## ✨ Pourquoi OpenSCADA

- 🔌 **Agnostique du projet** : aucun automate, tag ou procédé écrit en dur. Tout vient de fichiers JSON/YAML validés par JSON Schema.
- 🧩 **Modulaire** : un cœur minuscule, et des plugins pour les drivers, widgets, intégrations, stockage, authentification et notifications.
- 🖥️ **Un seul code, quatre modes** : Docker, serveur Windows (service), client Windows, station locale. Le navigateur et le client bureau utilisent la même WebUI et la même API.
- 🗃️ **SQLite par défaut** (mode WAL), avec bascule par configuration vers PostgreSQL, TimescaleDB, InfluxDB et d'autres.
- 🎨 **Style ISA-101** : fond gris, couleur réservée aux anomalies, thèmes clair/sombre, mode kiosque.
- 🔒 **Écritures validées côté serveur**, rôles, audit de chaque commande.

## 🧭 Ce qui est prévu

| Domaine | Cible |
|---|---|
| **Drivers** | Simulateur, OPC UA, Modbus TCP/RTU, puis EtherNet/IP, Siemens S7, Mitsubishi MC/SLMP, Omron FINS, BACnet/IP, DNP3, IEC 60870-5-104, MQTT/Sparkplug B |
| **Tags** | Types, unités, mise à l'échelle, plages, groupes, tags calculés, import CSV (dont Studio 5000), découverte |
| **Écrans** | Éditeur glisser-déposer dans le navigateur, écrans en JSON, symboles SVG animés |
| **Alarmes** | Priorités, états, first-out, journal, export CSV, escalade, notifications |
| **Historique** | Stockage pluggable, tendances temps réel et historiques, export |
| **Intégrations** | Home Assistant, MQTT, Node-RED, bases SQL/séries temporelles, Kafka, clouds, Grafana, Prometheus… |
| **Identité** | Comptes locaux, LDAP/AD, OAuth2/OIDC |
| **Diagnostics** | État des connexions, latence, audit, métriques Prometheus |

Le détail, les choix techniques et les jalons sont dans [`docs/architecture.md`](docs/architecture.md).

## 🚀 Démarrage rapide

*Disponible à partir du jalon 1.* La cible est de lancer la démo (réservoir, pompe, convoyeur en simulation) en moins de cinq minutes, soit avec Docker, soit avec l'installateur Windows. Les commandes exactes seront publiées ici dès qu'elles existeront.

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
