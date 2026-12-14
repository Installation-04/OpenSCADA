// Hides the console window in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! OpenSCADA client: a native window onto an OpenSCADA server.
//!
//! No process logic lives here. The window shows either the local connection page (list of
//! servers) or, with `--server <url>`, goes straight to a server. `--kiosk` starts full screen
//! without menu. Pages loaded from a server are *remote*: they are not granted any capability
//! (see `capabilities/default.json`), so they cannot call into this application.

use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder};

fn arg_value(name: &str) -> Option<String> {
    let prefix = format!("{name}=");
    let mut it = std::env::args().skip(1);
    while let Some(a) = it.next() {
        if a == name {
            return it.next();
        }
        if let Some(v) = a.strip_prefix(&prefix) {
            return Some(v.to_string());
        }
    }
    None
}

fn has_flag(name: &str) -> bool {
    std::env::args().skip(1).any(|a| a == name)
}

/// Only http(s) URLs are accepted for `--server`.
fn parse_server(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|e| format!("invalid --server URL: {e}"))?;
    match url.scheme() {
        "http" | "https" => Ok(url),
        other => Err(format!("--server must be http or https, not {other}")),
    }
}

/// Address of the bundled connection page.
fn home_url() -> Url {
    let raw = if cfg!(windows) {
        "http://tauri.localhost/index.html"
    } else {
        "tauri://localhost/index.html"
    };
    Url::parse(raw).expect("static URL")
}

fn main() {
    let kiosk = has_flag("--kiosk");
    let server = match arg_value("--server").map(|s| parse_server(&s)) {
        Some(Ok(u)) => Some(u),
        Some(Err(e)) => {
            eprintln!("{e}");
            std::process::exit(2);
        }
        None => None,
    };

    tauri::Builder::default()
        .setup(move |app| {
            let target = match server {
                Some(u) => WebviewUrl::External(u),
                None => WebviewUrl::App("index.html".into()),
            };
            WebviewWindowBuilder::new(app, "main", target)
                .title("OpenSCADA")
                .inner_size(1280.0, 800.0)
                .min_inner_size(640.0, 480.0)
                .fullscreen(kiosk)
                .build()?;

            if !kiosk {
                let change = MenuItemBuilder::with_id("change_server", "Change server…")
                    .accelerator("CmdOrCtrl+L")
                    .build(app)?;
                let reload = MenuItemBuilder::with_id("reload", "Reload")
                    .accelerator("F5")
                    .build(app)?;
                let fullscreen = MenuItemBuilder::with_id("fullscreen", "Full screen")
                    .accelerator("F11")
                    .build(app)?;
                let quit = MenuItemBuilder::with_id("quit", "Quit")
                    .accelerator("CmdOrCtrl+Q")
                    .build(app)?;
                let menu = MenuBuilder::new(app)
                    .item(
                        &SubmenuBuilder::new(app, "OpenSCADA")
                            .item(&change)
                            .item(&reload)
                            .item(&fullscreen)
                            .separator()
                            .item(&quit)
                            .build()?,
                    )
                    .build()?;
                app.set_menu(menu)?;
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let Some(win) = app.get_webview_window("main") else {
                return;
            };
            match event.id().as_ref() {
                "change_server" => {
                    let _ = win.navigate(home_url());
                }
                "reload" => {
                    let _ = win.reload();
                }
                "fullscreen" => {
                    let on = win.is_fullscreen().unwrap_or(false);
                    let _ = win.set_fullscreen(!on);
                }
                "quit" => app.exit(0),
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running the OpenSCADA client");
}
