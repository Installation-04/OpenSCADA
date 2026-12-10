# Milestone 3 — SQLite storage, SQL abstraction, persistent history and alarm journal

## Delivered

- **`@openscada/storage`**: a thin SQL abstraction (`SqlDatabase`: `run`/`all`/`get`/`transaction`, portable SQL with `?` placeholders), versioned **migrations** (`schema_migrations`, one transaction each, refuses a database created by a newer version) and the **SQLite adapter** (WAL, `synchronous=NORMAL`, busy timeout, serialised operations, online backup with `VACUUM INTO`).
- **Stores** built only on that abstraction, so other SQL databases (milestone 10) reuse them unchanged: `SqlAlarmJournal`, `SqlAlarmStateStore`, `SqlHistorian` (raw samples, or bucket averages with min/max when a range holds more than `maxPoints`).
- **Persistent alarms**: every alarm change is written to `alarm_state`; at start-up the engine **restores** the states (active/unacknowledged alarms stay active, escalation timers resume relative to the activation time, event ids and counters continue). A condition that cleared while the server was down produces a normal "return" event at the first evaluation.
- **Historian**: tags opt in with `history: true` or `history: { mode: interval, every: 5s }`. `HistoryRecorder` batches samples (one transaction per batch), keeps them in a bounded queue while the database is unavailable and writes them in order afterwards; quality transitions are recorded immediately; bad/stale samples are stored as `NULL` with their quality.
- **Retention**: `storage.retention.history` / `.journal` (default 365 d / 730 d, `0` = forever), pruned at start-up and hourly.
- **Config**: `storage:` section in `openscada.yaml`; `history:` on tags; durations accept `d`. Without a `storage` section nothing changes: everything stays in memory.
- **Server**: `GET /api/v1/history?tag=…&from=…&to=…&maxPoints=…[&format=csv]`, `GET /api/v1/storage` (driver, size, rows, queue, last error); tag info flags historized tags.
- **WebUI**: the trend widget now loads older data from the server historian (windows beyond the 15 minutes kept in the browser).
- **CLI**: `openscada db info <project>`, `openscada db backup <project> <dest.db>`; `validate` reports historized tags and the storage driver.
- **Demo**: SQLite storage, four historized tags.

## Decisions (and where they differ from the architecture plan)

- **`node:sqlite` instead of `better-sqlite3`**: it is built into Node ≥ 22.13, so there is no native add-on to compile, sign or ship for Windows/arm64/Docker (one of the risks listed in the plan). It is still flagged experimental by Node; the adapter hides it behind `SqlDatabase`, so switching to `better-sqlite3` is a one-file change if Node changes the API. The experimental warning is filtered at import time.
- **Own thin SQL layer instead of Kysely**: the stores need a dozen portable statements; a query builder would add a large dependency and typing machinery for no gain. The cost is that each future dialect adapter must translate `?` placeholders and the few DDL differences by hand — acceptable and tested per adapter in milestone 10.
- **Journal ids**: assigned by the alarm engine (continuing from the highest stored id), not by the database, so the live event stream and the stored journal always agree.

## Tested

| Area                                                                                                           | How                                        |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| WAL mode, migrations (idempotent, newer-DB refusal, rollback), transaction serialisation                       | Vitest, real SQLite files                  |
| Journal (filters, typed values, ids, retention), alarm state, historian (raw, buckets, quality, retention)     | Vitest                                     |
| **Process killed with SIGKILL** mid-session: integrity check OK, committed journal/state/history readable      | Vitest (child process, needs `pnpm build`) |
| Online backup produces a readable copy                                                                         | Vitest                                     |
| Recorder: batching, interval mode, queue while DB is down + ordered recovery, overflow counting, flush on stop | Vitest with fake timers                    |
| Alarm restore: unacknowledged stays active, ids/counters continue, escalation resumes, cleared-while-down      | Vitest with fake timers                    |
| Config: storage defaults, `d` durations, `history` validation                                                  | Vitest                                     |
| Restart of a real server on the same database; history and storage REST endpoints                              | Vitest (server), Playwright (demo)         |

**Not tested**: very large databases (millions of rows) and query/prune performance on them; power loss (only application crashes are simulated); a full disk; several OpenSCADA processes on one database file; Windows file locking with antivirus scanners; behaviour when `node:sqlite` changes in a later Node release.

## Deliberate limitations

- The recorder queue is **in memory**: a hard crash loses at most ~1 s of history samples (alarm events and alarm state are written immediately and survive). A persistent spool for remote databases arrives with milestone 10, when a remote store can actually be unreachable.
- `synchronous=NORMAL`: after an **operating-system crash or power loss** the last few committed transactions can be lost (the database stays consistent). Use a UPS or battery-backed storage where that matters.
- History stores numeric and boolean tags only (no strings); no aggregation tables — long ranges are averaged at query time.
- Internal (non-connection) tag values and operator-written setpoints are **not** persisted yet. Restoring a written value to a real device at start-up is a safety decision that deserves its own explicit, per-tag opt-in; it is deferred.
- Only one server process may use a database file; the acknowledgement user is still anonymous until milestone 6.
- Single-branch workflow (one growing PR, one commit per milestone).
