# Security: login, roles, write control, audit, HTTPS

> **OpenSCADA is not a functional-safety system and not an emergency stop.** Logins, roles and confirmations protect against mistakes and unauthorised use of the HMI; they never replace hard-wired safety devices, safety PLCs or an emergency stop.

## Two modes

| `auth.mode`      | Behaviour                                                                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `none` (default) | No login. On a loopback address (`127.0.0.1`, the default) the local user can do everything. On any other address the server is **read-only**: writes, acknowledgements and screen edits are refused. |
| `local`          | Login with local users (see below). Every API call and the WebSocket need a session. Permissions depend on the user's role.                                                                           |

```yaml
# openscada.yaml
server:
  host: 0.0.0.0
  port: 8443
  tls: { certFile: certs/server.crt, keyFile: certs/server.key } # see "HTTPS"
auth:
  mode: local
  usersFile: data/users.json # password hashes; keep it OUT of git (data/ is ignored by default)
  sessionIdleTimeout: 8h # sliding
  sessionMaxLifetime: 24h # absolute
  allowAnonymousRead: false # true: visitors can look (viewer) without logging in
  secureCookies: false # true when a reverse proxy terminates TLS
  allowInsecureHttp: false # NOT recommended, see below
```

**The server refuses to start** with `auth.mode: local` on a non-loopback address unless there is HTTPS (`server.tls`), or `secureCookies: true` (TLS terminated by a reverse proxy), or `allowInsecureHttp: true`: otherwise passwords and session cookies would cross the network in clear text.

## Users

> Besides local users, people can sign in with LDAP / Active Directory or OpenID Connect single sign-on: see [identity](identity.md).

Users live in `auth.usersFile` (default `data/users.json`, created with mode `0600`). Only **scrypt hashes** (N=32768, r=8, p=1, random salt) are stored, never passwords.

```bash
openscada user add    ./my-project alice --role admin        # asks for the password (hidden)
openscada user list   ./my-project
openscada user role   ./my-project alice --role engineer
openscada user passwd ./my-project alice
openscada user disable|enable|remove ./my-project alice
echo 'long passphrase here' | openscada user add ./my-project bob --role operator --password-stdin
```

- **Passwords are never accepted as command-line arguments** (they would show up in the process list and shell history). They are typed at the prompt or piped with `--password-stdin`.
- Policy: 10 to 256 characters, must not contain the user name, not a single repeated character. User names: letters, digits, `_ . @ -`, up to 64, case-insensitive.
- The CLI and a running server can both change the file; the server notices the change on the next request. The last enabled administrator cannot be removed, demoted or disabled.
- **First administrator in a container**: when `auth.mode: local` and there are no users, set `OPENSCADA_ADMIN_PASSWORD` (and optionally `OPENSCADA_ADMIN_USER`, default `admin`) once; the account is created at start-up. Without it the server starts but nobody can log in, and it says so in the log. A password that does not meet the policy is refused. Remove the variable afterwards.
- Administrators can also manage users in the WebUI (**Users**) or with `GET/POST /api/v1/users`, `PATCH/DELETE /api/v1/users/<name>`. Any user can change their own password (**Change password**, `POST /api/v1/auth/password`); that ends their other sessions.

## Roles

| Role       | Can                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| `viewer`   | Read values, alarms, alarm journal, history, screens                                                         |
| `operator` | + acknowledge alarms, write tags (a tag can require a higher role, see `writeRole`)                          |
| `engineer` | + edit and delete screens (screen editor), read storage diagnostics, write tags marked `writeRole: engineer` |
| `admin`    | + manage users, read the audit trail                                                                         |

Roles are checked **on the server** for every request, REST and WebSocket alike; the UI only hides what a user cannot do. Changing a user's role, disabling, removing or resetting the password of a user ends all their sessions immediately.

## Controlling writes

Every write goes through one server-side path: authenticated → role ≥ operator → tag exists and is `readwrite` → role ≥ the tag's `writeRole` → confirmation if the tag is critical → strict type check → range check → connection up → driver. Whatever the outcome is **audited**.

In the tag files:

```yaml
- name: Furnace/Start
  type: bool
  connection: plc1
  address: DB1.DBX0.0
  access: readwrite
  writeRole: engineer # minimum role to write it (default: operator)
  confirm: true # critical command: two-step confirmation
```

**Confirmation of critical commands** is enforced by the server, not by the browser. The first request for a `confirm: true` tag is answered `409` with `confirmRequired` and a single-use token (valid 30 s) bound to that user, tag and value. Only the same user repeating the same command with `confirmToken` executes it; a different value, another user, a replay or an expired token is refused. The WebUI asks the operator for confirmation and repeats the request; the **Command button** and **Setpoint** widgets do this for you.

