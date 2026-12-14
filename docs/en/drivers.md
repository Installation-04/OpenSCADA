# Drivers: Modbus, OPC UA, Siemens S7, EtherNet/IP, IEC 104, BACnet/IP, Mitsubishi MC and Omron FINS

All drivers run **in their own worker thread** by default (`isolation: worker`), so a crash or a blocked driver cannot take the server down. A project template with commented examples is in [`examples/field-devices`](../../examples/field-devices). Options are validated at start-up (`openscada validate`) with the file, line and option named.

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

## Siemens S7 (`driver: s7`) — experimental

```yaml
schema: openscada/connection/v1
name: s7
driver: s7
options: { host: 192.168.0.10, rack: 0, slot: 1 }
```

| Option           | Default | Meaning                                                                   |
| ---------------- | ------- | ------------------------------------------------------------------------- |
| `host`, `port`   | – / 102 | PLC (ISO-on-TCP)                                                          |
| `rack`, `slot`   | 0 / 1   | CPU location (S7-300: slot 2; S7-1200/1500: rack 0, slot 1)               |
| `connectionType` | `PG`    | `PG`, `OP` or `basic`                                                     |
| `timeoutMs`      | 2000    | Per-request timeout (the socket is dropped on timeout)                    |
| `pduSize`        | 480     | Requested PDU size (240–960); the PLC may negotiate less                  |
| `maxGap`         | 8       | Unused bytes tolerated between two items of one area merged into one read |

**Addresses**: `DB1.DBX0.3` (bit), `DB1.DBB4`, `DB1.DBW6`, `DB1.DBD8`; merkers `M0.0`, `MB1`, `MW2`, `MD4`; inputs `I…` and outputs `Q…` the same way; a string: `DB1.DBB10:string[20]` (S7 STRING, Latin-1). **Types**: `bool`, `int16`/`uint16`, `int32`/`uint32`, `float32`, `int64`/`float64` (8 bytes), `string`; big-endian. `int64` beyond ±2^53 is `uncertain`.

**PLC requirements**: S7-1200/1500 need _PUT/GET communication allowed_ and the data block set to **non-optimized** (standard) access. The driver speaks classic S7comm (the "PUT/GET" interface); **S7CommPlus and TLS-secured S7 connections are not supported**. Neighbouring items are merged into blocks and packed within the negotiated PDU; a refused block is retried item by item so one bad address only marks that tag `config_error`.

## Rockwell / Allen-Bradley Logix (`driver: ethernet-ip`) — experimental

```yaml
schema: openscada/connection/v1
name: logix
driver: ethernet-ip
options: { host: 192.168.0.20, slot: 0 } # route: false for Micro800
```

| Option         | Default   | Meaning                                                                   |
| -------------- | --------- | ------------------------------------------------------------------------- |
| `host`, `port` | – / 44818 | Controller or Ethernet module                                             |
| `slot`         | 0         | CPU slot in the chassis (routed through Unconnected Send)                 |
| `route`        | `true`    | `false` talks to the device directly (Micro800, some CompactLogix setups) |
| `timeoutMs`    | 2000      | Per-request timeout                                                       |
| `maxBatch`     | 10        | Most tags in one Multiple Service Packet                                  |

**Addresses**: symbolic tag names as in the PLC: `Line_Speed`, `Counts[3]`, `Prog:Main.Pump.Run`, `Recipe.Steps[2].Time`; the bit of an integer tag: `Status.5` (**read-only**). **Types**: `bool`, `int16`/`uint16`, `int32`/`uint32`, `float32`, `int64`/`float64` (LINT/LREAL), `string` (Logix STRING). The PLC's own type is used and learned on first access; a value that does not fit the PLC type is refused before it is sent. Tags are read with unconnected explicit messaging (ReadTag/WriteTag), batched into Multiple Service Packets.

**Not supported**: connected messaging / Forward Open, implicit I/O, user-defined structures and UDTs (other than STRING), tag browsing, MicroLogix/SLC/PLC-5 (PCCC).

**Tested** only against software servers — python-snap7 (S7) and cpppo (EtherNet/IP) — plus byte-for-byte frame comparison with python-snap7's request builder; **no real Siemens or Rockwell hardware**. See [milestone 11](../milestones/11-industrial.md).

## DNP3 master (`driver: dnp3`) — experimental

```yaml
schema: openscada/connection/v1
name: rtu
driver: dnp3
options: { host: 192.168.1.50, masterAddress: 1, outstationAddress: 10 }
```

