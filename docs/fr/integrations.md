# Node-RED, webhooks, Grafana et nuages

> **Ce n'est pas un système de sécurité.** Les exports sont au mieux et en différé : un réseau, un broker ou un service infonuagique peut être en panne. Ne vous y fiez jamais pour protéger des personnes ou des équipements.

Deux projets d'exemple à adapter : [`examples/nodered`](../../examples/nodered) (webhook vers Node-RED) et [`examples/grafana`](../../examples/grafana) (Prometheus + Grafana). Kafka et les services IoT infonuagiques sont traités à la fin ([`examples/kafka`](../../examples/kafka) pour Kafka).

## Export webhook HTTP (`type: webhook`) — expérimental

Une **intégration** qui envoie en POST des lots de changements de tags et/ou d'événements d'alarme, en JSON, vers n'importe quel point HTTP(S) : un nœud `http in` de Node-RED, une URL de fonction AWS Lambda ou API Gateway, une Azure Function, une Google Cloud Function, votre propre service.

```yaml
# integrations/nodered.yaml
schema: openscada/integration/v1
name: nodered
type: webhook
options:
  url: http://127.0.0.1:1880/openscada
  alarms: true
  include: ['Tank1/*', 'group:Pumps']
  tokenEnv: NODERED_TOKEN # Authorization: Bearer <jeton>
  hmacEnv: NODERED_HMAC_KEY # X-OpenSCADA-Signature: sha256=<hmac du corps>
```

| Option                             | Défaut                | Signification                                                                                                                  |
| ---------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `url`                              | –                     | Point d'accès (`http://` ou `https://`)                                                                                        |
| `tags`, `alarms`                   | true / false          | Ce qu'on envoie                                                                                                                |
| `include`, `exclude`               | tous les tags         | Noms de tags avec `*`/`?`, ou `group:<nom>`                                                                                    |
| `tokenEnv`, `tokenHeader`          | – / Authorization     | Variable d'environnement contenant un jeton; envoyé en `Bearer <jeton>` dans `Authorization`, tel quel dans tout autre en-tête |
| `hmacEnv`                          | –                     | Variable d'environnement contenant une clé HMAC-SHA256; la signature du corps est envoyée                                      |
| `flushIntervalMs`, `batchSize`     | 1000 / 500            | Mise en lots                                                                                                                   |
| `maxQueue`, `timeoutMs`, `retryMs` | 100000 / 10000 / 5000 | Borne de la file (les plus anciens sont perdus), délai de la requête, délai avant reprise                                      |

Corps : `{ "source": "<nom de l'intégration>", "sent": <ms>, "items": [ … ] }`, avec des éléments de tag `{ "type": "tag", "name", "value", "quality", "timestamp", "unit"? }` et d'alarme `{ "type": "alarm", "alarm", "event", "priority", "time", … }`. La livraison est **ordonnée, au moins une fois** : un 5xx, 408, 429 ou une erreur réseau garde le lot et réessaie; un autre 4xx le jette (réessayer n'aiderait pas) et l'erreur apparaît dans Diagnostics. La file est en mémoire (perdue au redémarrage). Les secrets viennent de variables d'environnement, jamais de fichiers, et n'apparaissent jamais dans les erreurs. Pour de simples notifications d'alarme aux formes Slack/Teams, utilisez `notify-webhook` ([notifications](notifications.md)).

**Node-RED** : importez [`examples/nodered/nodered/flow.json`](../../examples/nodered/nodered/flow.json) (un `http in` sur `/openscada`, un nœud debug et une réponse 200) et prolongez-le. Le nœud `http in` de Node-RED lit le corps JSON dans `msg.payload`.

## Grafana et Prometheus

Activez `server.metrics` ([notifications](notifications.md)); [`examples/grafana`](../../examples/grafana) contient une configuration de scrutation Prometheus (jeton dans un fichier), des règles d'alerte (connexion tombée, alarme critique non acquittée, intégration tombée), une source de données Grafana provisionnée et un tableau de bord (connexions, latence, erreurs, qualité des tags, alarmes, écritures, intégrations, disponibilité, mémoire). Pour les **données de procédé** (valeurs de tags dans le temps), utilisez l'export InfluxDB ou le stockage PostgreSQL/TimescaleDB comme sources Grafana ([stockage](stockage.md)).

## Kafka (`type: kafka`) — expérimental

