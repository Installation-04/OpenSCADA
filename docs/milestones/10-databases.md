# Milestone 10 — PostgreSQL, TimescaleDB, InfluxDB, migration tool

## Delivered

- **PostgreSQL storage** (`storage.driver: postgres`, `pg`): a `PostgresDatabase` adapter behind the same `SqlDatabase` interface, dialect-aware migrations (identity audit ids, BIGINT keys), connection pool, schema selection (created if missing), TLS modes (`disable`/`require`/`verify-full` with `caFile`), password only through `passwordEnv` (or a whole URL through `urlEnv`) — the schema has no `password` field. Migrations run under an advisory lock.
- **TimescaleDB** (`postgres.timescale: true`): `history` becomes a hypertable (7-day chunks); idempotent.
- **`openscada migrate-data <source> <target> [--dry-run] [--batch n]`**: batched copy of state, alarm journal, audit and history between any two supported storages, resumable, verified (counts, first/last timestamp), refuses source = target. `db info` works on PostgreSQL; `db backup` points to `pg_dump`.
- **InfluxDB 2 export** (`type: influxdb`, new plugin `@openscada/integration-influxdb`): line protocol over HTTP, batching, bounded retry queue, token via `tokenEnv`, error status in the integrations API.
- **Examples/CI**: `examples/postgres` (compose with TimescaleDB and InfluxDB, validated by `validate:demo`); CI job running the database tests against PostgreSQL 16, TimescaleDB and InfluxDB service containers.
- **Docs**: [Storage guide](../en/storage.md) (FR: [guide du stockage](../fr/stockage.md)).
- One portability fix in the shared SQL: the bucketed history query now groups by the output column (PostgreSQL rejects the parameterised repeat).

## Tested

| Area                                                                                                                | How                                          |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Storage contract (journal, state, audit, historian, buckets, prune, status): 9 tests on SQLite and on PostgreSQL 16 | real PostgreSQL in Docker (local run and CI) |
| TimescaleDB hypertable, bucketed query across chunks, prune, reopen                                                 | `timescale/timescaledb:latest-pg16`          |
| Four servers migrating one schema concurrently; unreachable server message; no password in errors                   | PostgreSQL 16                                |
| Copy SQLite ↔ PostgreSQL both ways: same-timestamp batches, resume, dry run, audit id sequence                      | PostgreSQL 16                                |
| `migrate-data` through the CLI: SQLite → SQLite, → PostgreSQL (password from env, missing variable refused), back   | PostgreSQL 16                                |
| A real server on PostgreSQL recording history; still recording after all its DB connections were killed             | manual, development session                  |
| Config: postgres defaults, `urlEnv`, required blocks, no password field                                             | Vitest                                       |
| InfluxDB line protocol and exporter against a mock HTTP server (batching, retry, 4xx drop, queue bound)             | Vitest                                       |
| Exporter writes read back with a Flux query                                                                         | InfluxDB 2 in Docker (local run and CI)      |

**Not tested**: very large data sets and write throughput, TLS to PostgreSQL or InfluxDB, managed/cloud PostgreSQL, PgBouncer, failover/replication, PostgreSQL versions other than 16, a long full outage of the database server, Timescale compression/continuous aggregates, InfluxDB 1.x/3, `migrate-data` timing on millions of rows.

## Deliberate limitations / not built

- **MySQL/MariaDB, SQL Server, Oracle, ClickHouse, QuestDB**: not built. The SQL layer is dialect-aware and these can be added as adapters, but each needs its own DDL and a test server; shipping untested adapters would contradict the project's rule.
- InfluxDB is an export only: trends and history queries read the main storage. Values present at start-up are not exported.
- Retention on TimescaleDB uses `DELETE` (no chunk dropping); no compression or continuous-aggregate setup.
- `migrate-data` needs the server stopped; history rows with an identical (tag, timestamp) are copied as they are, not deduplicated.
- `db backup` is SQLite-only.
