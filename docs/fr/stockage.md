# Stockage, historique et journal d'alarmes

OpenSCADA persiste ses données dans une **base SQLite en mode WAL** (un seul fichier, aucun serveur à installer) ou, depuis le jalon 10, dans **PostgreSQL / TimescaleDB** (voir plus bas). Sans section `storage`, tout reste en mémoire et se perd au redémarrage, comme aux premiers jalons.

## Activer

```yaml
# openscada.yaml
storage:
  driver: sqlite
  path: data/openscada.db # relatif au dossier du projet (ou absolu)
  retention: { history: 365d, journal: 730d } # 0 = conserver sans limite
```

Indiquer les tags à enregistrer :

```yaml
tags:
  - { name: Tank1/Level, ..., history: true } # chaque changement publié (après bande morte)
  - { name: Tank1/Flow, ..., history: { mode: interval, every: 5s } } # un échantillon par 5 s
```

`mode: change` enregistre chaque changement (utiliser une bande morte pour limiter le volume); `mode: interval` enregistre un échantillon à cadence fixe. Les deux enregistrent immédiatement les changements de qualité. Tags numériques et booléens seulement. Les durées acceptent `ms`, `s`, `m`, `h`, `d`.

## Ce qui est conservé

| Donnée                    | Écriture                                | Après un redémarrage                                                                |
| ------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------- |
| Journal d'alarmes         | chaque événement, immédiatement         | complet; les identifiants d'événements continuent                                   |
| État des alarmes          | chaque changement d'état, immédiatement | les alarmes actives/non acquittées le restent; les minuteries d'escalade reprennent |
| Échantillons d'historique | par lots, écriture chaque seconde       | complet, sauf, après un arrêt brutal, la dernière seconde environ                   |

Si la condition d'une alarme a disparu pendant l'arrêt, l'alarme retourne à la première évaluation et le retour est journalisé à la nouvelle heure. Si la base devient indisponible, les échantillons attendent dans une file bornée (100 000) et sont écrits dans l'ordre au retour; au-delà, les plus anciens sont abandonnés et comptés (`dropped` dans `/api/v1/storage`).

## REST

- `GET /api/v1/history?tag=<nom>&from=<ISO|epoch ms>&to=…&maxPoints=1000[&format=csv]` — échantillons bruts (plus le niveau en vigueur avant `from`), ou moyennes par intervalle avec `min`/`max` quand la plage contient plus de `maxPoints` échantillons. Fenêtre par défaut : la dernière heure.
- `GET /api/v1/storage` — pilote, taille du fichier, nombre de lignes, échantillons en file/abandonnés, dernière erreur.
- `GET /api/v1/alarms/journal` lit désormais le journal persistant.

## Maintenance

```
openscada db info   <dossierProjet>              # taille et nombre de lignes
openscada db backup <dossierProjet> <dest.db>    # copie cohérente, sans arrêter le serveur
```

Sauvegarder le fichier `.db` (pas les fichiers `-wal` / `-shm` pendant que le serveur tourne : utiliser `db backup`). La rétention supprime les anciennes lignes chaque heure; SQLite réutilise l'espace libéré sans réduire le fichier.

## PostgreSQL et TimescaleDB (depuis le jalon 10)

Pour plusieurs serveurs, une base gérée ou des sauvegardes confiées à un administrateur de bases de données, utilisez PostgreSQL (testé sur la version 16) plutôt que le fichier SQLite. Mêmes tables, même comportement, même API REST :

```yaml
storage:
  driver: postgres
  postgres:
    host: db.example.org
    port: 5432
    database: openscada
    user: openscada
    passwordEnv: OPENSCADA_DB_PASSWORD # le nom d'une variable d'environnement, jamais le mot de passe
    ssl: verify-full # disable (défaut) | require (chiffré, certificat non vérifié) | verify-full
    caFile: certs/db-ca.pem # relatif au dossier du projet
    schema: public # créé s'il manque ; plusieurs projets peuvent partager une base dans des schémas distincts
    poolSize: 4
    timescale: false # true : `history` devient une hypertable TimescaleDB (blocs de 7 jours)
  retention: { history: 365d }
```