| Option                | Default   | Meaning                                                                                                               |
| --------------------- | --------- | --------------------------------------------------------------------------------------------------------------------- |
| `host`, `port`        | – / 20000 | The outstation, over TCP                                                                                              |
| `masterAddress`       | 1         | Our link-layer address                                                                                                |
| `outstationAddress`   | 10        | The device's link-layer address                                                                                       |
| `eventPollMs`         | 1000      | Event poll (classes 1, 2, 3); 0 = off                                                                                 |
| `integrityPeriodS`    | 60        | Integrity poll (classes 1, 2, 3, 0); 0 = at connect only                                                              |
| `disableUnsolicited`  | true      | Stop unsolicited reports at connect (polling is used instead); unsolicited responses are still accepted and confirmed |
| `selectBeforeOperate` | false     | Select then operate instead of direct operate                                                                         |
| `timeoutMs`           | 5000      | Response timeout                                                                                                      |

**Addresses**: `BI3` (binary input), `DBI2` (double-bit input), `BO4` (binary output status), `AI5` (analog input), `AO1` (analog output status), `CT0` (counter), `FCT0` (frozen counter). **Reads** are served from a cache fed by the integrity and event polls, so a tag read costs no traffic and event timestamps are kept. **Writes**: `BO` → CROB latch on/off; `AO` → analog output block (int16/uint16 → 16-bit, int32/uint32 → 32-bit, float32, float64); the outstation's command status (not supported, local mode, not authorised…) is returned as the error. **Quality** comes from the point flags: _comm lost_ → `bad/comm_failure`, not online → `bad/sensor_fail`, _restart_ → `stale`, forced values → `uncertain`, over-range → `uncertain/out_of_range`. The DEVICE_RESTART IIN bit is cleared automatically; an event-buffer overflow triggers an integrity poll. Multi-fragment responses are reassembled.

**Not supported**: serial and UDP transports, **secure authentication (SA v5 / v6)**, TLS, file transfer, time synchronisation, freeze commands, cold/warm restart, data-set and configuration objects, outstation role, link-layer confirmed frames from the master. A device that requires SA or TLS cannot be used.

**Tested** against the driver's own in-process outstation only: CRC-16/DNP (published check value), IEEE 1815 frame layout for an integrity poll cross-checked with the independent `opendnp3` stack's frames, link/transport/application codecs, polls, events, unsolicited responses, multi-fragment responses, direct and select-before-operate commands, command-status errors, link loss and recovery. **No independent DNP3 outstation could be run** (the Python `opendnp3` binding blocks on its pipe API in this environment) and **no real device**: vendor quirks (object variations, event classes, IIN handling) are unverified. This is the weakest evidence among the drivers.

## BACnet/IP (`driver: bacnet-ip`) — experimental

```yaml
schema: openscada/connection/v1
name: bms
driver: bacnet-ip
options: { host: 192.168.1.50, deviceInstance: 1234 }
```

| Option                 | Default   | Meaning                                                                                                  |
| ---------------------- | --------- | -------------------------------------------------------------------------------------------------------- |
| `host`, `port`         | – / 47808 | The device (one connection = one device, addressed by IP)                                                |
| `deviceInstance`       | –         | Expected device instance, checked on connect (a mismatch is a connection error)                          |
| `localPort`            | 0         | Local UDP port; set 47808 for devices that only answer to that port                                      |
| `timeoutMs`, `retries` | 3000 / 1  | APDU timeout and retries                                                                                 |
| `maxObjects`           | 20        | Most objects in one ReadPropertyMultiple request                                                         |
| `readMultiple`         | `auto`    | `auto` falls back to ReadProperty if the device rejects ReadPropertyMultiple; `never`; `always`          |
| `writePriority`        | –         | Priority (1–16) sent with writes; without it the device applies its default (16 for commandable objects) |

**Addresses**: `AV2`, `BV3`, `MSV4`, or the long form `analog-input,1`; a property other than `present-value` after a dot (`AV2.description`, `AI1.units`, `AV2.p117` by number); a write priority after `@` (`AO5@10`). **Objects**: AI, AO, AV, BI, BO, BV, MSI, MSO, MSV, accumulator, pulse converter, integer, positive integer, large analog, character string, device. **Writes**: AI/AO/AV/LAV → REAL (DOUBLE for LAV), binary → 0/1 or boolean, multistate/positive integer → unsigned (≥ 1), integer → signed, text properties → string. **Quality**: the object's `status-flags` are read with the value: _fault_ → `bad/sensor_fail`, _out of service_ or _overridden_ → `uncertain`; an object or property the device does not have → `bad/config_error`. Neighbouring objects are read with ReadPropertyMultiple (the request is halved when the device aborts for size).

