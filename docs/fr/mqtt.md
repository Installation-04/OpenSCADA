# MQTT, Sparkplug B et Home Assistant

Quatre éléments partagent la même couche MQTT (`mqtt.js`), tous **expérimentaux** :

| Élément                 | Type        | Identifiant (`driver:` / `type:`) | Usage                                                         |
| ----------------------- | ----------- | --------------------------------- | ------------------------------------------------------------- |
| Driver MQTT             | driver      | `mqtt`                            | lire des topics comme tags, publier à l'écriture              |
| Driver hôte Sparkplug B | driver      | `sparkplug-b`                     | lire/écrire les métriques de nœuds et d'appareils Sparkplug B |
| Publieur MQTT           | intégration | `mqtt-publish`                    | publier les tags d'OpenSCADA vers un broker                   |
| Pont Home Assistant     | intégration | `homeassistant`                   | annoncer les tags à Home Assistant (MQTT Discovery)           |

Un projet d'exemple complet est dans [`examples/mqtt`](../../examples/mqtt) (`docker compose up` dans ce dossier démarre un Mosquitto jetable).

> **Ce n'est pas un système de sécurité.** OpenSCADA n'est pas un système de sécurité fonctionnelle et ne remplace jamais un arrêt d'urgence. Les commandes reçues par MQTT sont aussi dangereuses que le broker est ouvert : lisez [Sécurité](#sécurité) avant d'activer `commands`.

## Intégrations (nouveau dans l'API de plugins v1)

Un driver parle à un appareil de terrain ; une **intégration** parle des tags au monde extérieur. Les fichiers sont dans `integrations/*.yaml` :

```yaml
schema: openscada/integration/v1
name: plant # unique
type: mqtt-publish # enregistré par un plugin
enabled: true # facultatif
options: { url: mqtt://broker:1883 } # validé par le JSON Schema de l'intégration
```

Une intégration ne voit les tags qu'à travers une API étroite (liste, état, événements de changement, `write`). Une écriture d'intégration passe par le **même pipeline serveur** que toute autre écriture, et est en plus refusée si le tag est en lecture seule, exige une confirmation (`confirm: true`) ou un rôle supérieur à `operator` ; chaque tentative est inscrite au journal d'audit sous `integration:<nom>`. Une intégration qui échoue au démarrage est journalisée et visible dans `GET /api/v1/integrations` ; elle n'arrête jamais le serveur. Un broker hors ligne est retenté toutes les `reconnectPeriodMs`.

## Driver MQTT (`driver: mqtt`)

```yaml
schema: openscada/connection/v1
name: broker
driver: mqtt
options: { url: 'mqtt://broker:1883', username: scada, passwordEnv: MQTT_PASSWORD }
```

| Option                                                | Défaut        | Signification                                                                |
| ----------------------------------------------------- | ------------- | ---------------------------------------------------------------------------- |
| `url`                                                 | –             | `mqtt://`, `mqtts://`, `ws://` ou `wss://`                                   |
| `username`, `passwordEnv`                             | –             | `passwordEnv` nomme une **variable d'environnement**, jamais un mot de passe |
| `protocolVersion`                                     | 4             | 4 (MQTT 3.1.1) ou 5                                                          |
| `qos`                                                 | 1             | QoS des abonnements                                                          |
| `keepaliveS`, `connectTimeoutMs`                      | 30 / 5000     |                                                                              |
| `rejectUnauthorized`, `caFile`, `certFile`, `keyFile` | true          | TLS                                                                          |
| `writeRetain`, `writeFormat`                          | false / `raw` | publication des écritures (texte `raw` ou `json`)                            |

