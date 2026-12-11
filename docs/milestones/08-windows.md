# Milestone 8 — Windows server (.exe/service), Tauri client, station

## Delivered

- **Server installer** (`packaging/windows/openscada-server.iss`, Inno Setup 6): bundles the official Node.js (version and SHA-256 pinned in `versions.json`) and the production build of the server, registers the Windows service **OpenSCADA** with **WinSW 2.12.0** (MIT, SHA-256 pinned): automatic start, restart after 10/30/60 s, rolling logs, account `NT AUTHORITY\LocalService`. Wizard pages for the port, network access and an optional firewall rule; silent switches `/PORT= /NETWORK= /FIREWALL=`.
- **Configuration and data in `%ProgramData%\OpenSCADA`** (`project`, `data`, `logs`), never overwritten or deleted by an update or uninstall; the starter project (simulated demo, login on) is only copied when none exists. First administrator created from a Start-menu shortcut (hidden password prompt): no password passes through the installer.
- **Client** (`apps/desktop`, Tauri 2, NSIS installer): connection page with saved servers and a reachability check, `--server <url>`, `--kiosk`, menu/shortcuts (Ctrl+L, F5, F11). Remote pages get no application capability; `--server` accepts http(s) only. No process logic.
- **Station installer**: the same installer with the client as an extra component (client setup run silently).
- **Portable zip** of the server folder.
- **CI** (`.github/workflows/windows.yml`): builds everything on `windows-latest`, runs the silent-install test, optional code signing when `WINDOWS_SIGN_PFX_BASE64`/`WINDOWS_SIGN_PFX_PASSWORD` secrets exist, uploads artifacts, and on a `vX.Y.Z` tag creates a **draft** GitHub Release with `SHA256SUMS.txt`.
- **Core/CLI**: none needed beyond milestone 7 (`OPENSCADA_DATA_DIR`, `OPENSCADA_HOST/PORT/WEB_ROOT`).
- **Docs**: [Windows guide](../en/windows.md) (FR: [guide Windows](../fr/windows.md)).

## Tested

| Area                                                                                                                                                                                                                                                                                                                                                    | How                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Server layout (hoisted production dependencies, starter project, data directory) runs and serves the UI                                                                                                                                                                                                                                                 | Linux, development session                            |
| Rust client type-checks for `x86_64-pc-windows-msvc`                                                                                                                                                                                                                                                                                                    | `cargo check`, development session                    |
| Client NSIS build; silent install; bad `--server` refused (exit code 2); window stays open 15 s; uninstall                                                                                                                                                                                                                                              | GitHub Actions, `windows-latest`                      |
| Both Inno installers compile; silent install; service Running as LocalService, automatic start; web UI served; login enforced; administrator created from the command line and able to log in; update over the existing install keeps project, marker file and users; logs written; uninstall removes service and program files but keeps `ProgramData` | GitHub Actions, `windows-latest` (`test-install.ps1`) |
| Station installer: same sequence plus the client files present                                                                                                                                                                                                                                                                                          | GitHub Actions                                        |

**Not tested**: code signing (no certificate), a real PLC or serial/COM port from the service, network access with HTTPS from another PC, what the client window actually displays (only that it stays open), kiosk mode, the WebView2 download, Windows 10 and Windows ARM64 (CI image only), domain/group-policy deployment, MSI, publication of a real release (draft only, on tags).

## Deliberate limitations / not built

- Unsigned until a certificate is configured (SmartScreen warns).
- No notification-area status icon, no automatic updates, no MSI, no Electron fallback, no WiX.
- The client has no local error page when a server given with `--server` is unreachable (WebView2's own page is shown; Ctrl+L returns to the connection page).
- `@tauri-apps/cli` is taken as `@2` (not pinned to an exact version); Rust crates are pinned by `Cargo.lock`.
- Linux `.deb`/`systemd` and macOS packages of the station plan are not provided.
