# Milestone 12 — Identity (LDAP, OpenID Connect), alarm notifications, Prometheus metrics

## Delivered

- **Plugin API (still v1, additive)**: a new `auth` plugin kind (`host.registerAuthProvider`: password providers and redirect providers, `AuthIdentity` with groups — plugins never choose roles), `IntegrationContext.alarms.onEvent` (alarm events for integrations) and `IntegrationContext.projectDir`. The server maps groups to roles (`mapRole`).
- **`auth.providers`** in the project (schema-validated, provider options checked per type with the file and line): `roleMap` (group → role, highest wins) and `defaultRole`. External users are `<provider>:<name>`; local names are never shadowed; a directory outage answers `503` and leaves local logins alone; throttling and audit apply. New routes `GET /api/v1/auth/providers`, `GET /api/v1/auth/oidc/:name/login|callback`; login page buttons (EN/FR).
- **`@openscada/auth-ldap`** (`ldapts`, MIT): search with a service account then bind as the user, RFC 4515 escaping, empty-password and ambiguous-filter refusals, `memberOf` or group search, `ldaps://` / StartTLS with a CA file, password from `bindPasswordEnv`.
- **`@openscada/auth-oidc`** (`jose`, MIT): discovery, authorization code + PKCE S256, `state`/`nonce`, ID-token verification (JWKS, asymmetric algorithms only, issuer/audience/expiry/nonce/subject), optional userinfo, claim paths, client secret from the environment (Basic or POST as the provider announces).
- **`@openscada/integration-notify`** (`nodemailer`, MIT-0): `notify-webhook` (JSON/Slack/Teams/Discord/text, HMAC signature), `notify-smtp` (STARTTLS/TLS, private CA), `notify-telegram`; routing by event, priority, group and **escalation target**; flood protection, ordered retries with backoff, bounded queue, permanent-failure detection, counters in the integrations API.
- **Prometheus** `GET /metrics` (`server.metrics`, off by default, bearer token from the environment or loopback-without-auth only).
- Examples `examples/identity` and `examples/notifications` (both validated by `validate:demo`), CI job "LDAP, OpenID Connect, notifications and metrics (real servers)", docs [identity](../en/identity.md), [notifications](../en/notifications.md) (FR: [identité](../fr/identite.md), [notifications](../fr/notifications.md)), wiki pages.

## Tested

| Area                                                                                                                                                    | How                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| LDAP provider (16 tests): both group sources, wrong/empty/injected input, ambiguous filter, bad service account, `ldaps://`, StartTLS, CA checks        | **real OpenLDAP** (osixia/openldap 1.5.0, memberOf overlay, restrictive ACLs), local run and CI |
| OIDC provider (6 tests): browser login through the HTML form, groups mapper, userinfo, wrong password, PKCE mismatch, wrong secret, bad redirect URI    | **real Keycloak 26.0** (realm import), local run and CI                                         |
| OIDC attacks (21 tests): wrong nonce/audience/issuer/expiry/key, HS256 and `alg: none` forgeries, replayed code, PKCE, secret methods, claims           | in-process OpenID provider (Vitest)                                                             |
| Identity through the server (24 tests): roles, `corp:`/`sso:` names, shadowing, audit, throttling, outage, login CSRF, replay, no-access, config errors | real OpenLDAP + in-process OpenID provider + the full server                                    |
| Notification routing, retries, flood, queue (12 tests)                                                                                                  | Vitest, controlled clock                                                                        |
| Webhook, Telegram, SMTP (15 tests)                                                                                                                      | local HTTP servers; **`smtp-server`** (independent SMTP), TLS with `openssl`-made CA            |
| Alarm → escalation → three integrations through a running server; `/metrics` (8 tests)                                                                  | full server; **`promtool check metrics`** (Prometheus image)                                    |

Totals on this machine: 491 Vitest tests pass with the real LDAP, Keycloak, python-snap7 and cpppo servers and promtool (27 more need PostgreSQL, TimescaleDB, InfluxDB or Mosquitto and ran at milestone 10/9); 443 pass with none of the external servers; 15 Playwright tests pass.

**Not tested**: Active Directory itself (nested groups, referrals, `sAMAccountName` in practice), Microsoft Entra ID, Okta, Google, other OpenID providers, SAML, RADIUS, LDAP client certificates and failover; real mail providers (OAuth2, DKIM), the real Telegram/Slack/Teams/Discord services (documented request shapes only; Teams Workflows webhooks need an Adaptive Card), SMS, push; delivery across a restart (the queue is in memory); a real Prometheus server over time; the provider login buttons in a real browser (page logic type-checked, not driven by E2E); high alarm rates.

## Deliberate limitations / not built

- No SAML, no RADIUS, no two-factor authentication, no per-screen permissions (roles stay global).
- No end of the provider's session at logout, no refresh tokens: an OpenSCADA session lives by its own idle/absolute timeouts, and a role change applies at the next login.
- Notification queues are not persisted; no SMS or voice channels; no acknowledgement from a chat message.
- Not built from the "remaining integrations" list (kept for later): Node-RED, Kafka, cloud services, Grafana data source, bidirectional SQL tables, MySQL/MariaDB/MSSQL/Oracle storage.
