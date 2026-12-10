# Drivers: Modbus and OPC UA

Both drivers run **in their own worker thread** by default (`isolation: worker`), so a crash or a blocked driver cannot take the server down. A project template with commented examples is in [`examples/field-devices`](../../examples/field-devices). Options are validated at start-up (`openscada validate`) with the file, line and option named.

## Modbus TCP (`driver: modbus-tcp`)

```yaml
schema: openscada/connection/v1
name: meter
driver: modbus-tcp
options: { host: 192.168.1.50, port: 502, unitId: 1, byteOrder: ABCD, timeoutMs: 1000 }
```

| Option                 | Default             | Meaning                                                                  |
| ---------------------- | ------------------- | ------------------------------------------------------------------------ |
| `host`, `port`         | – / 502             | Device or gateway                                                        |
| `unitId`               | 1                   | Modbus unit (slave) id                                                   |
| `byteOrder`            | `ABCD`              | Word/byte order of multi-register values: `ABCD`, `CDAB`, `BADC`, `DCBA` |
| `timeoutMs`, `retries` | 2000/0              | Per-request timeout; extra attempts after a timeout or CRC error         |
| `maxRegistersPerRead`  | 100                 | Largest read block (the protocol allows 125; many devices accept fewer)  |
| `maxGap`               | 4                   | Unused registers tolerated between two items merged into one read        |
| `bitWrite`             | `read-modify-write` | How bool tags on register bits are written; `mask` uses FC 0x16 (atomic) |
| `writeMultiple`        | `auto`              | `always` uses FC 0x10 even for one register (devices without FC 0x06)    |

**Tag addresses**: `holding:100` (0-based), `input:7`, `coil:5`, `discrete:5`; a bit of a register: `holding:100.3` (bool tag); a per-tag byte order: `holding:100:CDAB`; or the classic 1-based notation `40001` / `400001` (0xxxx coils, 1xxxx discrete inputs, 3xxxx input registers, 4xxxx holding registers).

**Types**: `bool`, `int16`, `uint16`, `int32`, `uint32`, `float32` (2 registers), `int64`, `float64` (4 registers); strings are not supported. `int64` beyond ±2^53 is flagged `uncertain`. Use the tag's `scaling` for engineering units. Do not give two tags the same address with different types.

**Behaviour**: neighbouring items are merged into one request; a Modbus exception (e.g. illegal address) marks only that block `bad` (`config_error` for codes 1–3); a timeout or a link error is a connection failure (tags turn `bad`, the core reconnects with backoff). Writes use FC 05 (coil), 06 or 16 (registers) and, with `bitWrite: mask`, FC 22.

## Modbus RTU (`driver: modbus-rtu`)

```yaml
driver: modbus-rtu
options:
  transport: { type: serial, path: /dev/ttyUSB0, baudRate: 19200, parity: even }
  # or RTU framing through a serial gateway:  transport: { type: tcp, host: 192.168.1.60, port: 4001 }
  unitId: 3
```

Same addresses, types and options as TCP, with CRC-16 framing, the 3.5-character silent interval and one retry by default. **Serial ports need the optional `serialport` package** (installed as an optional dependency; its native binary may be unavailable on some platforms — the driver then says so). One master per bus; run one connection per physical line.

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

- **Addresses** are NodeIds: `ns=2;s=Tank.Level`, `ns=3;i=1042`. Discover them with `openscada browse <project> <connection> [<nodeId>]`.
- **Data**: the driver **subscribes** (monitored items, publishing interval = the fastest `scan` of the connection) and the server only sends changes; unchanged values stay `good` while the session is healthy. Status codes map to quality: Good → `good`, Uncertain → `uncertain`, Bad → `bad` with a sub-quality (`config_error`, `comm_failure`, `sensor_fail`, `no_data`…). The source timestamp is used when the server provides one.
- **Writes** use the node's own data type (read once, cached); 64-bit integers are limited to safe integers.
- **Security**: a user name/password is **only offered by servers on a secured channel** (use `SignAndEncrypt`). The password is read from the environment variable named in `passwordEnv` — it never goes in a file or in the repository. The client certificate lives in `pkiDir` (default: node-opcua's per-user folder). By default the **server certificate must be trusted by hand** (copy it into the `trusted` folder of the PKI); `trustServerCertificate: true` accepts it automatically on first contact — convenient on a closed network, but it removes protection against a man-in-the-middle.
- **Not supported**: array and structure values, events/alarms & conditions, history reads, methods, redundancy.

## Isolation

`isolation: worker` (default) / `inline` can be set per connection. A worker is created when the connection connects and destroyed when it disconnects or fails; if a driver gets stuck, the core gives up on the operation after its timeout (10 s by default), then kills the worker (2 s grace). Diagnostics (requests, timeouts, CRC errors, exceptions, session state…) appear in `/api/v1/connections` under `details`.

## What was tested — and what was not

Tested automatically: the Modbus codec against published CRC examples; the Modbus TCP driver against an **independent** server implementation (`modbus-serial`); RTU framing over TCP against a scripted gateway; the OPC UA driver against a real **node-opcua server** (reads, status codes, subscriptions, writes, browse, loss and recovery, `SignAndEncrypt`/`Basic256Sha256`, user name login); both drivers through the full server, including a device disappearing and coming back; worker crash/hang handling.

**Not tested**: any real PLC, meter, drive or serial adapter; real RS-485 timing; other OPC UA servers (Siemens, Beckhoff, Kepware, Ignition…) and their certificate handling; OPC UA over very large address spaces; throughput with thousands of tags; Windows serial ports. Both drivers are therefore **experimental** until validated on real devices.
