# Releasing

How a version of OpenSCADA is published. Maintainers only. Nothing secret is ever stored in the repository: signing material lives in repository secrets (or a signing service), never in files.

## What a release produces

A tag `vX.Y.Z` (or `vX.Y.Z-rc.N`) starts two workflows:

| Workflow      | Produces                                                                                                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docker.yml`  | the image `ghcr.io/installation-04/openscada` for linux/amd64 and linux/arm64, with provenance and an SBOM; tags `X.Y.Z` (and `X.Y`, and `latest`, for a stable version) — a **pre-release** is tagged `X.Y.Z-rc.N` and `next`, never `latest`    |
| `windows.yml` | `OpenSCADA-Server-Setup-X.Y.Z.exe`, `OpenSCADA-Station-Setup-X.Y.Z.exe`, `OpenSCADA-Client-Setup-X.Y.Z.exe`, `SHA256SUMS.txt`, and a **draft** GitHub Release (marked pre-release when the tag has a hyphen) whose notes come from `CHANGELOG.md` |

Nothing is published to users until a maintainer reviews the draft and presses **Publish**.

## Steps

1. **Changelog.** Move the entries to a new section `## [X.Y.Z] - YYYY-MM-DD` in `CHANGELOG.md` and add its link at the bottom. `node scripts/release-notes.mjs X.Y.Z` must print the notes.
2. **Version.** `node scripts/set-version.mjs X.Y.Z` rewrites every package, plugin manifest, the desktop client and the image tag pinned in the compose file and the Docker guides; `node scripts/set-version.mjs --check` verifies it. Run `pnpm install` so the lockfile is consistent.
3. **Checks.** `pnpm lint && pnpm build && pnpm test && pnpm validate:demo && pnpm e2e && pnpm docs:check`. The CI of the pull request must be fully green, including the jobs against real services.
4. **Merge** to `main`, then run `node scripts/release.mjs` (or `pnpm release`) from an up-to-date `main`. It checks that every file carries the version, that `CHANGELOG.md` has the notes, that the tree is clean and level with `origin/main`, that the tag does not exist yet and that CI is green on the commit (with `gh`), then creates and pushes the tag. `--dry-run` only checks; `--gh` creates the GitHub release (and so the tag) with the GitHub CLI instead of `git push`, which is the way when tag pushes are blocked. Without the script: `git tag -a vX.Y.Z -m "OpenSCADA X.Y.Z" && git push origin vX.Y.Z`, or create the release by hand on the GitHub Releases page with _Create new tag on publish_ — the release job then attaches the installers to it instead of creating its own.
5. **Watch** the two workflows. If one fails, fix forward with a new commit and a new tag (`rc.2`); do not move a published tag.
6. **Review the draft release**: the files are all there, `SHA256SUMS.txt` matches (`sha256sum -c`), the notes are right, and the "unsigned" statement is true or has been replaced. Install the Windows files on a clean machine and start the image once.
7. **Publish** the release. Announce it with the "not a safety system" and "what was not validated" statements intact.

## Code signing (Windows)

Without a certificate the installers are **unsigned** and Windows SmartScreen warns. To sign:

1. Obtain a code-signing certificate (an OV or EV certificate from a certification authority, or a cloud signing service). Do not use a self-signed certificate for users.
2. Add two **repository secrets**: `WINDOWS_SIGN_PFX_BASE64` (the `.pfx` encoded in base64) and `WINDOWS_SIGN_PFX_PASSWORD`. The `windows.yml` jobs then run `packaging/windows/sign.ps1`, which signs with SHA-256 and a timestamp (`signtool`) and deletes the temporary file. Without the secrets the signing steps are skipped.
3. With a cloud signing service or a hardware token, replace the body of `sign.ps1` with the service's client; the workflow does not change.
4. Verify on a Windows machine: `signtool verify /pa /v <file>` (or the file's Properties → Digital Signatures), then remove the "unsigned" sentence from the release notes.

**The signing step has never been run** (no certificate was available): test it on a release candidate before relying on it. Files inside the installers (the service executable, `node.exe`) are not signed separately.

## Container image

The workflow logs in to GHCR with the repository's own token. The first publication creates the package as **private**: set its visibility to public once, in the package settings, if the image should be public. Docker Hub is not used. Verify a pushed image by pulling it and starting the compose example in [docs/en/docker.md](docs/en/docker.md).

## Pre-releases and support

A tag with a hyphen is a pre-release: it is not tagged `latest` and the GitHub Release is marked as such. Until 1.0.0, only the latest release candidate and `main` receive fixes (see [SECURITY.md](SECURITY.md)).
