<div align="center">

# OpenSCADA

**Plateforme SCADA/HMI web open source, modulaire et indépendante de tout automate.**

_Branche un automate en changeant un fichier. Construis ton écran sans toucher au code._

![Version](https://img.shields.io/badge/version-1.0.0--rc.1-orange)
![CI](https://github.com/Installation-04/OpenSCADA/actions/workflows/ci.yml/badge.svg)
![Licence](https://img.shields.io/badge/licence-Apache--2.0-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-Node.js%20%2B%20React-3178c6)

[English](README.en.md) · [Documentation](docs/fr/demarrage-rapide.md) · [Wiki](wiki/Home.md) · [Validation](docs/fr/validation.md) · [Journal des changements](CHANGELOG.md)

</div>

---

> ⚠️ **Version candidate 1.0.0-rc.1.** Tout fonctionne et est testé automatiquement, mais **aucun driver n'a été validé sur du vrai matériel** : ils sont tous marqués `experimental`. La page [Ce qui est validé, ce qui ne l'est pas](docs/fr/validation.md) dit, pour chaque partie, contre quoi elle a été testée et ce qui n'a pas été construit.
>
> 🛑 **OpenSCADA n'est pas un système de sécurité fonctionnelle ni un arrêt d'urgence.** Il ne doit jamais être la seule protection des personnes, des biens ou de l'environnement.

## ✨ Pourquoi OpenSCADA

- 🔌 **Agnostique du projet** : aucun automate, tag ou procédé écrit en dur. Tout vient de fichiers JSON/YAML validés par JSON Schema, avec le fichier et la ligne dans les messages d'erreur.
- 🧩 **Modulaire** : un cœur minuscule, et des plugiciels pour les drivers, intégrations et fournisseurs d'identité, avec une [API versionnée](docs/fr/api-des-plugiciels.md).
- 🖥️ **Un seul code, quatre modes** : Docker, serveur Windows (service), client Windows, station locale. Le navigateur et le client bureau utilisent la même WebUI et la même API.
- 🗃️ **SQLite par défaut** (mode WAL), avec bascule par configuration vers PostgreSQL, TimescaleDB, MariaDB ou SQL Server, et un outil de migration.
- 🎨 **Style ISA-101** : fond gris, couleur réservée aux anomalies, thèmes clair/sombre, mode kiosque, **éditeur d'écrans** glisser-déposer dans le navigateur.
- 🚨 **Alarmes dans l'esprit d'ISA-18.2** : priorités, acquittement, first-out, journal, escalade et notifications.
- 🔒 **Écritures validées côté serveur**, rôles, confirmation des commandes critiques, journal d'audit, HTTPS, aucun secret dans les fichiers.

## 📦 Ce qui est livré

| Domaine          | Contenu                                                                                                                                            | Niveau                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| **Drivers**      | Simulateur, Modbus TCP/RTU, OPC UA, MQTT, Sparkplug B (hôte), Siemens S7, EtherNet/IP (Logix), IEC 104, BACnet/IP, Mitsubishi MC, Omron FINS, DNP3 | `experimental`, testés contre des simulateurs |
| **Tags**         | Types, unités, mise à l'échelle, bande morte, plages, groupes, tags calculés, import CSV (dont Studio 5000, expérimental)                          | testé                                         |
| **Alarmes**      | États, acquittement, first-out, journal CSV, escalade, notifications (webhook, courriel, Telegram)                                                 | testé                                         |
| **Stockage**     | SQLite, PostgreSQL, TimescaleDB, MariaDB, SQL Server, export InfluxDB 2, `migrate-data`, sauvegarde en ligne                                       | testé contre de vrais serveurs                |
| **Intégrations** | Publication MQTT, Home Assistant (découverte MQTT), métriques Prometheus, webhook HTTP (Node-RED), Kafka, exemple Grafana                          | MQTT et Prometheus réels                      |
| **Identité**     | Comptes locaux et rôles, LDAP/LDAPS, RADIUS, OpenID Connect                                                                                        | OpenLDAP, FreeRADIUS et Keycloak réels        |
| **Déploiement**  | Image Docker (amd64/arm64), installateurs Windows (serveur, station, client Tauri 2)                                                               | construits en CI; non signés                  |

**Pas livré** : intégrations propres aux nuages; Oracle; SAML; mises à jour automatiques. Voir la [validation](docs/fr/validation.md).

## 🚀 Démarrage rapide

Prérequis : Node.js ≥ 22.13 et pnpm 10 (`corepack enable`).

```bash
git clone https://github.com/Installation-04/OpenSCADA.git
cd OpenSCADA
pnpm install
pnpm demo
```

Ouvre <http://127.0.0.1:8080> : réservoir, pompe et convoyeur simulés. Ou avec Docker : [guide Docker](docs/fr/docker.md). Sous Windows : [guide Windows](docs/fr/windows.md).

> Par défaut (`auth.mode: none`), le serveur n'écoute que sur `127.0.0.1` et **refuse toute écriture** s'il est lié à une autre adresse. Pour l'exposer, active la connexion (`auth.mode: local`) et HTTPS : voir [sécurité](docs/fr/securite.md).

## 📚 Documentation

| Pour…                 | Lis                                                                                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Démarrer              | [Démarrage rapide](docs/fr/demarrage-rapide.md) · [Tags et alarmes](docs/fr/tags-et-alarmes.md) · [Éditeur d'écrans](docs/fr/editeur-decrans.md)                |
| Configurer            | [Référence de configuration](docs/fr/reference-de-configuration.md) · [Drivers](docs/fr/drivers.md) · [Stockage](docs/fr/stockage.md) · [MQTT](docs/fr/mqtt.md) |
| Sécuriser             | [Sécurité](docs/fr/securite.md) · [Identité (LDAP, SSO)](docs/fr/identite.md) · [Notifications et métriques](docs/fr/notifications.md)                          |
| Déployer et exploiter | [Docker](docs/fr/docker.md) · [Windows](docs/fr/windows.md) · [Exploitation](docs/fr/exploitation.md)                                                           |
| Étendre               | [API des plugiciels](docs/fr/api-des-plugiciels.md) · [Écrire un driver](docs/fr/ecrire-un-driver.md) · [CONTRIBUTING](CONTRIBUTING.md)                         |
| Comprendre les choix  | [Architecture](docs/architecture.md) · [Jalons](wiki/Feuille-de-route.md) · [Publier une version](RELEASING.md)                                                 |

## 🧪 Honnêteté sur les tests

Le dépôt a une suite de tests automatisés (cœur, serveur, WebUI, bout en bout avec Chromium) et des tâches de CI contre de **vrais services** : Mosquitto, PostgreSQL, TimescaleDB, MariaDB, SQL Server, InfluxDB, Kafka, FreeRADIUS, Node-RED, OpenLDAP, Keycloak, `promtool`, et des serveurs S7 et EtherNet/IP indépendants. Ce qu'aucun test ne couvre est dit dans [validation](docs/fr/validation.md) : surtout le matériel réel, les liaisons série, les grosses charges et les longues durées.

## 🛡️ Sécurité

**OpenSCADA n'est pas un système de sécurité fonctionnelle ni un arrêt d'urgence.** Pour signaler une vulnérabilité, voir [SECURITY.md](SECURITY.md) (ne pas ouvrir de ticket public).

## 🤝 Contribuer

Les contributions sont bienvenues, surtout **la validation d'un driver sur du vrai matériel**, les nouveaux drivers et les intégrations. Voir [CONTRIBUTING](CONTRIBUTING.md) et [Contribuer](wiki/Contribuer.md).

## 📄 Licence

[Apache-2.0](LICENSE).

## ℹ️ À propos du nom

Un autre projet libre plus ancien porte un nom très proche (« OpenSCADA »). Ce dépôt n'a aucun lien avec lui. La question du nom est suivie dans [`docs/architecture.md`](docs/architecture.md), section 0.