**Not supported**: segmentation (responses larger than one APDU), **COV subscriptions** (values are polled), Who-Is/I-Am discovery and routing through BACnet routers, BBMD/foreign devices, BACnet/SC and MS/TP, alarms and events (acknowledgement, event notification), trend logs, schedules, priority-array reads and relinquish (writing null), constructed values (date-time, arrays) other than as a placeholder. A device that is not on the same IP network must be reachable by unicast.

**Tested** against **bacpypes3** (an independent BACnet stack) playing a device with analog, binary, multistate, integer and text objects: ReadPropertyMultiple, ReadProperty, WriteProperty, status flags, unknown objects and properties, 60 objects in a few requests, device loss and recovery — plus unit tests on the encoding (tags, requests and acknowledgements) and scripted peers for abort, reject, stray datagrams and retries. **No real BACnet controller**: vendor quirks (the wildcard device instance, ReadPropertyMultiple limits, segmentation, write-priority behaviour) are unverified.

## Omron FINS (`driver: omron-fins`) — experimental

```yaml
schema: openscada/connection/v1
name: plc
driver: omron-fins
options: { host: 192.168.250.1, transport: udp, destNode: 1, sourceNode: 20 }
```

| Option                    | Default     | Meaning                                                                                               |
| ------------------------- | ----------- | ----------------------------------------------------------------------------------------------------- |
| `host`, `port`            | – / 9600    | PLC Ethernet port or unit                                                                             |
| `transport`               | `udp`       | `udp` (FINS/UDP) or `tcp` (FINS/TCP: the PLC hands out the node numbers)                              |
| `destNode`, `sourceNode`  | see →       | UDP: PLC node (defaults to the last byte of its IP) and our node (set it to the node the PLC expects) |
| `destNetwork`, `destUnit` | 0 / 0       | Network and unit of the destination                                                                   |
| `timeoutMs`, `retries`    | 2000 / 1    | Per-attempt timeout; retries only apply to UDP                                                        |
| `wordOrder`               | `low-first` | 32/64-bit values: low word at the lower address (Omron default) or `high-first`                       |
| `maxGap`                  | 8           | Words left unused between two tags still read in one request                                          |

**Addresses**: `D100` (DM), `CIO10`, `W5` (WR), `H1` (HR), `A100` (AR), `T3` / `C3` (timer / counter present value), `E0_100` (extended memory bank 0–F); one bit of a word: `CIO10.05`, `D100.3` (bits 0–15, **readable and writable**: reads fetch the word, writes use the bit area); a string: `D200:s20`. **Types**: `bool`, `int16`/`uint16`, `int32`/`uint32`, `float32`, `int64`/`float64`, `string`. Neighbouring tags are merged into one read (at most 960 words per request); when a merged read fails on one wrong address the tags are retried one by one so only the bad one is `config_error`.

**Not supported**: bit-forced areas, timer/counter completion flags, multiple memory area read, controller data/status, run/stop, clock, file memory, FINS gateway routing across several networks beyond the destination network/node/unit fields. Writes depend on the PLC mode and protected areas (end code 0x21xx).

**Tested** against **our own** FINS responder (UDP and FINS/TCP) only — no independent open source FINS server exists — plus a **byte-for-byte comparison of the request frames with the independent `fins` Python client's** frame builder and that client reading and writing through both transports against our responder. **No real Omron PLC**: area sizes, counter addressing, node-number conventions and end codes of a given CPU/Ethernet unit are unverified.

## Mitsubishi MELSEC — MC protocol / SLMP (`driver: mitsubishi-mc`) — experimental

```yaml
schema: openscada/connection/v1
name: plc
driver: mitsubishi-mc
options: { host: 192.168.0.10, port: 5007, series: q }
```

| Option                      | Default   | Meaning                                                           |
| --------------------------- | --------- | ----------------------------------------------------------------- |
| `host`, `port`              | – / 5007  | The port is the one chosen in the PLC's Ethernet "open settings"  |
| `series`                    | `q`       | `q`: Q/L/iQ-F style (3-byte device numbers); `iqr`: iQ-R (4-byte) |
| `networkNo`, `pcNo`         | 0 / 255   | Network and PC number of the 3E header (0 / 0xFF = the local PLC) |
| `moduleIo`, `moduleStation` | 0x3FF / 0 | Destination module I/O number and station                         |
| `monitoringTimer`           | 4         | PLC-side timeout, units of 250 ms                                 |
| `timeoutMs`                 | 2000      | Per-request timeout on our side                                   |
| `maxGap`                    | 8         | Words left unused between two tags still read in one request      |

