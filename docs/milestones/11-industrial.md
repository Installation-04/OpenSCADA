# Milestone 11 — Siemens S7 and EtherNet/IP drivers (experimental)

## Delivered

- **`@openscada/driver-s7`** (`driver: s7`): S7comm over ISO-on-TCP written from scratch (TPKT/COTP, setup-communication PDU negotiation). Areas DB/M/I/Q, bit/byte/word/dword addressing, 8-byte `int64`/`float64`, S7 `STRING`. Neighbouring items are merged into blocks and packed into requests within the negotiated PDU; a refused block is retried item by item; bit writes use the BIT transport; timeouts drop the socket; diagnostics in the connections API. Runs in a worker thread like the other drivers.
- **`@openscada/driver-ethernetip`** (`driver: ethernet-ip`): CIP over EtherNet/IP encapsulation, unconnected explicit messaging. Symbolic ReadTag/WriteTag (arrays, structure members, `Program:` scope), Multiple Service Packets, optional slot routing through Unconnected Send, elementary types BOOL…LREAL and the Logix `STRING` structure, PLC type learned on first access, range check before writing, read-only bit-of-integer addresses.
- Both registered in `builtinPlugins` (so the CLI and the server image have them), marked **experimental**; `examples/plc` (validated by `validate:demo`); a CI job that installs `python-snap7` and `cpppo` and runs both drivers' integration tests.
- Docs: S7 and EtherNet/IP sections in the [drivers guide](../en/drivers.md) (FR: [guide des drivers](../fr/drivers.md)).

## Tested

| Area                                                                                                                                                   | How                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| S7 address parsing, codec (all types, STRING, range checks)                                                                                            | Vitest                                                     |
| S7 driver: write/read of every type, independent-client byte check, merged blocks, PDU 240 split, bad DB/offset isolation, PLC going away, two drivers | python-snap7 **pure-Python server and client** (18 tests)  |
| S7 request frames (read, write, bit write) compared byte for byte                                                                                      | python-snap7's own request builder                         |
| CIP symbol paths, ReadTag/WriteTag/Multiple Service/Unconnected Send frames, reply parsing, every elementary type, STRING struct, 64-bit safety        | Vitest (10 tests)                                          |
| EtherNet/IP driver: write/read, routed and direct, 25 tags in batches of 4, unknown tag isolation, value refused out of range, bit read, server gone   | **cpppo** server, values confirmed with cpppo's own client |

**Not tested**: any real Siemens PLC (S7-300/400/1200/1500, LOGO!, S7-200) or Rockwell controller (ControlLogix, CompactLogix, Micro800); PLC firmware quirks; other PUT/GET servers (Snap7 C library, PLCSIM); Logix STRING and LINT beyond 2^53 against a server (frame-level unit tests only); multi-service fallback paths against a real controller; throughput and timing; the python-snap7 server ignores the bit index of BIT writes, so bit-write correctness rests on the frame comparison alone.

## Deliberate limitations / not built

- S7: no S7CommPlus, no TLS, no timers/counters, no block upload or symbolic access, no write of multi-item atomic transactions.
- EtherNet/IP: no Forward Open (connected messaging), no implicit I/O, no UDT/structures other than STRING, no tag browsing, no MicroLogix/SLC/PLC-5, bit writes refused.
- Both are **experimental** until validated on real hardware; neither is a safety function — see the README warning.
