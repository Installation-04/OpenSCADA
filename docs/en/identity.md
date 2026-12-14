# Identity: LDAP, Active Directory and single sign-on (OpenID Connect)

Local users (see [security](security.md)) always work. In addition, `auth.providers` lets people sign in with a **company directory** (LDAP / Active Directory) or a **single sign-on provider** (Keycloak, Microsoft Entra ID, Okta, Google…). OpenSCADA never stores their passwords and never picks their role by itself: **you map directory groups to roles**.

A ready-to-adapt project is in [`examples/identity`](../../examples/identity). Keep every secret in an environment variable (`bindPasswordEnv`, `clientSecretEnv`): there is no password field in the configuration.

```yaml
auth:
  mode: local # providers need mode: local (HTTPS is required as for any password login)
  providers:
    - name: corp
      type: ldap
      options:
        {
          url: 'ldaps://ldap.example.com:636',
          baseDn: 'ou=people,dc=example,dc=com',
          bindDn: 'uid=scada-reader,ou=services,dc=example,dc=com',
          bindPasswordEnv: LDAP_BIND_PASSWORD,
        }
      roleMap: { admin: [scada-admins], operator: [scada-operators], viewer: [scada-viewers] }
    - name: sso
      type: oidc
      label: Company SSO
      options:
        {
          issuer: 'https://sso.example.com/realms/plant',
          clientId: openscada,
          clientSecretEnv: OIDC_CLIENT_SECRET,
        }
      roleMap: { admin: [scada-admins], operator: [scada-operators] }
```

## How accounts and roles work

- **Names**: a directory user appears as `<provider>:<name>` (e.g. `corp:bob`) in sessions, the alarm journal and the audit trail, so it can never be confused with a local account.
- **Role** = the highest role whose group list matches one of the user's groups (case-insensitive, exact match; a group name or its full DN for LDAP). No match: the login is refused (`403`, audited as "no role") unless the provider has a `defaultRole`.
- **Local accounts win**: a name that exists locally is only checked locally. A directory entry cannot shadow or take over a local administrator, and local accounts remain your break-glass access when the directory is down.
- **Sessions** last as long as for local users (`sessionIdleTimeout`, `sessionMaxLifetime`). A role change in the directory applies at the next login. External accounts cannot change their password here.
- **Throttling**: failed directory logins are counted like local ones (progressive lock). If the directory itself cannot answer, the login returns `503 Identity provider unavailable` (not "wrong password") and is audited; local users are unaffected.

## LDAP / Active Directory (`type: ldap`)

OpenSCADA looks the user up with a read-only **service account**, then proves the password by binding **as the user** on a separate connection. The filter value is escaped (RFC 4515), an empty password is refused before reaching the server (it would be an "unauthenticated bind"), and a filter that matches several entries refuses the login.

| Option                                             | Default                                                     | Meaning                                                                                                |
| -------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `url`                                              | –                                                           | `ldaps://host:636`, or `ldap://host:389` with `startTls: true`                                         |
| `startTls`, `caFile`                               | false / system CAs                                          | TLS. `caFile` = PEM CA bundle (relative to the project). `rejectUnauthorized: false` is for tests only |
| `bindDn`                                           | – (anonymous)                                               | Service account. Most directories hide entries from anonymous searches                                 |
| `bindPasswordEnv`                                  | –                                                           | Environment variable holding its password                                                              |
| `baseDn`                                           | –                                                           | Where users are searched                                                                               |
| `userFilter`                                       | `(&(objectClass=person)(uid={username}))`                   | AD: `(&(objectCategory=person)(sAMAccountName={username}))`                                            |
| `usernameAttribute`                                | `uid`                                                       | AD: `sAMAccountName`                                                                                   |
| `groupSource`                                      | `memberOf`                                                  | `memberOf` (attribute of the user) or `search` (look for group entries)                                |
| `groupBaseDn`, `groupFilter`, `groupNameAttribute` | base DN, `(&(objectClass=groupOfNames)(member={dn}))`, `cn` | For `groupSource: search`                                                                              |
| `timeoutMs`                                        | 5000                                                        | Per directory operation                                                                                |

Groups are matched by their full DN **and** by the first RDN (`cn=scada-admins,ou=groups,…` matches `scada-admins` or the whole DN). A plain `ldap://` URL logs a warning: passwords would cross the network in clear text. If only the user may read their own `memberOf`, OpenSCADA asks again on the user's own connection.

## OpenID Connect (`type: oidc`)

Authorization code flow with **PKCE (S256)**, `state` and `nonce`. The browser goes to the provider and comes back to `/api/v1/auth/oidc/<name>/callback`; register that URL as a redirect URI at the provider (use `redirectUri` if a proxy changes the public address). The login page shows a "Sign in with …" button per provider.