**Addresses**: `D100`, `M10`, `Y0`; devices numbered in hexadecimal are written in hex (`X1F`, `W1A0`, `B20`, `ZR10`); the bit of a word, **read-only**: `D100.3` (0–F); a string: `D200:s20` (20 characters in 10 words). **Devices**: SM, SD, X, Y, M, L, F, V, B, D, W, TS/TC/TN, SS/SC/SN, CS/CC/CN, SB, SW, DX, DY, R, ZR. **Types**: `bool`, `int16`/`uint16`, `int32`/`uint32`, `float32`, `int64`/`float64`, `string`; multi-word values are little-endian, low word first, as the PLC stores them. Neighbouring tags are merged into one batch read (at most 960 words or 3584 bits per request); when a batch fails because of one wrong address, the tags are retried one by one so only the bad one is `config_error`.

**Not supported**: ASCII frames, UDP, the 4E frame, random read/write, monitoring registration, buffer memory and intelligent module access, remote run/stop, label (symbolic) access, 1E/QnA-compatible frames, iQ-F devices' special `series`. On the PLC side the Ethernet port (or module) must be configured for **MC protocol, binary code, TCP**, with writes allowed if you need them.

**Tested** against **our own** MC responder only — there is no independent open source MC server to test against — plus a **byte-for-byte comparison of every request frame (Q and iQ-R) with the independent `pymcprotocol` client**, and the same client talking to our responder. **No real MELSEC PLC**: device ranges, CPU-specific end codes and the behaviour of a given Ethernet module are unverified.

## IEC 60870-5-104 (`driver: iec104`) — experimental

```yaml
schema: openscada/connection/v1
name: rtu
driver: iec104
options: { host: 192.168.0.30, commonAddresses: [1] }
```

| Option                                  | Default                 | Meaning                                         |
| --------------------------------------- | ----------------------- | ----------------------------------------------- |
| `host`, `port`                          | – / 2404                | Outstation                                      |
| `commonAddresses`                       | `[1]`                   | Common addresses (CA) interrogated              |
| `originator`                            | 0                       | Originator address                              |
| `t0Ms`/`t1Ms`/`t2Ms`/`t3Ms`             | 30000/15000/10000/20000 | Standard IEC 104 timers                         |
| `k`, `w`                                | 12 / 8                  | Unacknowledged I-frames window / ack threshold  |
| `interrogation`, `interrogationPeriodS` | true / 600              | General interrogation on connect, then periodic |
| `selectBeforeOperate`                   | false                   | Send a select, then an execute, for commands    |
| `timeTags`                              | `utc`                   | Interpret CP56Time2a as `utc` or `local`        |

**Addresses**: `IOA[@CA][>COMMAND_IOA][:sc|dc|na|nb|nc]`, e.g. `100`, `200@2`, `100>400:sc`. Reads come from a cache fed by interrogation and spontaneous/cyclic data (push, via `subscribe`). **Monitoring types**: M_SP, M_DP, M_ST, M_BO, M_ME_NA/NB/NC, M_IT with and without CP24/CP56 time tags. **Commands**: C_SC, C_DC, C_SE_NA/NB/NC (activation, then confirmation; optional select-before-operate). **Quality**: invalid → `bad/sensor_fail`, not topical → `stale`, overflow → `uncertain/out_of_range`, substituted/blocked → `uncertain`.

**Not supported**: file transfer, parameter commands, clock synchronisation, redundant groups, TLS (IEC 62351).

**Tested** against the independent **lib60870-C** library (through the `c104` Python bindings): interrogation, spontaneous data, time tags, commands (success, refusal, select-and-execute), link loss and recovery, plus unit tests on frames. Counters (M_IT) are covered by unit tests only. **No real RTU or gateway.**

## What was tested — and what was not

Tested automatically: the Modbus codec against published CRC examples; the Modbus TCP driver against an **independent** server implementation (`modbus-serial`); RTU framing over TCP against a scripted gateway; the OPC UA driver against a real **node-opcua server** (reads, status codes, subscriptions, writes, browse, loss and recovery, `SignAndEncrypt`/`Basic256Sha256`, user name login); both drivers through the full server, including a device disappearing and coming back; worker crash/hang handling.

**Not tested**: any real PLC, meter, drive or serial adapter; real RS-485 timing; other OPC UA servers (Siemens, Beckhoff, Kepware, Ignition…) and their certificate handling; OPC UA over very large address spaces; throughput with thousands of tags; Windows serial ports. Both drivers are therefore **experimental** until validated on real devices.
