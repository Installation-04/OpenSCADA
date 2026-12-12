# Operations: monitoring, backup, restore, upgrade

For people who run an OpenSCADA server. Everything here uses features that exist in 1.0.0-rc.1; what was and was not tested is in [validation](validation.md).

> OpenSCADA is **not** a functional-safety system and not an emergency stop. Plan operations so that a stopped or misbehaving server leaves the process in a safe state by itself.

## Where things live

| What                             | Docker                        | Windows                                   | From the command line                                 |
| -------------------------------- | ----------------------------- | ----------------------------------------- | ----------------------------------------------------- |
| Project (configuration, screens) | `/project` (volume)           | `C:\ProgramData\OpenSCADA\project`        | the directory given to `openscada start`              |
| Data (database, `users.json`)    | `/data` (volume)              | `C:\ProgramData\OpenSCADA\data`           | `<project>/data`, or `OPENSCADA_DATA_DIR`             |
| Logs                             | the container's stdout/stderr | `C:\ProgramData\OpenSCADA\logs` (rolling) | stdout/stderr                                         |
| Secrets (passwords, tokens)      | environment variables         | service environment                       | environment variables; **never in the project files** |

## Is it healthy?

- `GET /healthz` answers `{"status":"ok"}` while the process runs (the container health check uses it through `openscada healthcheck`).
- `GET /readyz` answers 503 `starting` until acquisition is up, then `ready`; for a signed-in user it also lists the connections.
- `GET /api/v1/connections` lists each connection (state, latency, reads, errors, reconnects, protocol details), `GET /api/v1/integrations` the integrations, and `GET /api/v1/storage` (engineers) the storage status. The WebUI **Diagnostics** page (header button) shows the same data, refreshed every 2 seconds (the storage block is shown to engineers).
- **Prometheus**: enable `server.metrics` with a token from the environment (see [notifications](notifications.md)) and alert on `openscada_connection_up == 0` (1 minute) and `openscada_alarms_unacknowledged{priority="critical"} > 0` (5 minutes).
- **Audit**: administrators read every login, write, confirmation, acknowledgement and configuration change in the WebUI or with `GET /api/v1/audit` (CSV available). See [security](security.md).

## Backup

1. **Database**, while the server runs: `openscada db backup <project> <destination.db>` (SQLite; a consistent copy). With PostgreSQL use `pg_dump` or your platform's backups; `db backup` refuses and says so.
2. **Project directory**: copy it (it holds `openscada.yaml`, `connections/`, `tags/`, `alarms/`, `screens/`, `integrations/`). Keep it in version control if you can: it is plain text.
3. **`data/users.json`** (local accounts, password hashes). Copy it with the database.
4. **Secrets** live in the environment, not in these files: keep them in your own secret store.

Do not copy a running SQLite database file by hand (the `-wal` and `-shm` side files make that unsafe): use `db backup`. A backup you have never restored is not a backup: restore one on a spare machine now and then.

## Restore

1. Stop the server.
2. Put the project directory back; put the backed-up `.db` at the database path (`<data>/openscada.db`) and `users.json` next to it.
3. `openscada validate <project>`, then start the server. Storage migrations run at start.

Moving from SQLite to PostgreSQL (or back): [storage](storage.md), `openscada migrate-data` (stop the server first; the copy resumes if interrupted; `--dry-run` only counts).

## Upgrade

1. Read the [changelog](../../CHANGELOG.md) for the version you move to; check the **plugin API version** if you run external plugins ([plugin API](plugin-api.md)).
2. Back up (above).
3. Docker: `docker compose pull && docker compose up -d`. Windows: run the new installer; it keeps `C:\ProgramData\OpenSCADA`. Command line: replace the files and restart.
4. `openscada validate <project>` shows configuration changes the new version rejects, naming the file, line and option.
5. Check `GET /api/v1/connections` and the alarm list; sessions are in memory, so everyone signs in again.

To go back: stop, restore the backup, start the old version. Storage migrations are applied forward only: do not run an older server on a database a newer one has migrated unless the release notes say it is safe.

## Disk space and retention

`storage.retention` (for example `history: 365d`, `journal: 730d`; `0` keeps everything) is applied hourly. SQLite reuses freed space instead of shrinking the file. Watch the size with `openscada db info <project>` and `GET /api/v1/storage`.

## When something is wrong

| Symptom                         | Look at                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Tags are `bad` (`comm_failure`) | `GET /api/v1/connections`: the connection's state, last error and reconnect count; the device and network     |
| Server refuses to start         | The message names the file, line and option; run `openscada validate <project>`                               |
| Nobody can sign in              | The audit trail; for external providers the server log and the "unavailable" message (local users still work) |
| Notifications not arriving      | `GET /api/v1/integrations` shows the integration's state and last error                                       |
| History has gaps                | `GET /api/v1/storage`: queued and dropped samples, last error; database reachability                          |

Report a defect with the version (`/api/v1/info`), the log lines, and the smallest project that shows it. **Remove secrets and customer data first.**
