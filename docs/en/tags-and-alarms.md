# Tags, expressions and alarms

## Tag files (`tags/*.yaml`)

```yaml
schema: openscada/tags/v1
tags:
  - name: Tank1/Level # hierarchical name, "/" separates levels
    connection: plc1 # omit for internal or calculated tags
    address: 'Tank1.Level' # meaning belongs to the driver
    type: float32 # bool int16 uint16 int32 uint32 int64 float32 float64 string
    unit: '%'
    scan: 500ms # poll period (default 1 s, minimum 50 ms)
    range: { min: 0, max: 100 }
    access: read # or readwrite
    # writeRole: engineer   # minimum role to write it (default operator)
    # confirm: true         # critical command: the server asks for a second confirmation
    deadband: { abs: 0.2 } # or { pct: 1 } (percentage of the range span; needs range)
    groups: [Tank1]
```

- **Quality**: every value carries `good`, `uncertain`, `bad` or `stale`, plus a reason (`comm_failure`, `out_of_range`, …). Values outside `range` are `uncertain`; no update within 3 scan periods makes a value `stale`.
- **Scaling**: `scaling: { rawMin: 0, rawMax: 32767, engMin: 0, engMax: 100, clamp: true }` converts the raw wire value linearly to engineering units. With scaling, `type` is the **raw** type and the published value is a float. Writes are converted back (rounded for integer raw types) and refused if the result does not fit the raw type. Scaling needs a connection.
- **Deadband**: small changes are ignored while quality is unchanged. Quality changes always pass.
- **Internal tags**: no `connection`; `initial` sets the value; writable if `access: readwrite`. (Persistence arrives with the storage milestone.)

## Calculated tags

```yaml
- name: Tank1/Volume
  type: float64
  unit: m3
  expression: '{Tank1/Level} * 0.5'
```

Tag references are written in braces. A calculated tag is read-only and is re-evaluated whenever a referenced tag changes. Circular references are rejected when the project is loaded.

| Feature     | Syntax                                                                |
| ----------- | --------------------------------------------------------------------- |
| Arithmetic  | `+ - * / % **` (`**` is right-associative; `-2 ** 2` is `-4`)         |
| Comparison  | `== != < <= > >=`                                                     |
| Logic       | `and or not` (also `&& \|\| !`); numbers are true when non-zero       |
| Conditional | `a ? b : c` or `if(a, b, c)`                                          |
| Functions   | `min max avg sum abs round(x[,n]) floor ceil sqrt pow clamp(x,lo,hi)` |
| History     | `prev({Tag})` value before the last change · `isbad({Tag})`           |
| Strings     | `"a" + "b"`, `==`                                                     |

**Quality propagates**: the result has the worst quality of the tags it actually used (`and`, `or` and conditionals only evaluate the branches they need). Bad input, division by zero or a type error give a `bad` result — never a silently wrong number. Plugins can add functions (`host.registerFunction`). Expressions run in a dedicated interpreter: there is no `eval` and no access to the host.

## Importing tags from CSV

```bash
openscada import-tags tags.csv --connection plc1 --scan 1s --out project/tags/plc1.yaml
openscada import-tags export.csv --profile studio5000 --connection plc1 --out project/tags/logix.yaml
```

- **generic**: header row with at least `name,address,type`; optional `connection,unit,description,access,scan,min,max,groups` (groups separated by `;`).
- **studio5000** (**experimental**): Studio 5000/RSLogix 5000 _Export Tags_ CSV. Imports atomic tags (`BOOL`, `SINT`…`LINT`, `REAL`, `LREAL`, `STRING`); skips structures, arrays, aliases and tags with `ExternalAccess := None`, and lists them as warnings. Program-scoped tags become `Program/Tag` with address `Program:Program.Tag`. **This importer was written from the documented file layout and tested on synthetic files only, not on real exports** — please report differences with real files.

Always review the generated YAML, then run `openscada validate`.

## Alarms (`alarms/*.yaml`)

```yaml
schema: openscada/alarms/v1
alarms:
  - name: Tank1.High
    description: Tank 1 level high
    type: limit
    tag: Tank1/Level
    condition: high # high | low
    limit: 70
    hysteresis: 2
    onDelay: 1s
    offDelay: 0s
    priority: high # critical | high | medium | low | advisory
    group: Tank1 # used for first-out
    ackRequired: true
    escalate:
      - { after: 5m, target: supervisor }
```

| `type`       | Parameters                                                                    |
| ------------ | ----------------------------------------------------------------------------- |
| `limit`      | `tag`, `condition: high\|low`, `limit`, `hysteresis`                          |
| `state`      | `tag`, `when` (value that raises the alarm)                                   |
| `deviation`  | `tag`, `setpoint` (number or tag), `condition: above\|below\|either`, `limit` |
| `rate`       | `tag`, `condition: rising\|falling\|either`, `limit` per `per`, over `window` |
| `quality`    | `tag` — raised when the value is bad or stale                                 |
| `expression` | `expression` (true raises the alarm)                                          |

**States** (inspired by ISA-18.2): `normal` → `active_unack` → (acknowledge) `active_ack` → `normal`; if the condition clears before acknowledgement the alarm becomes `rtn_unack` and stays listed until acknowledged. With `ackRequired: false` it is acknowledged automatically and clears itself.

- **Bad or stale data never raises or clears** a `limit`, `deviation`, `rate` or `state` alarm (the state is held). Use a `quality` alarm to be told about bad data.
- **First-out**: the first alarm to activate in a `group` while the group had no active alarm is flagged until the group starts a new burst. Activation order is kept in `seq`.
- **Escalation**: if an alarm is still unacknowledged after `after`, an `escalate` event naming `target` is journalled and published on the event bus. [Notification integrations](notifications.md) deliver it by webhook, e-mail or Telegram.
- **Journal**: every activation, acknowledgement, return and escalation is recorded (who, when, value, comment). With a `storage` section the journal and the alarm states are **persisted** (see [storage](storage.md)); without one they stay in memory (last 10 000 events, lost at restart).

## API

| Endpoint                                                        | Purpose                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------------- |
| `GET /api/v1/alarms[?all=true]`                                 | current alarms (all configured with `all=true`)            |
| `GET /api/v1/alarms/journal?from=&to=&alarm=&limit=&format=csv` | journal as JSON or CSV (`from`/`to`: ISO date or epoch ms) |
| `POST /api/v1/alarm-ack` `{alarm, comment?}`                    | acknowledge one alarm                                      |
| `POST /api/v1/alarm-ack-all` `{comment?}`                       | acknowledge all                                            |
| WebSocket `subscribeAlarms`, `ackAlarm`                         | live alarm updates and acknowledgement                     |

Acknowledgement needs the `operator` role (403 otherwise) and is recorded with the user's name; with login off it is refused on a non-loopback address, as for writes. See [security](security.md). CSV text cells are protected against spreadsheet formula injection.