`urlEnv: DATABASE_URL` remplace hôte/port/base/utilisateur/mot de passe par une URL `postgres://…` lue dans cette variable d'environnement. Il n'existe volontairement **aucun** champ `password`. Les tables sont créées et migrées au démarrage ; la migration s'exécute sous un verrou consultatif, donc plusieurs serveurs qui démarrent ensemble ne se gênent pas. Si la base est injoignable au démarrage, le serveur refuse de démarrer avec un message clair (un projet qui demande la persistance ne tourne pas en silence sans elle). En marche, les connexions perdues sont rétablies par le pool (testé en coupant toutes les connexions d'un serveur en marche) ; l'historien garde sa file bornée tant que les écritures échouent (voir _Limites_). Une longue panne complète du serveur de base de données n'a pas été testée.

**TimescaleDB** : `timescale: true` exécute `CREATE EXTENSION IF NOT EXISTS timescaledb` (l'utilisateur doit en avoir le droit, ou l'extension doit déjà exister) et convertit `history` en hypertable sur sa colonne `time` ; les lignes existantes sont migrées. La rétention utilise toujours `DELETE` (correct, mais plus lent que le retrait de blocs entiers) ; la compression et les agrégats continus ne sont pas configurés par OpenSCADA — réglez-les dans la base au besoin.

`openscada db info <projet>` fonctionne avec PostgreSQL ; `db backup` non : utilisez `pg_dump` ou les sauvegardes de votre plateforme.

### Déplacer les données d'une base à l'autre

```sh
openscada migrate-data <projetSource> <projetCible> [--dry-run] [--batch 5000]
```

Les deux dossiers doivent contenir un `openscada.yaml` avec une section `storage` (la cible peut être un dossier qui ne contient que ce fichier). La commande ouvre les deux bases (en créant et migrant le schéma cible), copie l'état, le journal d'alarmes, l'audit et l'historique par lots, puis vérifie les comptes (et le premier/dernier horodatage de l'historique) et affiche un tableau ; elle sort en erreur s'il y a un écart. Elle fonctionne dans tous les sens (SQLite → PostgreSQL, retour, PostgreSQL → PostgreSQL). **Arrêtez le serveur d'abord.** Une copie interrompue reprend en relançant la commande (journal et audit repartent après le plus grand identifiant copié ; l'historique repart du plus récent horodatage présent, qui est recopié). Ensuite, modifiez la section `storage` du vrai projet et démarrez le serveur. Les mots de passe viennent de variables d'environnement, comme pour le serveur.

## MariaDB (`driver: mysql`) — expérimental

Un troisième moteur, avec les mêmes tables, le même comportement et la même API REST. Testé sur **MariaDB 11**; MySQL parle le même protocole et devrait fonctionner, mais n'a **pas été testé**.

```yaml
storage:
  driver: mysql
  mysql:
    host: db.example.org
    port: 3306
    database: openscada # doit exister; les tables y sont créées
    user: openscada
    passwordEnv: OPENSCADA_DB_PASSWORD # le nom d'une variable d'environnement, jamais le mot de passe
    ssl: verify-full # disable (défaut) | require (chiffré, certificat non vérifié) | verify-full
    caFile: certs/db-ca.pem
    poolSize: 4
  retention: { history: 365d }
```

`urlEnv: DATABASE_URL` remplace host/port/database/user/password par une URL `mysql://…` lue dans cette variable d'environnement. Il n'y a **pas** de champ `password`. Différences avec PostgreSQL : la base n'est pas créée pour vous, il n'y a pas d'option de type TimescaleDB, et le DDL valide implicitement sur MariaDB : une migration interrompue à mi-chemin n'est pas annulée (les instructions de migration sont écrites pour pouvoir être rejouées sans risque). Les noms et textes sont comparés exactement, en respectant la casse, comme dans les autres moteurs (collation binaire sur les colonnes clés, clés limitées à 255 caractères). La migration s'exécute sous un verrou nommé (`GET_LOCK`) : plusieurs serveurs qui démarrent ensemble ne se gênent pas. Sauvegarde avec `mariadb-dump`; `openscada db info` et `migrate-data` (dans les deux sens) fonctionnent. Un projet prêt à adapter, avec une MariaDB jetable, est dans [`examples/mariadb`](../../examples/mariadb).

