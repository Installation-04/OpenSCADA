# Storage, history and alarm journal

OpenSCADA persists data in a **SQLite database in WAL mode** (a single file, no server to install) or, since milestone 10, in **PostgreSQL / TimescaleDB** (see below). Without a `storage` section everything stays in memory and is lost at restart, as in the first milestones.

## Enable it

```yaml
# openscada.yaml
storage:
  driver: sqlite
  path: data/openscada.db # relative to the project directory (or absolute)
  retention: { history: 365d, journal: 730d } # 0 = keep forever
```

Mark the tags to record:

```yaml
tags:
  - { name: Tank1/Level, ..., history: true } # every published change (after deadband)
  - { name: Tank1/Flow, ..., history: { mode: interval, every: 5s } } # one sample per 5 s
```

`mode: change` records each change (use a deadband to limit volume); `mode: interval` records a fixed-rate sample. Both record quality transitions immediately. Numeric and boolean tags only. Durations accept `ms`, `s`, `m`, `h`, `d`.

## What is stored

| Data            | When it is written             | After a restart                                                |
| --------------- | ------------------------------ | -------------------------------------------------------------- |
| Alarm journal   | each event, immediately        | complete; event ids continue                                   |
| Alarm state     | each state change, immediately | active/unacknowledged alarms stay so; escalation timers resume |
| History samples | batched, flushed every second  | complete except, after a hard crash, the last ≈ 1 s            |

If an alarm condition cleared while the server was down, the alarm returns at the first evaluation and the return is journaled with the new time. If the database becomes unavailable, history samples wait in a bounded queue (100 000) and are written in order when it is back; beyond the limit the oldest are dropped and counted (`dropped` in `/api/v1/storage`).

## REST

- `GET /api/v1/history?tag=<name>&from=<ISO|epoch ms>&to=…&maxPoints=1000[&format=csv]` — raw samples (plus the level in force before `from`), or bucket averages with `min`/`max` when the range holds more than `maxPoints`. Default window: the last hour.
- `GET /api/v1/storage` — driver, file size, row counts, queued/dropped samples, last error.
- `GET /api/v1/alarms/journal` now reads the persistent journal.

## Maintenance

```
openscada db info   <projectDir>              # size and row counts
openscada db backup <projectDir> <dest.db>    # consistent copy, safe while running
```

Back up the `.db` file (not the `-wal` / `-shm` side files while the server runs — use `db backup`). Retention deletes old rows hourly; SQLite reuses the freed space rather than shrinking the file.

## PostgreSQL and TimescaleDB (since milestone 10)

For several servers' worth of history, a managed database or backups by your DBA, use PostgreSQL (tested on 16) instead of the SQLite file. Same tables, same behaviour, same REST API:

```yaml
storage:
  driver: postgres
  postgres:
    host: db.example.org
    port: 5432
    database: openscada
    user: openscada
    passwordEnv: OPENSCADA_DB_PASSWORD # the name of an environment variable, never the password
    ssl: verify-full # disable (default) | require (encrypted, certificate not checked) | verify-full
    caFile: certs/db-ca.pem # relative to the project directory
    schema: public # created if missing; several projects can share a database in different schemas
    poolSize: 4
    timescale: false # true: make `history` a TimescaleDB hypertable (7-day chunks)
  retention: { history: 365d }
```

`urlEnv: DATABASE_URL` replaces host/port/database/user/password with a `postgres://…` URL read from that environment variable. There is deliberately **no** `password` field. Tables are created and migrated at start-up; the migration runs under an advisory lock, so several servers starting together are safe. If the database is unreachable at start-up the server refuses to start with a clear message (SQLite-style: a project that asked for persistence does not silently run without it). Once running, lost connections are re-established by the pool (tested by killing every connection of a running server); the historian keeps its bounded queue while writes fail (see _Limits_). A complete, long outage of the database server was not tested.

**TimescaleDB**: `timescale: true` runs `CREATE EXTENSION IF NOT EXISTS timescaledb` (the database user needs the right to, or the extension must already exist) and converts `history` to a hypertable on its `time` column; existing rows are migrated. Retention still uses `DELETE` (correct but slower than dropping whole chunks); compression and continuous aggregates are not configured by OpenSCADA — set them in the database if you need them.

