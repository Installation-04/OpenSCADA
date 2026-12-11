# Validation : testé ou non

Version **1.0.0-rc.1**. Aucun driver n'a été validé sur du vrai matériel : ils sont tous `experimental`.

| Partie                                                      | Testé contre                                               |
| ----------------------------------------------------------- | ---------------------------------------------------------- |
| Modbus TCP, OPC UA, S7, EtherNet/IP                         | des serveurs logiciels indépendants                        |
| Modbus RTU                                                  | une passerelle série scriptée                              |
| MQTT, Sparkplug B                                           | un courtier en processus et un vrai Mosquitto              |
| SQLite, PostgreSQL, TimescaleDB, InfluxDB 2, `migrate-data` | de vrais serveurs                                          |
| LDAP, OpenID Connect                                        | un vrai OpenLDAP et un vrai Keycloak                       |
| Courriel, `/metrics`                                        | un serveur SMTP indépendant, `promtool`                    |
| Image Docker, installateurs Windows                         | construits et démarrés en CI (arm64 : construit seulement) |
| Signature de code, publication GHCR et GitHub Release       | **jamais exécutées**                                       |

**Pas construit** : drivers MC/SLMP, FINS, BACnet/IP, DNP3, IEC-104; Node-RED, Kafka, nuages, Grafana; MySQL/MariaDB, SQL Server, Oracle; SAML, RADIUS; page de diagnostics dans la WebUI; mises à jour automatiques.

Détail complet, tableau par tableau : [`docs/fr/validation.md`](../docs/fr/validation.md).
