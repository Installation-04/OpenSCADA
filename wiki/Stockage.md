# Stockage et historique

Depuis le jalon 3, OpenSCADA peut **persister** l'historique des tags, le journal d'alarmes et l'état des alarmes dans une base **SQLite (mode WAL)** : un seul fichier, rien à installer.

```yaml
storage:
  driver: sqlite
  path: data/openscada.db
  retention: { history: 365d, journal: 730d }
```

Les tags à enregistrer portent `history: true` (à chaque changement) ou `history: { mode: interval, every: 5s }`.

- Un redémarrage **ne perd plus** les alarmes actives ni le journal; les alarmes non acquittées restent à acquitter.
- La tendance de l'écran charge l'historique du serveur (au-delà des 15 minutes gardées par le navigateur).
- Si la base tombe, l'historique attend en file (bornée) puis est écrit dans l'ordre.
- Commandes : `openscada db info <projet>`, `openscada db backup <projet> <fichier.db>` (SQLite).
- **Jalon 10** : `driver: postgres` (PostgreSQL 16, option `timescale: true`) avec le mot de passe lu dans une variable d'environnement (`passwordEnv`), la commande `openscada migrate-data <projetSource> <projetCible>` (SQLite ↔ PostgreSQL, vérifiée et reprenable) et l'intégration `influxdb` (export vers InfluxDB 2). Voir le [guide du stockage](../docs/fr/stockage.md) et les [notes du jalon 10](../docs/milestones/10-databases.md). Après le jalon 13 : `driver: mysql` (MariaDB 11, expérimental) et `driver: mssql` (SQL Server 2022, expérimental). Oracle n'est **pas** livré.

Limites honnêtes : un arrêt brutal peut perdre environ 1 s d'échantillons d'historique; une coupure de courant peut perdre les derniers commits (la base reste cohérente); pas encore de test de charge sur de très grosses bases. Détails : [guide du stockage](../docs/fr/stockage.md) · [notes du jalon 3](../docs/milestones/03-storage.md).