`openscada db info <projectDir>` works with PostgreSQL; `db backup` does not: use `pg_dump` or your platform's backups.

### Moving data between databases

```sh
openscada migrate-data <sourceProjectDir> <targetProjectDir> [--dry-run] [--batch 5000]
```

Both directories need an `openscada.yaml` with a `storage` section (the target can be a directory that holds only that file). The command opens both databases (creating and migrating the target schema), copies state, alarm journal, audit trail and history in batches, then checks counts (and the first/last timestamp of the history) and prints a table; it exits non-zero on a mismatch. It works in any direction (SQLite → PostgreSQL, back, PostgreSQL → PostgreSQL). **Stop the server first.** A run that was interrupted is resumed by running it again (journal and audit continue after the highest id already copied; the history restarts from the newest timestamp present, which is copied again). Afterwards change the `storage` section of the real project and start the server. Passwords come from environment variables, as for the server.

## MariaDB (`driver: mysql`) — experimental

A third backend with the same tables, behaviour and REST API. Tested on **MariaDB 11**; MySQL speaks the same protocol and should work but was **not tested**.

```yaml
storage:
  driver: mysql
  mysql:
    host: db.example.org
    port: 3306
    database: openscada # must exist; the tables are created in it
    user: openscada
    passwordEnv: OPENSCADA_DB_PASSWORD # the name of an environment variable, never the password
    ssl: verify-full # disable (default) | require (encrypted, certificate not checked) | verify-full
    caFile: certs/db-ca.pem
    poolSize: 4
  retention: { history: 365d }
```

`urlEnv: DATABASE_URL` replaces host/port/database/user/password with a `mysql://…` URL read from that environment variable. There is **no** `password` field. Differences from PostgreSQL: the database is not created for you, there is no TimescaleDB-style option, and DDL commits implicitly on MariaDB, so a migration that is interrupted half-way is not rolled back (the migration statements are written to be re-run safely). Names and text are compared exactly, case-sensitively, like the other backends (binary collation on key columns, keys limited to 255 characters). The migration runs under a named lock (`GET_LOCK`), so several servers starting together are safe. Back up with `mariadb-dump`; `openscada db info` and `migrate-data` (both directions) work. A ready-to-adapt project with a throw-away MariaDB is in [`examples/mariadb`](../../examples/mariadb).

**Tested** against a real MariaDB 11 (Docker): the full storage contract (journal, state, audit, historian incl. bucketed queries, prune, status), four servers migrating at once, quotes/backslashes/emoji and case-sensitive names, a killed connection with a one-connection pool, an unreachable server (no password in the error), `migrate-data` SQLite → MariaDB → SQLite with the password from the environment, and a real server writing history to it. **Not tested**: MySQL 8/9, MariaDB other than 11, TLS to a server, Galera/replication/failover, large data sets and throughput, managed services (RDS, Azure Database).

## SQL Server (`driver: mssql`) — experimental

A fourth backend with the same tables, behaviour and REST API. Tested on **SQL Server 2022 (Linux, Developer edition)**; the client is `mssql`/`tedious` (pure JavaScript, no ODBC driver to install).

```yaml
storage:
  driver: mssql
  mssql:
    host: db.example.org
    port: 1433
    database: openscada # must exist; the tables are created in it
    user: openscada # a login with rights on this database only (not sa)
    passwordEnv: OPENSCADA_DB_PASSWORD # the name of an environment variable, never the password
    ssl: verify-full # disable (default) | require (encrypted, certificate not checked) | verify-full
    caFile: certs/db-ca.pem
    poolSize: 4
  retention: { history: 365d }
```

`urlEnv: DATABASE_URL` replaces host/port/database/user/password with an `mssql://user:password@host:1433/database` URL read from that environment variable. There is **no** `password` field. The database is not created for you. Named instances (`host\instance`), Windows/integrated authentication and Azure Active Directory sign-in are **not supported** (SQL logins only). Unlike MariaDB, DDL is transactional on SQL Server, so an interrupted migration is rolled back completely. Names and text are compared exactly, case-sensitively, like the other backends (binary collation on key columns, keys limited to 255 characters); text is stored as `NVARCHAR` (Unicode). The migration runs under a named application lock (`sp_getapplock`), so several servers starting together are safe. `openscada db info` reports the size of the data file. Back up with `BACKUP DATABASE` (or your platform backup); `migrate-data` works in both directions. With `verify-full` give the **host name** that is in the certificate (Node warns when the server name is an IP address). A ready-to-adapt project with a throw-away SQL Server is in [`examples/mssql`](../../examples/mssql); by starting that container you accept Microsoft's licence terms.

