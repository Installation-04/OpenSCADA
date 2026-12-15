# Ce qui est validé, ce qui ne l'est pas

OpenSCADA 1.0.0-rc.1 est une **version candidate**. Cette page est le seul endroit qui dit, pour chaque partie, **contre quoi elle a été testée** et **ce qui n'a jamais été testé**. Chaque guide donne les détails dans sa propre section _Testé / pas testé_.

> **OpenSCADA n'est pas un système de sécurité fonctionnelle ni un arrêt d'urgence.** Il ne doit jamais être la seule protection des personnes, des biens ou de l'environnement (CEI 61508 / ISO 13849 hors périmètre). La mise en service sur une vraie installation demande tes propres essais de réception.

## Niveaux

| Niveau                | Signification                                                                          |
| --------------------- | -------------------------------------------------------------------------------------- |
| **Vrai service**      | Testé en CI ou en local contre le vrai produit (un conteneur du vrai logiciel serveur) |
| **Simulateur indép.** | Testé contre une autre implémentation du protocole, non écrite pour ce projet          |
| **Simulé / unitaire** | Testé contre un faux écrit pour ce projet, ou par tests unitaires seulement            |
| **Pas testé**         | Construit, mais jamais exécuté contre quoi que ce soit de réel                         |
| **Pas construit**     | Prévu dans la mission, absent de cette version                                         |

**Aucun driver n'a été validé sur du vrai matériel** (aucun automate, compteur, variateur, passerelle ni adaptateur série). Tous les drivers sont donc marqués `experimental`.

## Drivers

| Driver                   | Testé contre                                                         | Niveau                    | Guide                            |
| ------------------------ | -------------------------------------------------------------------- | ------------------------- | -------------------------------- |
| Simulateur               | lui-même (générateurs déterministes)                                 | Simulé / unitaire         | [démarrage](demarrage-rapide.md) |
| Modbus TCP               | serveur `modbus-serial` (implémentation indépendante)                | Simulateur indép.         | [drivers](drivers.md)            |
| Modbus RTU               | passerelle série scriptée sur TCP; exemples publiés de CRC           | Simulé / unitaire         | [drivers](drivers.md)            |
| OPC UA                   | serveur node-opcua (abonnements, sécurité `Basic256Sha256`)          | Simulateur indép.         | [drivers](drivers.md)            |
| MQTT, Sparkplug B (hôte) | courtier en processus et vrai Mosquitto; `sparkplug_b.proto` de Tahu | Vrai service              | [mqtt](mqtt.md)                  |
| Siemens S7               | serveur python-snap7                                                 | Simulateur indép.         | [drivers](drivers.md)            |
| EtherNet/IP (Logix)      | serveur cpppo                                                        | Simulateur indép.         | [drivers](drivers.md)            |
| IEC 60870-5-104          | serveur lib60870-C (via c104)                                        | Simulateur indép.         | [drivers](drivers.md)            |
| BACnet/IP                | appareil bacpypes3 (pile BACnet indépendante)                        | Simulateur indép.         | [drivers](drivers.md)            |
| Mitsubishi MC / SLMP     | Répondeur maison; trames identiques à `pymcprotocol`                 | Sim. maison / unitaire    | [drivers](drivers.md)            |
| Omron FINS               | Répondeur maison (UDP + TCP); trames identiques au client `fins`     | Sim. maison / unitaire    | [drivers](drivers.md)            |
| DNP3 (maître)            | Station propre en mémoire; trame recoupée avec `opendnp3`            | Simulateur propre / unit. | [drivers](drivers.md)            |

## Stockage et intégrations

