# Drivers : Modbus, OPC UA, Siemens S7, EtherNet/IP, IEC 104, BACnet/IP, Mitsubishi MC et Omron FINS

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

## Maître DNP3 (`driver: dnp3`) — expérimental

```yaml
schema: openscada/connection/v1
name: rtu
driver: dnp3
options: { host: 192.168.1.50, masterAddress: 1, outstationAddress: 10 }
```

| Option                | Défaut    | Signification                                                                                                                              |
| --------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `host`, `port`        | – / 20000 | La station distante (outstation), en TCP                                                                                                   |
| `masterAddress`       | 1         | Notre adresse de couche liaison                                                                                                            |
| `outstationAddress`   | 10        | Adresse de couche liaison de l'appareil                                                                                                    |
| `eventPollMs`         | 1000      | Scrutation des événements (classes 1, 2, 3); 0 = off                                                                                       |
| `integrityPeriodS`    | 60        | Scrutation d'intégrité (classes 1, 2, 3, 0); 0 = à la connexion seulement                                                                  |
| `disableUnsolicited`  | true      | Arrête les rapports non sollicités à la connexion (on scrute); les réponses non sollicitées reçues sont quand même acceptées et confirmées |
| `selectBeforeOperate` | false     | Select puis operate au lieu de direct operate                                                                                              |
| `timeoutMs`           | 5000      | Délai de réponse                                                                                                                           |

**Adresses** : `BI3` (entrée binaire), `DBI2` (entrée double bit), `BO4` (état de sortie binaire), `AI5` (entrée analogique), `AO1` (état de sortie analogique), `CT0` (compteur), `FCT0` (compteur figé). **Lecture** servie depuis un cache alimenté par les scrutations d'intégrité et d'événements : lire un tag ne coûte aucun trafic et les horodatages d'événements sont conservés. **Écriture** : `BO` → CROB latch on/off; `AO` → bloc de sortie analogique (int16/uint16 → 16 bits, int32/uint32 → 32 bits, float32, float64); le statut de commande de l'appareil (non supporté, mode local, non autorisé…) est retourné comme erreur. **Qualité** tirée des drapeaux du point : _comm lost_ → `bad/comm_failure`, hors ligne → `bad/sensor_fail`, _restart_ → `stale`, valeur forcée → `uncertain`, hors plage → `uncertain/out_of_range`. Le bit IIN DEVICE_RESTART est effacé automatiquement; un débordement du tampon d'événements déclenche une scrutation d'intégrité. Les réponses multi-fragments sont réassemblées.

**Non supporté** : transports série et UDP, **authentification sécurisée (SA v5 / v6)**, TLS, transfert de fichiers, synchronisation de l'heure, commandes de gel, redémarrage à froid/à chaud, objets data-set et de configuration, rôle outstation. Un appareil qui exige SA ou TLS ne peut pas être utilisé.

**Testé** uniquement contre la station distante en mémoire du driver : CRC-16/DNP (valeur de contrôle publiée), disposition IEEE 1815 d'une trame d'intégrité recoupée avec les trames de la pile indépendante `opendnp3`, codecs liaison/transport/application, scrutations, événements, réponses non sollicitées, réponses multi-fragments, commandes direct et select-before-operate, erreurs de statut de commande, perte de lien et reprise. **Aucune station DNP3 indépendante n'a pu tourner** (le binding Python `opendnp3` se bloque sur son API de pipe dans cet environnement) et **aucun vrai appareil** : les particularités des fabricants (variations d'objets, classes d'événements, IIN) ne sont pas vérifiées. C'est la preuve la plus faible de tous les drivers.

## BACnet/IP (`driver: bacnet-ip`) — expérimental

```yaml
schema: openscada/connection/v1
name: bms
driver: bacnet-ip
options: { host: 192.168.1.50, deviceInstance: 1234 }
```

| Option                 | Défaut    | Rôle                                                                                                                  |
| ---------------------- | --------- | --------------------------------------------------------------------------------------------------------------------- |
| `host`, `port`         | – / 47808 | L'appareil (une connexion = un appareil, adressé par IP)                                                              |
| `deviceInstance`       | –         | Instance attendue de l'appareil, vérifiée à la connexion (un écart est une erreur de connexion)                       |
| `localPort`            | 0         | Port UDP local; mettre 47808 pour les appareils qui ne répondent qu'à ce port                                         |
| `timeoutMs`, `retries` | 3000 / 1  | Délai d'APDU et reprises                                                                                              |
| `maxObjects`           | 20        | Nombre maximal d'objets par requête ReadPropertyMultiple                                                              |
| `readMultiple`         | `auto`    | `auto` retombe sur ReadProperty si l'appareil rejette ReadPropertyMultiple; `never`; `always`                         |
| `writePriority`        | –         | Priorité (1–16) envoyée avec les écritures; sans elle l'appareil applique la sienne (16 pour les objets commandables) |

