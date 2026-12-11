# Security policy

## Not a safety system

OpenSCADA is **not a functional-safety system and not an emergency stop**. It must never be the only protection of people, property or the environment. / OpenSCADA n'est **pas** un système de sécurité fonctionnelle ni un arrêt d'urgence.

## Reporting a vulnerability / Signaler une vulnérabilité

Please do **not** open a public issue. Use GitHub's private vulnerability reporting:
<https://github.com/Installation-04/OpenSCADA/security/advisories/new>

Include the version, a description, reproduction steps and the impact. Do not include real credentials or data from a live plant.

## Supported versions

| Version                        | Receives security fixes |
| ------------------------------ | ----------------------- |
| latest `1.0.0-rc.N` and `main` | yes                     |
| anything older                 | no                      |

After 1.0.0 the latest minor release of the latest major receives fixes; this table will say so.

## Current known limitations (1.0.0-rc.1)

- Login is **off by default** (`auth.mode: none`): the server listens on `127.0.0.1` and **refuses all writes** on any other address. To expose it, enable `auth.mode: local` and HTTPS.
- There has been **no independent security review or penetration test**. Active Directory and the commercial single sign-on providers are untested; there is no two-factor authentication. The full list of what was and was not tested is in [docs/en/security.md](docs/en/security.md) and [docs/en/validation.md](docs/en/validation.md).
- Windows installers are **unsigned** unless the release says otherwise ([RELEASING.md](RELEASING.md)).
- Secrets belong in the environment, never in project files; if you find one committed anywhere, report it as described above.