**Adresse d'un tag** : `topic` ou `topic#chemin.json` — p. ex. `sensors/outdoor#temperature`, `plant/data#values[2]`. Les jokers sont refusés (un tag = un topic). Charges utiles : nombre, booléen ou texte nu, ou JSON. Les messages retenus arrivent à l'abonnement. Une charge qui ne se décode pas pour le type du tag le met en `bad` (`config_error`). **Une écriture publie** la valeur sur le topic du tag (aucun accusé du destinataire : une publication n'est pas un acquittement).

Un topic qui ne publie jamais laisse le tag en `bad` (`no_data`) : MQTT n'a pas de « lire maintenant ».

## Sparkplug B (`driver: sparkplug-b`)

OpenSCADA agit comme **application hôte** (Eclipse Sparkplug 3.0) : il suit les nœuds d'**un groupe**.

```yaml
driver: sparkplug-b
options: { url: 'mqtt://broker:1883', groupId: Plant1, hostId: OpenSCADA }
```

`hostId` (défaut `openscada`) nomme l'hôte ; avec `primaryHost: true` (défaut) le driver publie le JSON retenu `spBv1.0/STATE/<hostId>` `{"online":true,"timestamp":…}` avec un testament `online:false`, pour que les nœuds sachent que l'hôte est vivant. `primaryHost: false` donne un consommateur passif.

**Adresse d'un tag** : `edge::metric` pour une métrique de nœud, `edge/device::metric` pour une métrique d'appareil (p. ex. `Line1/Mixer::Motor/Speed`).

Comportement : `NBIRTH`/`DBIRTH` donnent noms, alias et types ; `NDATA`/`DDATA` mettent les valeurs à jour (alias résolus) ; `NDEATH` (avec contrôle de `bdSeq` : un décès périmé est ignoré) et `DDEATH` mettent les tags en `bad` ; **un trou de séquence ou un alias inconnu déclenche une demande de renaissance** (NCMD `Node Control/Rebirth`, au plus une par 5 s et par nœud) ; les métriques historiques (`is_historical`) n'alimentent pas la valeur temps réel. Les **écritures** partent en `NCMD`/`DCMD` avec le type du certificat de naissance ; la nouvelle valeur n'apparaît que lorsque le nœud la rapporte. `openscada browse <projet> <connexion>` liste les métriques vues. Le codec protobuf est écrit à la main (pas de génération de code) et testé dans les deux sens contre `protobufjs` avec le `sparkplug_b.proto` d'Eclipse Tahu non modifié.

## Publieur MQTT (`type: mqtt-publish`)

```yaml
schema: openscada/integration/v1
name: plant
type: mqtt-publish
options:
  url: mqtt://broker:1883
  baseTopic: site1/plant # défaut : openscada/<nom>
  include: ['group:Tank1', 'Pump*'] # motifs de tags (* ?) ou group:<nom> ; défaut : tous
  exclude: ['Pump9/*']
  format: json # json {"v","q","t","u"} ou value (brut)
  retain: true
  qos: 1
  minIntervalMs: 0 # limite par tag (la dernière valeur est toujours envoyée)
  commands: false # accepter <baseTopic>/<tag>/set
```

Topics : `<baseTopic>/<tag>` (état), `<baseTopic>/status` (`online`/`offline`, retenu, avec testament), `<baseTopic>/<tag>/set` (commandes, seulement si `commands: true` et seulement pour les tags modifiables). À chaque (re)connexion, la valeur courante de chaque tag retenu est republiée. Charges de commande : nombres, `true/false/on/off/1/0`, texte pour les tags chaîne ; le reste est refusé.

## Home Assistant (`type: homeassistant`)

```yaml
type: homeassistant
options: { url: 'mqtt://broker:1883', include: ['group:Tank1'], deviceName: Tank 1 }
```

Utilise la [découverte MQTT](https://www.home-assistant.io/integrations/mqtt/#mqtt-discovery) : message de configuration retenu sur `<discoveryPrefix>/<composant>/<nodeId>/<objectId>/config` (préfixe `homeassistant`, `nodeId` = nom de l'intégration) et état sur `openscada/<nodeId>/<objectId>/state`.

| Tag                                                                   | Entité (`commands: false`, défaut) | Avec `commands: true`                         |
| --------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------- |
| booléen                                                               | `binary_sensor` (`ON`/`OFF`)       | `switch` si modifiable                        |
| numérique (unité → `unit_of_measurement`, `state_class: measurement`) | `sensor`                           | `number` (`min`, `max`, `step`) si modifiable |
| chaîne                                                                | `sensor`                           | `text` si modifiable                          |

Chaque entité a un `unique_id`, un bloc `device` commun (fabricant `OpenSCADA`) et deux topics de disponibilité (`availability_mode: all`) : l'état du pont et le sien — une entité devient **indisponible** quand la qualité du tag n'est pas `good`. Quand Home Assistant publie `homeassistant/status = online` (redémarrage), tout est réannoncé. Les identifiants d'objet gardent `[A-Za-z0-9_-]` ; deux tags qui se réduisent au même identifiant reçoivent un suffixe numérique. **Les entités d'un tag retiré ne sont pas supprimées de Home Assistant** (publier une configuration retenue vide sur le même topic, ou supprimer l'appareil côté Home Assistant).

## Sécurité

- Utilisez `mqtts://` avec `caFile` hors d'un réseau de confiance ; gardez `rejectUnauthorized: true`.
- Les mots de passe viennent de variables d'environnement (`passwordEnv`) ; aucun n'est écrit dans un fichier de projet ni en ligne de commande.
- `commands` est **désactivé par défaut**. Activé, quiconque peut publier `…/set` sur votre broker peut écrire ces tags : limitez la publication par des ACL du broker (un utilisateur pour OpenSCADA, un pour Home Assistant). Les tags `confirm: true`, `writeRole` au-dessus de `operator` ou `access: read` ne sont jamais modifiables par une intégration.
- Un broker est un bus partagé : ne publiez pas les tags qui ne doivent pas quitter le site (`include`/`exclude`).

## Ce qui a été testé — et ce qui ne l'a pas été

**Testé** (automatisé) : driver MQTT, publieur et pont Home Assistant contre un broker en processus (`aedes`) : valeurs retenues et en direct, chemins JSON, conversion de types, reconnexion après coupure par le broker, authentification, testament/disponibilité, limitation de débit, politique de commandes ; Sparkplug B : naissances, données par alias, entiers négatifs, données historiques, STATE/testament, `NDEATH`/`bdSeq` périmé, trous de séquence et alias inconnus (renaissance), écritures NCMD/DCMD, isolation de groupe, charges invalides, avec un nœud simulé construit sur `protobufjs` ; le chargeur (type inconnu, validation des options, doublons) et la politique d'écriture avec audit au niveau du runtime. Un **vrai Mosquitto 2** (Docker) sert à `plugins/integration-mqtt/test/real-broker.test.ts` (aller-retour publieur ↔ driver avec valeurs retenues et une commande, découverte Home Assistant retenue, une naissance Sparkplug) — exécuté en CI et une fois en local ; le projet d'exemple a aussi été démarré contre lui.

**Non testé** : tout appareil ou passerelle Sparkplug réels, autres brokers (EMQX, HiveMQ, brokers infonuagiques), TLS et certificats client vers un broker, transport WebSocket, particularités MQTT 5 (propriétés inutilisées), un vrai Home Assistant (noms de champs vérifiés dans sa documentation seulement), débit et grands nombres de tags, modèles/jeux de données/propriétés Sparkplug (ignorés), plusieurs hôtes primaires et leur relève.