**Adresses** : `AV2`, `BV3`, `MSV4`, ou la forme longue `analog-input,1`; une propriété autre que `present-value` après un point (`AV2.description`, `AI1.units`, `AV2.p117` par numéro); une priorité d'écriture après `@` (`AO5@10`). **Objets** : AI, AO, AV, BI, BO, BV, MSI, MSO, MSV, accumulateur, convertisseur d'impulsions, entier, entier positif, grand analogique, chaîne de caractères, appareil. **Écritures** : AI/AO/AV/LAV → REAL (DOUBLE pour LAV), binaire → 0/1 ou booléen, multi-états/entier positif → non signé (≥ 1), entier → signé, propriétés texte → chaîne. **Qualité** : les `status-flags` de l'objet sont lus avec la valeur : _fault_ → `bad/sensor_fail`, _out of service_ ou _overridden_ → `uncertain`; un objet ou une propriété que l'appareil n'a pas → `bad/config_error`. Les objets voisins sont lus avec ReadPropertyMultiple (la requête est coupée en deux quand l'appareil abandonne pour cause de taille).

**Non supporté** : la segmentation (réponses plus grandes qu'une APDU), les **abonnements COV** (les valeurs sont interrogées), la découverte Who-Is/I-Am et le routage par des routeurs BACnet, BBMD/appareils étrangers, BACnet/SC et MS/TP, alarmes et événements (acquittement, notification d'événement), journaux de tendances, horaires, lecture du tableau de priorités et relâchement (écriture de null), valeurs construites (date-heure, tableaux) autrement qu'en repère. Un appareil hors du réseau IP local doit être joignable en unicast.

**Testé** contre **bacpypes3** (une pile BACnet indépendante) qui joue un appareil avec des objets analogiques, binaires, multi-états, entiers et texte : ReadPropertyMultiple, ReadProperty, WriteProperty, drapeaux d'état, objets et propriétés inconnus, 60 objets en quelques requêtes, perte et reprise de l'appareil — plus des tests unitaires de l'encodage (balises, requêtes et accusés) et des pairs scriptés pour abandon, rejet, datagrammes parasites et reprises. **Aucun contrôleur BACnet réel** : les particularités des fabricants (instance d'appareil joker, limites de ReadPropertyMultiple, segmentation, comportement de la priorité d'écriture) ne sont pas vérifiées.

## Omron FINS (`driver: omron-fins`) — expérimental

```yaml
schema: openscada/connection/v1
name: plc
driver: omron-fins
options: { host: 192.168.250.1, transport: udp, destNode: 1, sourceNode: 20 }
```

| Option                    | Défaut      | Rôle                                                                                                                 |
| ------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------- |
| `host`, `port`            | – / 9600    | Port Ethernet ou unité Ethernet de l'automate                                                                        |
| `transport`               | `udp`       | `udp` (FINS/UDP) ou `tcp` (FINS/TCP : l'automate attribue les numéros de nœud)                                       |
| `destNode`, `sourceNode`  | voir →      | UDP : nœud de l'automate (par défaut le dernier octet de son IP) et le nôtre (à régler sur ce que l'automate attend) |
| `destNetwork`, `destUnit` | 0 / 0       | Réseau et unité de destination                                                                                       |
| `timeoutMs`, `retries`    | 2000 / 1    | Délai par tentative; les reprises ne valent que pour UDP                                                             |
| `wordOrder`               | `low-first` | Valeurs 32/64 bits : mot de poids faible à l'adresse la plus basse (défaut Omron) ou `high-first`                    |
| `maxGap`                  | 8           | Mots laissés inutilisés entre deux tags lus quand même en une requête                                                |

