# Milestone 13 — Documentation, release, signing

Goal: a release candidate a stranger can install, understand and judge honestly.

## Delivered

- **Plugin API reference** ([EN](../en/plugin-api.md) · [FR](../fr/api-des-plugiciels.md)): kinds, manifest, contracts, rules, versioning policy.
- **Configuration reference** ([EN](../en/configuration-reference.md) · [FR](../fr/reference-de-configuration.md)), **generated from the JSON Schemas** by `scripts/gen-config-reference.mjs`; CI fails if it is out of date.
- **Operations guide** ([EN](../en/operations.md) · [FR](../fr/exploitation.md)): health, monitoring, backup, restore, upgrade, troubleshooting.
- **Validation page** ([EN](../en/validation.md) · [FR](../fr/validation.md)): one table of what was tested against what, and what was never built or tested.
- **`scripts/check-docs.mjs`** (CI): every relative link and heading anchor resolves, English and French guides pair up, and the changelog has a section for the current version.
- **`CHANGELOG.md`**, **`RELEASING.md`**, `scripts/set-version.mjs` (one version in every package, plugin manifest, the desktop client and the pinned image references, with a check) and `scripts/release-notes.mjs` (the release notes come from the changelog).
- **Release workflow**: the draft GitHub Release now carries the changelog notes and the safety/validation statements, is marked pre-release for `-rc` tags, and `latest` is not moved by a pre-release image.
- README (FR and EN), wiki, `SECURITY.md` and `CONTRIBUTING.md` brought up to date for 1.0.0-rc.1.
- Version **1.0.0-rc.1** everywhere.

## Tested

- `scripts/set-version.mjs --check`, `scripts/gen-config-reference.mjs --check`, `scripts/check-docs.mjs` run in CI.
- Everything of milestones 1–12 still passes (the full suite and the jobs against real services).

## Not tested

- **The release path itself**: a tag has not been pushed, so the GHCR publication, the draft GitHub Release, the release-notes step and the pre-release flag have never run. They are exercised by the first `v1.0.0-rc.1` tag.
- **Code signing** (no certificate), and the documented `signtool verify` step.
- The documents were checked mechanically (links, structure, generated parts) and by running the commands they quote where those commands run in CI; they have not been read by someone who did not write them.

## Not delivered (carried over from earlier milestones)

Mitsubishi MC/SLMP, Omron FINS, BACnet/IP, DNP3 and IEC 60870-5-104 drivers; Node-RED, Kafka, cloud and Grafana integrations; MySQL/MariaDB, SQL Server and Oracle storage; SAML and RADIUS; a diagnostics page in the WebUI; automatic updates; validation on real hardware. See [validation](../en/validation.md).