**Tested** against a real SQL Server 2022 (Docker): the full storage contract (journal, state, audit, historian incl. bucketed queries, prune, status), four servers migrating at once, a failed migration rolled back, quotes/backslashes/emoji and 9000-character text, case-sensitive names, full-precision epoch times, NULL samples, a killed connection with a one-connection pool, a wrong password and an unreachable server (no password in the error), copy SQLite ↔ SQL Server both ways with resume and audit id continuity, `migrate-data` with the password from the environment, a real server recording history in it, and TLS against a server that forces encryption with a private CA (`verify-full` with the right CA, refused without it or with another CA, `require`). **Not tested**: other SQL Server versions, Windows, Express/Standard/Enterprise differences, Azure SQL Database/Managed Instance, Always On/failover, named instances, large data sets and throughput.

## InfluxDB export (`type: influxdb`)

An **integration**, not a storage backend: it streams tag changes to InfluxDB 2 (line protocol over HTTP) for Grafana-style analysis while history queries, trends and retention keep using the main storage.

```yaml
schema: openscada/integration/v1
name: influx
type: influxdb
options:
  url: http://influx:8086
  org: plant
  bucket: openscada
  tokenEnv: INFLUX_TOKEN # environment variable holding a token with write access to the bucket
  include: ['group:Tank1'] # tag patterns (* ?) or group:<name>; default all
  measurement: openscada
```

Each change becomes `openscada,tag=<name>[,unit=<unit>] value=<float>,q=<0..3>i <ms>`; booleans are written 0/1, text in a `text` field; bad/stale samples carry only the quality `q` (0 good, 1 uncertain, 2 bad, 3 stale). Samples are batched (default 1 s or 5000 lines); while InfluxDB is unreachable they wait in a bounded queue (default 100 000 lines, the oldest are dropped and counted) and are retried; a refusal such as a bad token (4xx) drops the batch and shows `error` in `GET /api/v1/integrations`. Values present at start-up are not exported, only changes after it. InfluxDB 2 only (not 1.x or 3); use a normal CA-signed `https://` URL (or `NODE_EXTRA_CA_CERTS`).

## What was tested — and what was not (milestone 10)

**Tested** against real servers (Docker, PostgreSQL 16, TimescaleDB latest-pg16, InfluxDB 2): the full storage contract (journal, state, audit, historian incl. bucketed queries, prune, status) runs on SQLite and PostgreSQL; the TimescaleDB hypertable; four servers migrating the same schema at once; copy SQLite ↔ PostgreSQL both ways with checks, resume, dry run and audit id continuity; the `migrate-data` command end to end (SQLite → PostgreSQL → SQLite, password from the environment); a real server started on PostgreSQL, which kept recording after all its database connections were killed; InfluxDB writes read back with a Flux query. CI runs these against service containers.

**Not tested**: very large data sets and write throughput on PostgreSQL, TLS (`require`/`verify-full`) to a server, managed/cloud PostgreSQL, PgBouncer, replication/failover, PostgreSQL versions other than 16, Timescale compression/continuous aggregates, InfluxDB 1.x/3, InfluxDB with TLS, `migrate-data` on multi-million-row histories (copy is batched but was not timed).

**Not built** (planned, not done): an Oracle adapter (the SQL layer is ready for one; none is shipped), ClickHouse/QuestDB, query-side use of InfluxDB.

## Limits you should know

- `synchronous=NORMAL`: an OS crash or power loss can lose the last few commits (the database stays consistent). Application crashes lose nothing that was committed.
- One server process per database file.
- Not load-tested on very large databases yet; plan for it before historizing tens of thousands of tags at high rates.
- Written setpoints and internal tags are not restored at start-up yet.