**Testé** contre une vraie MariaDB 11 (Docker) : le contrat de stockage complet (journal, état, audit, historien dont les requêtes par tranches, purge, statut), quatre serveurs qui migrent en même temps, guillemets/barres obliques inverses/émojis et noms sensibles à la casse, une connexion tuée avec un bassin d'une seule connexion, un serveur injoignable (aucun mot de passe dans l'erreur), `migrate-data` SQLite → MariaDB → SQLite avec le mot de passe pris dans l'environnement, et un vrai serveur qui y écrit son historique. **Pas testé** : MySQL 8/9, autres versions de MariaDB, TLS vers un serveur, Galera/réplication/bascule, gros volumes et débit, services gérés (RDS, Azure Database).

## SQL Server (`driver: mssql`) — expérimental

Un quatrième moteur, avec les mêmes tables, le même comportement et la même API REST. Testé sur **SQL Server 2022 (Linux, édition Developer)**; le client est `mssql`/`tedious` (JavaScript pur, aucun pilote ODBC à installer).

```yaml
storage:
  driver: mssql
  mssql:
    host: db.example.org
    port: 1433
    database: openscada # doit exister; les tables y sont créées
    user: openscada # un compte avec des droits sur cette base seulement (pas sa)
    passwordEnv: OPENSCADA_DB_PASSWORD # le nom d'une variable d'environnement, jamais le mot de passe
    ssl: verify-full # disable (défaut) | require (chiffré, certificat non vérifié) | verify-full
    caFile: certs/db-ca.pem
    poolSize: 4
  retention: { history: 365d }
```

`urlEnv: DATABASE_URL` remplace host/port/database/user/password par une URL `mssql://utilisateur:motdepasse@hôte:1433/base` lue dans cette variable d'environnement. Il n'y a **aucun** champ `password`. La base n'est pas créée pour vous. Les instances nommées (`hôte\instance`), l'authentification Windows/intégrée et la connexion Azure Active Directory ne sont **pas prises en charge** (comptes SQL seulement). Contrairement à MariaDB, le DDL est transactionnel sur SQL Server : une migration interrompue est annulée au complet. Les noms et le texte sont comparés exactement, en respectant la casse, comme les autres moteurs (collation binaire sur les colonnes clés, clés limitées à 255 caractères); le texte est stocké en `NVARCHAR` (Unicode). La migration s'exécute sous un verrou d'application nommé (`sp_getapplock`) : plusieurs serveurs qui démarrent ensemble sont sans danger. `openscada db info` indique la taille du fichier de données. Sauvegarde avec `BACKUP DATABASE` (ou la sauvegarde de votre plateforme); `migrate-data` fonctionne dans les deux sens. Avec `verify-full`, donnez le **nom d'hôte** qui figure dans le certificat (Node avertit quand le nom du serveur est une adresse IP). Un projet prêt à adapter, avec un SQL Server jetable, est dans [`examples/mssql`](../../examples/mssql); en démarrant ce conteneur, vous acceptez les conditions de licence de Microsoft.

**Testé** contre un vrai SQL Server 2022 (Docker) : le contrat de stockage complet (journal, état, audit, historien dont les requêtes par tranches, purge, statut), quatre serveurs qui migrent en même temps, une migration en échec annulée, guillemets/barres obliques inverses/émojis et texte de 9000 caractères, noms sensibles à la casse, horodatages epoch en pleine précision, échantillons NULL, une connexion tuée avec un bassin d'une seule connexion, un mauvais mot de passe et un serveur injoignable (aucun mot de passe dans l'erreur), copie SQLite ↔ SQL Server dans les deux sens avec reprise et continuité des identifiants d'audit, `migrate-data` avec le mot de passe pris dans l'environnement, un vrai serveur qui y enregistre l'historique, et TLS contre un serveur qui force le chiffrement avec une autorité privée (`verify-full` avec la bonne autorité, refusé sans elle ou avec une autre autorité, `require`). **Pas testé** : d'autres versions de SQL Server, Windows, les différences Express/Standard/Enterprise, Azure SQL Database/Managed Instance, Always On/basculement, instances nommées, gros volumes et débit.

