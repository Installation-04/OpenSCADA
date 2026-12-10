# Milestone 2 — complete tag model, calculated tags, alarms

## Delivered

- **Tags**: linear scaling (raw → engineering, inverse on write), deadband (absolute and percentage of range), `prev` value tracking, calculated tags.
- **Expression language** (`expression.ts`): hand-written parser and interpreter (no `eval`), tag references in braces, arithmetic/comparison/logic/conditional, built-in functions, `prev()`/`isbad()`, plugin functions (`registerFunction`), quality propagation, compile-time checks (syntax, arity, unknown functions) and cycle detection.
- **CSV import**: generic profile and a Studio 5000 profile (**experimental**), RFC 4180 parser, `openscada import-tags`.
- **Alarms**: limit, state, deviation, rate, quality and expression alarms; hysteresis; on/off delays; ISA-18.2-inspired states; acknowledge required or not; first-out per group; escalation events; priorities; journal interface with an in-memory implementation; CSV export with formula-injection protection.
- **Server**: alarm REST endpoints and WebSocket messages; tag info flags calculated tags and reports scaled tags as `float64`; acknowledgement refused on non-loopback binds (as writes).
- **WebUI**: alarm table widget (priority shown by colour, shape and text; acknowledge, acknowledge all, CSV export link), alarm counters in the header, alarm badge and border on value widgets, FR/EN strings.
- **Demo**: scaled conveyor speed, calculated tags, five alarms in three groups.
- **Config validation**: expressions, calculated-tag cycles, scaling/deadband consistency, alarm parameters per type, unknown tags in alarms and in screens (including trend `tags`).
- CI: fixed Windows line endings (`.gitattributes`).

## Tested

| Area                                                                                     | How                                      |
| ---------------------------------------------------------------------------------------- | ---------------------------------------- |
| Expression parser/evaluator (precedence, quality, errors, safety)                        | Vitest, 25 cases                         |
| Alarm state machine, delays, hysteresis, first-out, escalation, journal, CSV             | Vitest with fake timers, 22 cases        |
| Scaling, deadband, calculated tags, alarms through the runtime; config validation        | Vitest, 9 cases                          |
| CSV parsing and import profiles                                                          | Vitest, incl. synthetic Studio 5000 file |
| Alarm REST/WebSocket on a real server                                                    | Vitest, 6 cases                          |
| Alarm UI end to end (activate → badge → acknowledge → clear; return before ack) and demo | Playwright/Chromium, 6 tests total       |

**Not tested**: the Studio 5000 importer on a real export; any real PLC; load with thousands of tags/alarms; other browsers.

## Deliberate limitations

- The alarm journal and alarm state are **in memory**: lost at restart (SQL storage: milestone 3). Active alarms are re-evaluated from live values at start-up.
- No shelving/suppression, no alarm classes, no operator comments on activation yet.
- Escalation emits events only; notifications are milestone 12.
- Acknowledgement is anonymous (`anonymous@ip`) until authentication exists (milestone 6).
- Internal tags are not persisted yet.
- Still single-branch workflow (one growing PR, one commit per milestone).
