# Drivers : Modbus, OPC UA, Siemens S7, EtherNet/IP et IEC 104

Tous les drivers tournent **dans leur propre worker thread** par défaut (`isolation: worker`) : un plantage ou un driver bloqué ne peut pas faire tomber le serveur. Un modèle de projet commenté est dans [`examples/field-devices`](../../examples/field-devices). Les options sont validées au démarrage (`openscada validate`), avec le fichier, la ligne et l'option en cause.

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

## Siemens S7 (`driver: s7`) — expérimental

```yaml
schema: openscada/connection/v1
name: s7
driver: s7
options: { host: 192.168.0.10, rack: 0, slot: 1 }
```

| Option           | Défaut  | Sens                                                                           |
| ---------------- | ------- | ------------------------------------------------------------------------------ |
| `host`, `port`   | – / 102 | Automate (ISO-on-TCP)                                                          |
| `rack`, `slot`   | 0 / 1   | Position de la CPU (S7-300 : slot 2; S7-1200/1500 : rack 0, slot 1)            |
| `connectionType` | `PG`    | `PG`, `OP` ou `basic`                                                          |
| `timeoutMs`      | 2000    | Délai par requête (le socket est coupé en cas de délai)                        |
| `pduSize`        | 480     | Taille de PDU demandée (240–960); l'automate peut négocier moins               |
| `maxGap`         | 8       | Octets inutilisés tolérés entre deux items d'une zone fusionnés en une lecture |

**Adresses** : `DB1.DBX0.3` (bit), `DB1.DBB4`, `DB1.DBW6`, `DB1.DBD8`; mémentos `M0.0`, `MB1`, `MW2`, `MD4`; entrées `I…` et sorties `Q…` de la même façon; chaîne : `DB1.DBB10:string[20]` (STRING S7, Latin-1). **Types** : `bool`, `int16`/`uint16`, `int32`/`uint32`, `float32`, `int64`/`float64` (8 octets), `string`; gros-boutiste. Un `int64` au-delà de ±2^53 est `uncertain`.

**Exigences côté automate** : S7-1200/1500 → _communication PUT/GET autorisée_ et bloc de données en accès **non optimisé** (standard). Le driver parle le S7comm classique (interface « PUT/GET »); **S7CommPlus et les connexions S7 sécurisées par TLS ne sont pas supportés**. Les items voisins sont fusionnés en blocs et empaquetés dans la PDU négociée; un bloc refusé est relu item par item, donc une mauvaise adresse ne marque que son tag `config_error`.

## Rockwell / Allen-Bradley Logix (`driver: ethernet-ip`) — expérimental

```yaml
schema: openscada/connection/v1
name: logix
driver: ethernet-ip
options: { host: 192.168.0.20, slot: 0 } # route: false pour un Micro800
```

| Option         | Défaut    | Sens                                                                     |
| -------------- | --------- | ------------------------------------------------------------------------ |
| `host`, `port` | – / 44818 | Contrôleur ou module Ethernet                                            |
| `slot`         | 0         | Slot de la CPU dans le châssis (routage par Unconnected Send)            |
| `route`        | `true`    | `false` parle directement à l'appareil (Micro800, certains CompactLogix) |
| `timeoutMs`    | 2000      | Délai par requête                                                        |
| `maxBatch`     | 10        | Nombre maximal de tags dans un Multiple Service Packet                   |

**Adresses** : noms symboliques comme dans l'automate : `Line_Speed`, `Counts[3]`, `Prog:Main.Pump.Run`, `Recipe.Steps[2].Time`; un bit d'un tag entier : `Status.5` (**lecture seule**). **Types** : `bool`, `int16`/`uint16`, `int32`/`uint32`, `float32`, `int64`/`float64` (LINT/LREAL), `string` (STRING Logix). Le type réel de l'automate est utilisé et appris au premier accès; une valeur qui ne tient pas dans ce type est refusée avant l'envoi. Lecture/écriture par messagerie explicite non connectée (ReadTag/WriteTag), groupées en Multiple Service Packets.