## Export InfluxDB (`type: influxdb`)

C'est une **intégration**, pas un moteur de stockage : elle envoie les changements de tags à InfluxDB 2 (protocole en lignes sur HTTP) pour des analyses de type Grafana, tandis que les requêtes d'historique, les tendances et la rétention restent sur le stockage principal.

```yaml
schema: openscada/integration/v1
name: influx
type: influxdb
options:
  url: http://influx:8086
  org: plant
  bucket: openscada
  tokenEnv: INFLUX_TOKEN # variable d'environnement contenant un jeton avec droit d'écriture sur le bucket
  include: ['group:Tank1'] # motifs de tags (* ?) ou group:<nom> ; défaut : tous
  measurement: openscada
```

Chaque changement devient `openscada,tag=<nom>[,unit=<unité>] value=<flottant>,q=<0..3>i <ms>` ; les booléens sont écrits 0/1, le texte dans un champ `text` ; les échantillons mauvais/périmés ne portent que la qualité `q` (0 bon, 1 incertain, 2 mauvais, 3 périmé). Les échantillons sont envoyés par lots (1 s ou 5000 lignes par défaut) ; tant qu'InfluxDB est injoignable, ils attendent dans une file bornée (100 000 lignes par défaut, les plus anciens sont abandonnés et comptés) et sont réessayés ; un refus comme un mauvais jeton (4xx) abandonne le lot et affiche `error` dans `GET /api/v1/integrations`. Les valeurs présentes au démarrage ne sont pas exportées, seulement les changements qui suivent. InfluxDB 2 seulement (pas 1.x ni 3) ; utilisez une URL `https://` signée par une AC normale (ou `NODE_EXTRA_CA_CERTS`).

## Ce qui a été testé — et ce qui ne l'a pas été (jalon 10)

**Testé** contre de vrais serveurs (Docker, PostgreSQL 16, TimescaleDB latest-pg16, InfluxDB 2) : tout le contrat de stockage (journal, état, audit, historien avec requêtes par tranches, purge, statut) sur SQLite et PostgreSQL ; l'hypertable TimescaleDB ; quatre serveurs qui migrent le même schéma en même temps ; copie SQLite ↔ PostgreSQL dans les deux sens avec vérifications, reprise, simulation et continuité des identifiants d'audit ; la commande `migrate-data` de bout en bout (SQLite → PostgreSQL → SQLite, mot de passe par l'environnement) ; un vrai serveur démarré sur PostgreSQL, qui a continué d'enregistrer après l'arrêt brutal de toutes ses connexions à la base ; des écritures InfluxDB relues par une requête Flux. La CI exécute ces tests contre des conteneurs de service.

**Non testé** : très gros volumes et débit d'écriture sur PostgreSQL, TLS (`require`/`verify-full`) vers un serveur, PostgreSQL géré/infonuagique, PgBouncer, réplication/bascule, versions de PostgreSQL autres que 16, compression et agrégats continus Timescale, InfluxDB 1.x/3, InfluxDB avec TLS, `migrate-data` sur des historiques de plusieurs millions de lignes (la copie est par lots mais n'a pas été chronométrée).

**Non construit** (prévu, pas fait) : un adaptateur Oracle (la couche SQL est prête, aucun n'est livré), ClickHouse/QuestDB, lecture de l'historique depuis InfluxDB.

## Limites à connaître

- `synchronous=NORMAL` : un plantage du système ou une coupure de courant peut perdre les derniers commits (la base reste cohérente). Un plantage de l'application ne perd rien de ce qui a été validé.
- Un seul processus serveur par fichier de base.
- Pas encore testé en charge sur de très grosses bases; à prévoir avant d'historiser des dizaines de milliers de tags à haute cadence.
- Les consignes écrites et les tags internes ne sont pas encore restaurés au démarrage.
