# OpenSCADA on Windows

Three downloads (GitHub Releases, built by `.github/workflows/windows.yml`):

| File                                              | What it is                                                                                                      |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `OpenSCADA-Server-Setup-<version>.exe`            | The server as a **Windows service** (with its own Node.js). Windows 10+, x64.                                   |
| `OpenSCADA-Client-Setup-<version>.exe`            | The **client**: a desktop window onto a server (Tauri 2).                                                       |
| `OpenSCADA-Station-Setup-<version>.exe`           | **Server + client on one PC** (offline, no Docker): the server installer with the client as an extra component. |
| `OpenSCADA-Server-Portable-win-x64-<version>.zip` | The server folder without installer (run `openscada.cmd start …`).                                              |

`SHA256SUMS.txt` lists the checksums. **Unsigned** unless the release notes say otherwise (see _Code signing_).

> Not a safety system: do not use OpenSCADA for emergency stops or functional safety (see [security](security.md)).

## Server installer

- Installs to `C:\Program Files\OpenSCADA` and registers the service **OpenSCADA** (automatic start, restart on failure after 10 s / 30 s / 60 s, runs as `NT AUTHORITY\LocalService`).
- Everything you own lives in `C:\ProgramData\OpenSCADA`: `project\` (configuration, screens), `data\` (database, users file), `logs\` (rolling service logs). **An update or uninstall never overwrites or deletes it.** A starter project (the simulated demo, login enabled) is copied only when `project\` does not exist yet.
- The wizard asks for the **port** (default 8080) and whether to **listen on the network** (default: this PC only) with an optional **firewall rule**. Network access with `auth.mode: local` needs HTTPS: until `server.tls` (or a TLS reverse proxy plus `auth.secureCookies: true`) is configured in the project, the service refuses to start and says why in its log. See [Docker → HTTPS](docker.md) for the same options.
- After the install, create the first administrator: **Start menu → OpenSCADA → Create administrator** (the password is typed in the window, never stored by the installer), then open <http://127.0.0.1:8080>.
- Command line: `"C:\Program Files\OpenSCADA\openscada.cmd" validate "%ProgramData%\OpenSCADA\project"`, `… user add …`, `… db backup …`.
- Silent install: `OpenSCADA-Server-Setup-x.y.z.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /PORT=8080 /NETWORK=0 /FIREWALL=0 /DIR="D:\OpenSCADA"`. Update = run the newer installer over the old one (it stops the service, replaces the files, restarts it, keeps your port choice).
- Service control: `services.msc`, or `"C:\Program Files\OpenSCADA\openscada-service.exe" stop|start|restart` (WinSW, MIT licence, bundled).
- Back up `%ProgramData%\OpenSCADA\project` and `data` (use `openscada db backup` for a consistent database copy while running).

## Client

`OpenSCADA Client.exe` shows a list of saved servers (checks they answer, then opens them). No process logic is inside.

```
"OpenSCADA Client.exe" --server https://scada.example.com           # straight to a server
"OpenSCADA Client.exe" --server https://scada.example.com --kiosk   # full screen, no menu
```

Ctrl+L = change server, F5 = reload, F11 = full screen. For a kiosk station, put a shortcut with `--kiosk` in the Startup folder (`shell:startup`). Pages loaded from a server are **not** given access to the application. An `http://` address sends passwords in clear text: use HTTPS outside a trusted network.

It needs **WebView2** (part of Windows 11 and recent Windows 10). The installer downloads the WebView2 bootstrapper when it is missing, which needs internet access: on a machine that never gets any, install the WebView2 Runtime (offline installer from Microsoft) first. The Electron fallback of the plan has not been built.

## Station (server + client on one PC)

Run the station installer: the server (listening on this PC only, SQLite, no Docker, no internet needed apart from WebView2) and the client. Create the administrator, then start **OpenSCADA Client** and add `http://127.0.0.1:8080`.

## Code signing

Windows SmartScreen warns about unsigned installers. CI signs the installers (server, station, client) with `signtool` **only if** the repository secrets `WINDOWS_SIGN_PFX_BASE64` (the code-signing certificate as base64) and `WINDOWS_SIGN_PFX_PASSWORD` exist; no certificate or password is ever stored in the repository. Files inside the installers (service exe, `node.exe`) are not signed separately. Until a certificate is configured, releases are unsigned and are labelled so. A cloud signing service can replace `packaging/windows/sign.ps1`.

## Tested / not tested

CI (`windows-latest`, Windows Server image) runs for every relevant pull request: build of the staged server (checksums of Node.js and WinSW pinned), both installers compiled, then **silent install → service Running as LocalService → web UI served → login enforced → administrator created from the command line and able to log in (service account reads the files) → update over the existing install keeps the project, the marker file and the users → logs written → uninstall removes the service and program files but keeps ProgramData**. The client installer is installed silently, refuses a bad `--server` (exit code 2), and its window stays up for 15 s. The layout of the server (hoisted dependencies, starter project, data directory) was also run on Linux.

**Not tested**: the signing step (no certificate), a real PLC or serial port from the service (including Modbus RTU `COM` ports under `LocalService`), network access with HTTPS from another PC, the client against a live server (the window is only checked to stay open; no automated look at what it shows), kiosk mode, the WebView2 bootstrap download, Windows 10 (CI image only), ARM64 Windows, a domain or group-policy deployment, MSI packaging, the notification-area status icon of the plan (not built), automatic updates (not built), and the published GitHub Release (created as a draft, on a version tag only).
