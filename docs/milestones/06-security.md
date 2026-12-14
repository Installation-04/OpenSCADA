# Milestone 6 — Authentication, roles, audit, HTTPS

## Delivered

- **Local login** (`auth.mode: local`): users in `data/users.json` (mode 0600, git-ignored), passwords hashed with **scrypt** (N=32768, r=8, p=1), password policy, in-memory sessions (256-bit random token, only its SHA-256 kept, sliding idle + absolute lifetime), cookie `HttpOnly; SameSite=Strict` (`__Host-` + `Secure` over TLS), login throttling per IP and per user, Origin check on state-changing requests and WebSocket upgrades.
- **Roles** viewer < operator < engineer < admin, enforced server-side on REST and WebSocket; per-tag `writeRole`; server-enforced **two-step confirmation** (single-use 30 s token bound to user, tag and value) for tags with `confirm: true`.
- **Audit trail** (SQLite table `audit`, migration 2, retention `storage.retention.audit`, default 730 days; in-memory fallback), CSV export with formula neutralisation, admin-only.
- **HTTPS** (`server.tls`, TLS ≥ 1.2, HSTS), `server.trustProxy`, startup refusal of `local` login over clear HTTP off loopback.
- **CLI** `openscada user add|list|passwd|role|disable|enable|remove`; first admin via `OPENSCADA_ADMIN_PASSWORD`. Passwords never go through argv or config files.
- **Web**: login page, user menu, password change, users and audit pages, Command button and Setpoint widgets, Edit only for engineers.
- **Docs**: [security guide](../en/security.md) (FR: [sécurité](../fr/securite.md)).

## Tested

| Area                                                                                                                        | How                                    |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Hashing, policy, user store, sessions, limiter, confirmation tokens, audit CSV                                              | Vitest (core)                          |
| Audit storage and pruning                                                                                                   | Vitest (storage)                       |
| Login/logout, 401/403 per role, Origin check, WebSocket refusal, confirmation flow, throttling, audit, HTTPS, reverse proxy | Vitest through a real server (openssl) |
| `openscada user` commands                                                                                                   | Vitest on the built CLI                |
| Login, role-restricted UI, confirmation dialog, setpoint write, audit page in Chromium                                      | Playwright (6 new tests)               |

**Not tested**: real PLCs/hardware, independent penetration test, SSO (LDAP/OIDC, milestone 12), two-factor, two-person confirmation, per-tag-group or per-screen permissions, password expiry/history, lockout shared across instances, browsers other than Chromium, HTTPS with a real CA chain, clusters.

## Deliberate limitations

- scrypt instead of the planned Argon2id: built into Node, no native module. Documented deviation.
- Sessions live in memory and are lost on restart.
- The audit trail is not tamper-proof and not fail-closed.
- Login is off by default; with it off, writes are only allowed on loopback.
- This is not a functional-safety system and not an emergency stop.