**Adresses** : `D100` (DM), `CIO10`, `W5` (WR), `H1` (HR), `A100` (AR), `T3` / `C3` (valeur courante de temporisateur / compteur), `E0_100` (banque de mémoire étendue 0–F); un bit d'un mot : `CIO10.05`, `D100.3` (bits 0–15, **lecture et écriture** : la lecture prend le mot, l'écriture passe par la zone de bits); une chaîne : `D200:s20`. **Types** : `bool`, `int16`/`uint16`, `int32`/`uint32`, `float32`, `int64`/`float64`, `string`. Les tags voisins sont regroupés en une seule lecture (960 mots au plus par requête); si une lecture groupée échoue à cause d'une seule mauvaise adresse, les tags sont relus un à un et seul le fautif passe en `config_error`.

**Non supporté** : zones forcées, bits de fin de temporisateur/compteur, lecture multiple de zones, données et états du contrôleur, marche/arrêt, horloge, mémoire fichier, routage FINS à travers plusieurs réseaux au-delà des champs réseau/nœud/unité de destination. Les écritures dépendent du mode de l'automate et des zones protégées (code de fin 0x21xx).

**Testé** uniquement contre **notre propre** répondeur FINS (UDP et FINS/TCP) — il n'existe pas de serveur FINS open source indépendant — plus une **comparaison octet par octet des trames de requête avec le constructeur de trames du client Python indépendant `fins`**, et ce client qui lit et écrit par les deux transports contre notre répondeur. **Aucun automate Omron réel** : tailles de zones, adressage des compteurs, conventions de numéros de nœud et codes de fin d'un CPU/unité Ethernet donné ne sont pas vérifiés.

## Mitsubishi MELSEC — protocole MC / SLMP (`driver: mitsubishi-mc`) — expérimental

```yaml
schema: openscada/connection/v1
name: plc
driver: mitsubishi-mc
options: { host: 192.168.0.10, port: 5007, series: q }
```

| Option                      | Défaut    | Rôle                                                                              |
| --------------------------- | --------- | --------------------------------------------------------------------------------- |
| `host`, `port`              | – / 5007  | Le port est celui choisi dans les « réglages d'ouverture » Ethernet de l'automate |
| `series`                    | `q`       | `q` : style Q/L/iQ-F (numéros de 3 octets); `iqr` : iQ-R (4 octets)               |
| `networkNo`, `pcNo`         | 0 / 255   | Numéros de réseau et de PC de l'en-tête 3E (0 / 0xFF = automate local)            |
| `moduleIo`, `moduleStation` | 0x3FF / 0 | E/S et station du module destinataire                                             |
| `monitoringTimer`           | 4         | Délai côté automate, par unités de 250 ms                                         |
| `timeoutMs`                 | 2000      | Délai par requête de notre côté                                                   |
| `maxGap`                    | 8         | Mots laissés inutilisés entre deux tags lus quand même en une requête             |

**Adresses** : `D100`, `M10`, `Y0`; les dispositifs numérotés en hexadécimal s'écrivent en hexa (`X1F`, `W1A0`, `B20`, `ZR10`); le bit d'un mot, **en lecture seule** : `D100.3` (0–F); une chaîne : `D200:s20` (20 caractères dans 10 mots). **Dispositifs** : SM, SD, X, Y, M, L, F, V, B, D, W, TS/TC/TN, SS/SC/SN, CS/CC/CN, SB, SW, DX, DY, R, ZR. **Types** : `bool`, `int16`/`uint16`, `int32`/`uint32`, `float32`, `int64`/`float64`, `string`; les valeurs de plusieurs mots sont en petit-boutiste, mot de poids faible d'abord, comme dans l'automate. Les tags voisins sont regroupés en une lecture par blocs (960 mots ou 3584 bits au plus par requête); si un bloc échoue à cause d'une seule mauvaise adresse, les tags sont relus un à un et seul le fautif passe en `config_error`.

**Non supporté** : trames ASCII, UDP, trame 4E, lecture/écriture aléatoire, enregistrement de surveillance, mémoire tampon et modules intelligents, marche/arrêt à distance, accès par étiquettes (symboles), trames 1E/compatibles QnA. Côté automate, le port Ethernet (ou le module) doit être configuré pour le **protocole MC, code binaire, TCP**, avec les écritures permises au besoin.

**Testé** uniquement contre **notre propre** répondeur MC — il n'existe pas de serveur MC open source indépendant — plus une **comparaison octet par octet de chaque trame de requête (Q et iQ-R) avec le client indépendant `pymcprotocol`**, et ce même client qui parle à notre répondeur. **Aucun automate MELSEC réel** : les plages de dispositifs, les codes de fin propres à chaque CPU et le comportement d'un module Ethernet donné ne sont pas vérifiés.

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
