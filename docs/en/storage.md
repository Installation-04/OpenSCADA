# Storage, history and alarm journal

OpenSCADA persists data in a **SQLite database in WAL mode** (a single file, no server to install). Without a `storage` section everything stays in memory and is lost at restart, as in the first milestones.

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

## Limits you should know

- `synchronous=NORMAL`: an OS crash or power loss can lose the last few commits (the database stays consistent). Application crashes lose nothing that was committed.
- One server process per database file.
- Not load-tested on very large databases yet; plan for it before historizing tens of thousands of tags at high rates.
- Written setpoints and internal tags are not restored at start-up yet.
