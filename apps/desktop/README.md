# OpenSCADA client (Tauri 2)

A native Windows window onto an OpenSCADA server. **No process logic** lives here: it loads the server's web UI.

```
OpenSCADA Client.exe                       connection page (saved servers)
OpenSCADA Client.exe --server https://scada.example.com
OpenSCADA Client.exe --server https://scada.example.com --kiosk   # full screen, no menu
```

Keys: Ctrl+L change server · F5 reload · F11 full screen. For a kiosk, put a shortcut with `--kiosk` in the Windows Startup folder.

Build (Windows, Rust + WebView2): `npx @tauri-apps/cli@2 build` from this folder; CI does it in `.github/workflows/windows.yml`. See `docs/en/windows.md`.