| Partie                                            | Testé contre                                                                                    | Niveau                    |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------- |
| SQLite (WAL)                                      | tout le contrat de stockage, redémarrages, sauvegarde                                           | Vrai service              |
| PostgreSQL 16, TimescaleDB                        | le même contrat, migration concurrente, connexions coupées                                      | Vrai service              |
| `migrate-data`                                    | SQLite ↔ PostgreSQL, dans les deux sens, reprise                                                | Vrai service              |
| Export InfluxDB 2                                 | écritures relues avec Flux                                                                      | Vrai service              |
| Publication MQTT                                  | Mosquitto                                                                                       | Vrai service              |
| Découverte Home Assistant                         | noms de champs vérifiés dans sa documentation seulement                                         | Simulé / unitaire         |
| Webhook, Telegram                                 | un serveur HTTP local et une fausse API Bot                                                     | Simulé / unitaire         |
| Courriel (SMTP)                                   | `smtp-server`, une implémentation SMTP indépendante                                             | Simulateur indép.         |
| `/metrics` Prometheus                             | `promtool check metrics` (Prometheus lui-même)                                                  | Vrai service              |
| Export webhook HTTP                               | serveur HTTP local et un vrai Node-RED (HTTP in)                                                | Simulateur indép.         |
| Exemple Grafana/Prometheus                        | tableau de bord et règles vérifiés contre `/metrics`; `promtool check rules`                    | Simulateur propre / unit. |
| MariaDB 11 (`driver: mysql`)                      | le même contrat, migration concurrente, connexion tuée, `migrate-data`                          | Vrai service              |
| Export Kafka                                      | Apache Kafka 3.9 (relecture par un consommateur, redémarrage du broker, TLS + SASL PLAIN/SCRAM) | Vrai service              |
| SQL Server, Oracle, plugiciels propres aux nuages | –                                                                                               | **Pas construit**         |

## Identité et sécurité

| Partie                                   | Testé contre                                                  | Niveau            |
| ---------------------------------------- | ------------------------------------------------------------- | ----------------- |
| Comptes locaux, rôles, audit             | chaque rôle contre chaque point d'accès; Chromium             | Simulé / unitaire |
| LDAP / LDAPS / StartTLS                  | OpenLDAP (osixia 1.5.0)                                       | Vrai service      |
| OpenID Connect                           | Keycloak 26, plus un faux fournisseur pour les falsifications | Vrai service      |
| Active Directory, Entra ID, Okta, Google | –                                                             | **Pas testé**     |
| RADIUS (PAP)                             | FreeRADIUS 3.2 (+ falsifications scénarisées)                 | Vrai service      |
| SAML, authentification à deux facteurs   | –                                                             | **Pas construit** |
| Test d'intrusion                         | –                                                             | **Pas fait**      |

## Paquets et WebUI

| Partie                                | Testé                                                                         |
| ------------------------------------- | ----------------------------------------------------------------------------- |
| Image de conteneur, linux/amd64       | construite, démarrée, vérification de santé, test de fumée en CI              |
| Image de conteneur, linux/arm64       | **construite sous QEMU seulement**, jamais exécutée                           |
| Service serveur Windows, station      | installés, démarrés et retirés en CI (windows-latest)                         |
| Client Windows (Tauri 2)              | installé, démarré et retiré en CI; le contenu de la fenêtre n'est pas vérifié |
| Signature de code                     | **jamais exécutée** (aucun certificat); les versions ne sont pas signées      |
| WebUI                                 | Chromium (bout en bout); pas les autres navigateurs, pas les écrans tactiles  |
| Publication sur GHCR / GitHub Release | ne s'exécute que sur une étiquette de version; **pas encore exercée**         |
| Page de diagnostics dans la WebUI     | test de bout en bout dans Chromium (ligne de connexion, retour à l'écran)     |

## Jamais testé nulle part

De vrais automates et appareils de terrain; les liaisons série (temporisation RS-485, ports `COM` Windows); des milliers de tags ou de forts débits d'alarmes; de très grosses bases; de longues durées (des jours); les déploiements en grappe ou redondants; Windows 10 et Windows ARM64; Podman, Kubernetes, Traefik; les certificats d'une vraie autorité de certification.

## Quoi faire avant de s'y fier

1. Fais tes propres essais de réception contre tes appareils, procédé en état sûr.
2. Garde chaque fonction de sécurité en matériel ou dans un automate de sécurité certifié.
3. Signale ce que tu trouves : un driver validé sur du vrai matériel est la contribution la plus utile (voir [CONTRIBUTING](../../CONTRIBUTING.md)).
