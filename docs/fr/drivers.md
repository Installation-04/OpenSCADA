# Drivers : Modbus et OPC UA

Les deux drivers tournent **dans leur propre worker thread** par défaut (`isolation: worker`) : un plantage ou un driver bloqué ne peut pas faire tomber le serveur. Un modèle de projet commenté est dans [`examples/field-devices`](../../examples/field-devices). Les options sont validées au démarrage (`openscada validate`), avec le fichier, la ligne et l'option en cause.

## Modbus TCP (`driver: modbus-tcp`)

```yaml
schema: openscada/connection/v1
name: compteur
driver: modbus-tcp
options: { host: 192.168.1.50, port: 502, unitId: 1, byteOrder: ABCD, timeoutMs: 1000 }
```

| Option                 | Défaut              | Rôle                                                                                        |
| ---------------------- | ------------------- | ------------------------------------------------------------------------------------------- |
| `host`, `port`         | – / 502             | Appareil ou passerelle                                                                      |
| `unitId`               | 1                   | Identifiant d'unité (esclave)                                                               |
| `byteOrder`            | `ABCD`              | Ordre des mots/octets des valeurs multi-registres : `ABCD`, `CDAB`, `BADC`, `DCBA`          |
| `timeoutMs`, `retries` | 2000 / 0            | Délai par requête; tentatives supplémentaires après un délai dépassé ou une erreur CRC      |
| `maxRegistersPerRead`  | 100                 | Plus gros bloc de lecture (le protocole permet 125; plusieurs appareils en acceptent moins) |
| `maxGap`               | 4                   | Registres inutilisés tolérés entre deux items fusionnés en une lecture                      |
| `bitWrite`             | `read-modify-write` | Écriture des tags booléens sur un bit de registre; `mask` utilise FC 0x16 (atomique)        |
| `writeMultiple`        | `auto`              | `always` utilise FC 0x10 même pour un registre (appareils sans FC 0x06)                     |

**Adresses de tags** : `holding:100` (base 0), `input:7`, `coil:5`, `discrete:5`; un bit de registre : `holding:100.3` (tag booléen); un ordre d'octets par tag : `holding:100:CDAB`; ou la notation classique base 1 `40001` / `400001` (0xxxx bobines, 1xxxx entrées discrètes, 3xxxx registres d'entrée, 4xxxx registres de maintien).

**Types** : `bool`, `int16`, `uint16`, `int32`, `uint32`, `float32` (2 registres), `int64`, `float64` (4 registres); pas de chaînes. Un `int64` au-delà de ±2^53 est marqué `uncertain`. Utiliser le `scaling` du tag pour les unités. Ne pas donner à deux tags la même adresse avec des types différents.

**Comportement** : les items voisins sont fusionnés en une requête; une exception Modbus (adresse illégale, par exemple) ne rend `bad` que ce bloc (`config_error` pour les codes 1 à 3); un délai dépassé ou une erreur de lien est un échec de connexion (les tags passent `bad`, le cœur se reconnecte avec attente progressive).

## Modbus RTU (`driver: modbus-rtu`)

```yaml
driver: modbus-rtu
options:
  transport: { type: serial, path: /dev/ttyUSB0, baudRate: 19200, parity: even }
  # ou le format RTU via une passerelle série :  transport: { type: tcp, host: 192.168.1.60, port: 4001 }
  unitId: 3
```

Mêmes adresses, types et options que TCP, avec trame CRC-16, silence de 3,5 caractères et une reprise par défaut. **Les ports série demandent le paquet optionnel `serialport`** (dépendance optionnelle; son binaire natif peut manquer sur certaines plateformes — le driver le dit). Un seul maître par bus : une connexion par ligne physique.

## OPC UA (`driver: opcua`)

```yaml
schema: openscada/connection/v1
name: plc
driver: opcua
options:
  endpoint: opc.tcp://192.168.1.10:4840
  securityMode: SignAndEncrypt # None | Sign | SignAndEncrypt
  securityPolicy: Basic256Sha256
  auth: { type: username, username: scada, passwordEnv: OPCUA_PLC_PASSWORD }
```

- **Adresses** : des NodeId (`ns=2;s=Tank.Level`, `ns=3;i=1042`). Les découvrir avec `openscada browse <projet> <connexion> [<nodeId>]`.
- **Données** : le driver **s'abonne** (éléments surveillés, intervalle de publication = le `scan` le plus rapide de la connexion); le serveur n'envoie que les changements, et les valeurs inchangées restent `good` tant que la session est saine. Codes d'état → qualité : Good → `good`, Uncertain → `uncertain`, Bad → `bad` avec sous-qualité (`config_error`, `comm_failure`, `sensor_fail`, `no_data`…). L'horodatage source est utilisé quand le serveur le fournit.
- **Écritures** : selon le type de donnée du nœud (lu une fois, mis en cache); entiers 64 bits limités aux entiers sûrs.
- **Sécurité** : un nom d'utilisateur et un mot de passe ne sont **offerts que sur un canal sécurisé** (utiliser `SignAndEncrypt`). Le mot de passe est lu dans la variable d'environnement nommée par `passwordEnv` — jamais dans un fichier ni dans le dépôt. Le certificat client est dans `pkiDir` (par défaut : le dossier par utilisateur de node-opcua). Par défaut, le **certificat du serveur doit être approuvé à la main** (le copier dans le dossier `trusted` de la PKI); `trustServerCertificate: true` l'accepte automatiquement au premier contact — pratique sur un réseau fermé, mais cela retire la protection contre l'interception.
- **Non pris en charge** : valeurs tableaux et structures, événements/alarmes & conditions, lecture d'historique, méthodes, redondance.

## Isolation

`isolation: worker` (défaut) / `inline` se règle par connexion. Un worker est créé à la connexion et détruit à la déconnexion ou à l'échec; si un driver se bloque, le cœur abandonne l'opération après son délai (10 s par défaut), puis tue le worker (2 s de grâce). Les diagnostics (requêtes, délais, erreurs CRC, exceptions, état de session…) sont dans `/api/v1/connections`, sous `details`.

## Ce qui a été testé — et ce qui ne l'a pas été

Testé automatiquement : le codec Modbus contre des exemples CRC publiés; le driver Modbus TCP contre une implémentation de serveur **indépendante** (`modbus-serial`); la trame RTU sur TCP contre une passerelle scriptée; le driver OPC UA contre un vrai **serveur node-opcua** (lectures, codes d'état, abonnements, écritures, navigation, perte et reprise, `SignAndEncrypt`/`Basic256Sha256`, connexion par utilisateur); les deux drivers à travers le serveur complet, y compris un appareil qui disparaît puis revient; plantage et blocage de worker.

**Non testé** : tout automate, compteur, variateur ou adaptateur série réel; le timing RS-485 réel; d'autres serveurs OPC UA (Siemens, Beckhoff, Kepware, Ignition…) et leur gestion des certificats; de très grands espaces d'adresses OPC UA; le débit avec des milliers de tags; les ports série sous Windows. Les deux drivers restent donc **expérimentaux** tant qu'ils ne sont pas validés sur de vrais appareils.