**Non supporté** : messagerie connectée / Forward Open, E/S implicites, structures et UDT (sauf STRING), navigation des tags, MicroLogix/SLC/PLC-5 (PCCC).

**Testé** uniquement contre des serveurs logiciels — python-snap7 (S7) et cpppo (EtherNet/IP) — et par comparaison octet par octet des trames avec le constructeur de requêtes de python-snap7; **aucun vrai matériel Siemens ou Rockwell**. Voir le [jalon 11](../milestones/11-industrial.md).

## IEC 60870-5-104 (`driver: iec104`) — expérimental

```yaml
schema: openscada/connection/v1
name: rtu
driver: iec104
options: { host: 192.168.0.30, commonAddresses: [1] }
```

| Option                                  | Défaut                  | Rôle                                                      |
| --------------------------------------- | ----------------------- | --------------------------------------------------------- |
| `host`, `port`                          | – / 2404                | Poste distant                                             |
| `commonAddresses`                       | `[1]`                   | Adresses communes (CA) interrogées                        |
| `originator`                            | 0                       | Adresse de l'initiateur                                   |
| `t0Ms`/`t1Ms`/`t2Ms`/`t3Ms`             | 30000/15000/10000/20000 | Temporisations standard IEC 104                           |
| `k`, `w`                                | 12 / 8                  | Fenêtre de trames I non acquittées / seuil d'acquittement |
| `interrogation`, `interrogationPeriodS` | true / 600              | Interrogation générale à la connexion, puis périodique    |
| `selectBeforeOperate`                   | false                   | Sélection puis exécution pour les commandes               |
| `timeTags`                              | `utc`                   | Interpréter CP56Time2a en `utc` ou `local`                |

**Adresses** : `IOA[@CA][>IOA_COMMANDE][:sc|dc|na|nb|nc]`, p. ex. `100`, `200@2`, `100>400:sc`. Les lectures viennent d'un cache alimenté par l'interrogation et les données spontanées/cycliques (push, via `subscribe`). **Types de supervision** : M_SP, M_DP, M_ST, M_BO, M_ME_NA/NB/NC, M_IT, avec ou sans étiquette de temps CP24/CP56. **Commandes** : C_SC, C_DC, C_SE_NA/NB/NC (activation puis confirmation; sélection avant opération optionnelle). **Qualité** : invalide → `bad/sensor_fail`, non actuel → `stale`, débordement → `uncertain/out_of_range`, substitué/bloqué → `uncertain`.

**Non supporté** : transfert de fichiers, commandes de paramètres, synchronisation d'horloge, groupes redondants, TLS (IEC 62351).

**Testé** contre la bibliothèque indépendante **lib60870-C** (via les liaisons Python `c104`) : interrogation, données spontanées, étiquettes de temps, commandes (succès, refus, sélection-exécution), perte et reprise de lien, plus des tests unitaires de trames. Les compteurs (M_IT) ne sont couverts que par tests unitaires. **Aucune RTU ou passerelle réelle.**

## Ce qui a été testé — et ce qui ne l'a pas été

Testé automatiquement : le codec Modbus contre des exemples CRC publiés; le driver Modbus TCP contre une implémentation de serveur **indépendante** (`modbus-serial`); la trame RTU sur TCP contre une passerelle scriptée; le driver OPC UA contre un vrai **serveur node-opcua** (lectures, codes d'état, abonnements, écritures, navigation, perte et reprise, `SignAndEncrypt`/`Basic256Sha256`, connexion par utilisateur); les deux drivers à travers le serveur complet, y compris un appareil qui disparaît puis revient; plantage et blocage de worker.

**Non testé** : tout automate, compteur, variateur ou adaptateur série réel; le timing RS-485 réel; d'autres serveurs OPC UA (Siemens, Beckhoff, Kepware, Ignition…) et leur gestion des certificats; de très grands espaces d'adresses OPC UA; le débit avec des milliers de tags; les ports série sous Windows. Les deux drivers restent donc **expérimentaux** tant qu'ils ne sont pas validés sur de vrais appareils.