| Option                        | Default                | Meaning                                                                                            |
| ----------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------- |
| `issuer`                      | –                      | Issuer URL: discovery is read from `<issuer>/.well-known/openid-configuration`; must be `https://` |
| `clientId`, `clientSecretEnv` | –                      | Confidential client (secret from the environment); omit the secret for a public client             |
| `scopes`                      | `openid profile email` | Add the scope your provider needs to release groups                                                |
| `usernameClaim`               | `preferred_username`   | Falls back to the subject (`sub`)                                                                  |
| `groupsClaim`                 | `groups`               | A dotted path works: `realm_access.roles`. Entra ID: `groups` (object ids) or app roles            |
| `userinfo`                    | false                  | Also read claims from the userinfo endpoint (its subject must match)                               |
| `redirectUri`                 | this server's URL      | When the provider has another registered                                                           |
| `allowInsecureHttp`           | false                  | **Development only**: accepts an `http://` issuer                                                  |

The ID token is verified: signature (provider keys from its JWKS; asymmetric algorithms only, never `none` or HS*), issuer, audience, expiry, `nonce` and subject. The login only completes in the browser that started it (a short-lived cookie holds the `state`), codes are single-use, and at most 500 logins can be in progress. The provider's session is **not** ended when you log out of OpenSCADA (no RP-initiated logout).

Outbound calls use the system trust store: for a provider with a private CA, set `NODE_EXTRA_CA_CERTS`.

## RADIUS (`type: radius`) — experimental

Password login against a RADIUS server (FreeRADIUS, Windows NPS, a network appliance): **PAP over UDP**, RFC 2865, with a Message-Authenticator on every request (RFC 3579). Access-Accept = valid; the **groups** come from a reply attribute (one value per group), mapped to roles by `roleMap` like LDAP.

```yaml
- name: radius
  type: radius
  options: { host: radius.example.com, secretEnv: RADIUS_SECRET, groupAttribute: Filter-Id }
  roleMap: { admin: [scada-admins], operator: [scada-operators] }
```

| Option                 | Default                 | Meaning                                                                                                 |
| ---------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------- |
| `host`, `port`         | – / 1812                | The server (one server; no failover)                                                                    |
| `secretEnv`            | –                       | Environment variable holding the **shared secret** (never in a file)                                    |
| `groupAttribute`       | `Filter-Id`             | `Filter-Id`, `Class` or `Reply-Message`; the server must send one value per group                       |
| `timeoutMs`, `retries` | 3000 / 2                | Wait per attempt and extra attempts. Keep `timeoutMs` above the server's reject delay (FreeRADIUS: 1 s) |
| `nasIdentifier`        | `openscada-<host name>` | Sent as NAS-Identifier                                                                                  |

Responses are authenticated (Response Authenticator, and the Message-Authenticator when present): a datagram that fails the check is **ignored**, so a forger cannot end a login with a fake Reject or Accept. A server that does not answer is an outage (`503`, local users still log in), not a wrong password. **Security**: PAP hides the password only with the shared secret (MD5-based, weak by today's standards): use it on a trusted network or through a VPN/IPsec/RadSec tunnel (RadSec/TLS is not supported); a warning is logged. **Not supported**: Access-Challenge (two-factor prompts, EAP, MS-CHAP), RADIUS accounting, vendor-specific group attributes, several servers.

## Tested, and not tested

Tested automatically: **a real FreeRADIUS 3.2** (login, groups from Filter-Id and Class, wrong password, unknown user, wrong shared secret = outage, through the whole server with roles and a 503 on outage) plus a scripted server for forged Reject/Accept, stray packets, Challenge and retries, and the PAP password encoding against an independent Python computation; **a real OpenLDAP** (osixia/openldap 1.5.0, with the memberOf overlay and restrictive ACLs): login, groups by `memberOf` and by search, wrong/empty passwords, filter-injection attempts, ambiguous filters, anonymous-search failure, a wrong service account, `ldaps://` and StartTLS with a private CA (trusted, untrusted, wrong host name); **a real Keycloak 26** (browser login through its HTML form, groups mapper, userinfo, wrong password, PKCE mismatch, wrong client secret, unregistered redirect URI); a mock OpenID provider for the attack cases (wrong nonce, audience, issuer, expiry, foreign key, HS256 and `alg: none` forgeries, replay); and the whole thing through the server (roles, audit, shadowing, throttling, outage, login CSRF, replay, no-access).

**Not tested**: Active Directory itself (only OpenLDAP: `sAMAccountName`/nested groups/referrals untested), Microsoft Entra ID, Okta, Google and other OpenID providers, LDAP with client certificates, several LDAP servers or failover, SAML, RADIUS accounting/EAP/RadSec, refresh tokens or provider-side session end, a directory with thousands of groups, the login button in a real browser (the page logic is built and type-checked; the E2E suite does not log in through a provider).
