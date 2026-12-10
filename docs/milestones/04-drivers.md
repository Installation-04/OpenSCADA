# Milestone 4 — OPC UA and Modbus drivers, worker isolation

## Delivered

- **Worker-thread isolation** (core): `WorkerDriver` runs any driver in its own worker (one per connection, 512 MiB heap limit). Created on connect, killed on disconnect/failure; crash, out-of-memory and endless loops are contained, subscription errors cross the boundary, capabilities (`subscribe`, `browse`) are announced by the real driver, logs and diagnostics are forwarded. Per connection: `isolation: worker | inline`; drivers declare `workerEntry` and `defaultIsolation`.
- **Options validation**: each driver's `optionsSchema` is now enforced on the connection `options` (file, line, option named).
- **Plugin API additions (still v1, backward compatible)**: `SubscribeOptions.onError`, `DriverFactory.workerEntry`, `DriverFactory.defaultIsolation`.
- **`@openscada/driver-modbus`**: Modbus TCP and Modbus RTU (serial via the optional `serialport` package, or RTU framing over TCP for serial gateways). Merged block reads, byte/word orders, register bits, 16/32/64-bit integers and floats, exception handling per block, retries on timeout/CRC, atomic bit writes (FC 22) or read-modify-write, diagnostics.
- **`@openscada/driver-opcua`**: OPC UA client on node-opcua. Subscriptions (monitored items), polling fallback, status code → quality mapping, source timestamps, typed writes, browsing, `None`/`Sign`/`SignAndEncrypt` with Basic256Sha256 and other policies, anonymous or user name login with the password taken from an environment variable, client PKI folder, optional automatic trust of the server certificate (off by default).
- **Core fix found by the integration tests**: subscription-based tags used to turn `stale` when their value did not change (servers only send changes). The runner now confirms freshness while a subscription is healthy.
- **CLI**: `openscada browse <project> <connection> [<node>]` lists what a device exposes (OPC UA address space) so node ids can be copied into tags.
- **Example**: `examples/field-devices` (disabled connections, commented templates), validated in CI.
- **Docs**: [drivers guide](../en/drivers.md) (FR: [drivers](../fr/drivers.md)); the driver-writing guide covers isolation, options and push drivers.

## Tested

| Area                                                                                                               | How                                                        |
| ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| Modbus codec: CRC against published frames, all byte orders, ranges, address syntax                                | Vitest                                                     |
| Modbus TCP: reads/writes of every type, merged blocks, exceptions, link loss and reconnect, timeout, dead port     | Vitest against an **independent** server (`modbus-serial`) |
| Modbus RTU framing: Wikipedia example frames, CRC retry, exception frames, mask write, missing serial port         | Vitest against a scripted gateway                          |
| OPC UA: reads, status codes, subscriptions (change-only), refused items, writes, browse, loss/recovery             | Vitest against a real node-opcua server                    |
| OPC UA security: `SignAndEncrypt`/`Basic256Sha256`, user name login, wrong/missing password, anonymous refused     | Vitest against a real node-opcua server                    |
| Worker isolation: round trip, subscriptions, crash recovery, endless loop killed while the server stays responsive | Vitest                                                     |
| Both drivers through the full server (writes, device lost and back, no false "stale")                              | Vitest                                                     |
| Driver option validation with line numbers; `openscada browse`                                                     | Vitest                                                     |

**Not tested**: any real device (PLC, meter, drive, serial adapter); real RS-485 timing and Windows serial ports; other OPC UA servers (Siemens, Beckhoff, Kepware, Ignition…) and their certificate workflows; large address spaces and thousands of tags; OPC UA reconnection when only part of the network path fails. **Both drivers are experimental.**

## Deliberate limitations

- Modbus: no strings, no Modbus ASCII, no FC 15 (multiple coils) or FC 23; one master per serial line; two tags must not share an address with different types.
- OPC UA: scalar values only (no arrays/structures), no events or historical access, no methods, no redundancy; certificate trust is manual by default.
- Worker isolation costs one thread per connection and a message hop per read (negligible at SCADA rates, not measured under load).
- A tag whose address the driver rejects is flagged `bad`/`config_error` and the reason is shown in the connection diagnostics, but `openscada validate` cannot check addresses without a device yet.
- Single-branch workflow (one growing PR, one commit per milestone).