Une **intégration** qui publie les changements de tags (et, au choix, les événements d'alarme) vers Apache Kafka, en messages JSON. La **clé** du message est le nom du tag (ou de l'alarme) : tous les changements d'un même tag restent **dans l'ordre** au sein d'une partition.

```yaml
# integrations/kafka.yaml
schema: openscada/integration/v1
name: kafka
type: kafka
options:
  brokers: ['broker1:9092', 'broker2:9092']
  topic: openscada.tags # changements de tags
  alarmTopic: openscada.alarms # à omettre pour ne pas envoyer les alarmes
  include: ['Tank1/*', 'group:Pumps']
  ssl: true
  sasl: { mechanism: scram-sha-512, username: openscada, passwordEnv: KAFKA_PASSWORD }
```

Message de tag : `{ "name", "value", "quality", "timestamp", "unit"? }`; message d'alarme : l'événement du journal d'alarmes (`alarm`, `event`, `priority`, `time`, …). Autres options : `clientId`, `tags: false` (alarmes seulement), `caFile`/`rejectUnauthorized` (TLS), `acks` (`-1` : tous les réplicas synchronisés, par défaut), `flushIntervalMs`, `batchSize`, `maxQueue` (les plus anciens sont perdus au-delà), `timeoutMs`, `retryMs`. La livraison est **au moins une fois** : un lot en échec reste en file, le producteur se reconnecte à l'essai suivant, et des doublons sont possibles après une panne. La file est en mémoire (perdue au redémarrage). Le broker peut être arrêté au démarrage : l'intégration démarre et affiche `error` dans Diagnostics jusqu'à pouvoir envoyer. Les sujets sont créés par la création automatique du broker si elle est activée; créez-les vous-même (partitions, rétention) en production. Le mot de passe vient uniquement d'une variable d'environnement. La bibliothèque cliente est **kafkajs** (JavaScript pur, stable mais peu maintenue).

**Testé** contre un vrai **Apache Kafka 3.9** (KRaft, Docker) : clés et valeurs JSON relues par un vrai consommateur, sujet d'alarmes, 50 changements d'un tag dans l'ordre avec de petits lots, **un arrêt et redémarrage du broker** avec livraison de ce qui s'est accumulé entre-temps, un broker injoignable (démarre, signale l'erreur, file bornée), une variable de mot de passe SASL manquante. **TLS et SASL** sont testés contre un second vrai Kafka 3.9 avec un listener TLS + SASL (autorité de test privée) : livraison avec `plain`, `scram-sha-256` et `scram-sha-512`, relue avec le consommateur de console de Kafka lui-même; un mauvais mot de passe et un certificat non reconnu sont refusés (erreur signalée, file conservée, mot de passe jamais affiché); `rejectUnauthorized: false` fonctionne mais n'est pas sûr; le texte clair vers le port TLS échoue. **Pas testé** : TLS mutuel (certificats clients; non pris en charge par les options), SASL Kerberos/OAuth, plusieurs brokers/partitions/réplication, Confluent Cloud, Amazon MSK, Redpanda, Azure Event Hubs, registres de schémas et Avro/Protobuf, sémantique exactement-une-fois, débits élevés.

## Services IoT infonuagiques

Il n'y a pas de plugiciel propre à un nuage. Deux voies génériques : le **publieur MQTT** avec TLS (`caFile`, `certFile`, `keyFile`) vers AWS IoT Core, Azure IoT Hub ou HiveMQ Cloud, et le **webhook** vers des fonctions HTTP. Les deux sont génériques et non vérifiés contre un vrai compte infonuagique.

## Testé, et pas testé

Testé automatiquement : Kafka (ci-dessus) et le webhook contre un serveur HTTP local (lots, sélection, jeton et en-tête personnalisé, signature HMAC, alarmes, reprise dans l'ordre, refus définitif, file bornée, secrets manquants, aucun secret dans les diagnostics) et **contre un vrai Node-RED** (HTTP in → lecture JSON → fichier, et le flux d'exemple qui se charge et répond 200; la CI installe `node-red` avec npm); le tableau de bord Grafana et les règles d'alerte n'interrogent que des séries réellement exposées par `/metrics`, et `promtool check rules` accepte les règles.

**Pas testé** : un vrai Grafana qui charge le tableau de bord et le provisionnement (le JSON et le YAML suivent les schémas documentés mais n'ont pas été ouverts dans Grafana), un Prometheus qui scrute la configuration d'exemple, de vrais points d'accès infonuagiques et leur authentification, les garanties de livraison à travers un redémarrage du serveur, TLS vers un point avec une AC privée, les débits élevés.
