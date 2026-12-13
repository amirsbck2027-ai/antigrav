#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Drift's window. All the work happens in drift-core; this file only wires it to the webview.
use drift_core::api::App;
use serde_json::Value;
use std::sync::Arc;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

struct Core(Arc<App>);

/// The one command the page uses: call(name, arg) -> value or { error }.
#[tauri::command]
async fn call(state: tauri::State<'_, Core>, name: String, arg: Option<Value>) -> Result<Value, ()> {
    Ok(state.0.call(&name, arg.unwrap_or(Value::Null)).await)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![call])
        .setup(|app| {
            let handle = app.handle().clone();
            let emit: drift_core::hub::Emitter = Arc::new(move |ch: &str, v: Value| {
                if ch == "app:quit" {
                    handle.exit(0);
                    return;
                }
                let _ = handle.emit(ch, v);
            });
            let version = app.package_info().version.to_string();
            let core = tauri::async_runtime::block_on(async move { App::new(&version, emit) });
            {
                let c = core.clone();
                tauri::async_runtime::spawn(async move { c.start() });
            }
            app.manage(Core(core));

            let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Drift")
                .inner_size(1440.0, 900.0)
                .min_inner_size(380.0, 560.0)
                .decorations(false)
                .background_color(tauri::window::Color(7, 7, 8, 255))
                .visible(false)
                .center()
                // Links to other sites open in the browser, never inside Drift.
                .on_navigation(|url| matches!(url.scheme(), "tauri" | "asset") || url.host_str().map(|h| h == "tauri.localhost" || h == "localhost").unwrap_or(false) && url.port().is_none())
                .build()?;
            #[cfg(windows)]
            {
                // Keep Windows 11 rounded corners and shadow on the frameless window.
                let _ = w.set_shadow(true);
            }
            let _ = w;
            Ok(())
        })
        .on_window_event(|win, ev| {
            if let tauri::WindowEvent::Destroyed = ev {
                if let Some(c) = win.app_handle().try_state::<Core>() {
                    c.0.shutdown();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Drift");
}