## Sessions and browser protection

- Login: `POST /api/v1/auth/login` → a random 256-bit token in a cookie `openscada_session` (`__Host-openscada_session` and `Secure` over HTTPS), flags `HttpOnly; SameSite=Strict; Path=/`. The server only keeps a hash of the token. Sessions are in memory: a server restart signs everyone out.
- Sliding idle timeout and absolute lifetime (see above); logout destroys the session on the server.
- **Throttling**: failed logins are counted per (client address, user name): after 5 failures the pair is locked for 30 s, doubling up to 15 min (`429` with `Retry-After`), and a client address that fails 30 times in 10 min is blocked for the rest of the window. A wrong user name and a wrong password get the same answer and the same timing.
- **Cross-site requests**: state-changing requests and WebSocket upgrades carrying an `Origin` header from another host are refused (`403`), on top of `SameSite=Strict`.
- WebSockets are authenticated when they open, re-checked when the session ends, and obey the same permissions for acknowledgements and writes. API responses are sent with `Cache-Control: no-store`.
- Unauthenticated callers (mode `local`) can only reach `/healthz`, a minimal `/readyz`, the login endpoints and the static WebUI files.

## Audit trail

Recorded in the database (table `audit`, SQLite storage) or, without a `storage` section, in a bounded in-memory list: logins, failed logins, logouts, password changes, writes (value and result), refused writes, confirmation requests, alarm acknowledgements, screen saves and deletions, user changes, permission denials. Each entry has time, user, client address, action, target, result, short detail. **Passwords, tokens and hashes are never recorded.**

- Read it (administrators) in the WebUI (**Audit**), with `GET /api/v1/audit?from=&to=&user=&action=&limit=` or as CSV with `format=csv` (cells that could execute as spreadsheet formulas are neutralised).
- Retention: `storage.retention.audit` (default `730d`, `0` = forever).
- If the audit write fails (database down), the action still happens and the error is logged; it is not silent but it is not fail-closed.
- It is not tamper-proof: whoever controls the database file can edit it. Ship it to a write-once system if you need that.

## HTTPS

```yaml
server:
  tls: { certFile: certs/server.crt, keyFile: certs/server.key } # PEM, relative to the project or absolute
```

TLS 1.2 or newer, `Strict-Transport-Security` is sent. For a test certificate:

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=scada.local" \
  -addext "subjectAltName=DNS:scada.local,IP:192.168.1.10" \
  -keyout certs/server.key -out certs/server.crt
```

Keep the key outside git (add `certs/` to `.gitignore`). For production use a certificate from your internal CA or a public one. The server does not renew certificates: restart it after replacing the files.

**Behind a reverse proxy** (nginx, Traefik, Caddy…): let the proxy terminate TLS, set `auth.secureCookies: true` and `server.trustProxy` (`true`, or the proxy's address/CIDR) so that audit entries and login throttling use the real client address and the `Origin` check uses `X-Forwarded-Host`. Make sure the proxy overwrites, not appends to, `X-Forwarded-For` and forwards WebSocket upgrades. Without `trustProxy` those headers are ignored, so a client cannot forge its address. Leave `trustProxy` off when clients connect directly.

## Tested, and not tested

Tested automatically: password hashing and policy; users file (corruption, concurrent edits, last administrator); sessions (idle, absolute lifetime, revocation); throttling; confirmation tokens (single use, bound, expiry, other user); every role against every endpoint, REST and WebSocket; unauthenticated access to every route; cross-origin refusal; cookie flags (plain HTTP and over a real HTTPS server with a self-signed certificate); startup refusals; bootstrap; audit content (no secrets) and persistence; reverse-proxy headers; the browser flows in Chromium (login, sign out, viewer/operator/engineer/admin screens, confirmation dialog, user management, audit, forced sign-out).

**Not tested / not provided**: a penetration test or an independent security review; Active Directory and the commercial single sign-on providers (see [identity](identity.md) for what was tested); two-factor authentication; two-person confirmation; per-tag-group or per-screen permissions (roles are global; only tags have a `writeRole`); password expiry and history; account lockout shared across several server instances; the browsers other than Chromium; HTTPS with a certificate chain from a real CA; clustered deployments. Argon2id (the original plan) was replaced by scrypt, which ships with Node.js and needs no native module.

## Reporting a vulnerability

See [SECURITY.md](../../SECURITY.md).
