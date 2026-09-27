use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{Manager, WindowEvent};

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let webview_visible = Arc::new(AtomicBool::new(true));

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![greet])
        .on_window_event({
            let webview_visible = Arc::clone(&webview_visible);
            move |window, event| {
                if !matches!(event, WindowEvent::Resized(_) | WindowEvent::Focused(_)) {
                    return;
                }

                let minimized = match window.is_minimized() {
                    Ok(minimized) => minimized,
                    Err(error) => {
                        eprintln!("Unable to check minimized window state: {error}");
                        return;
                    }
                };
                let should_be_visible = !minimized;
                let previous_visibility =
                    webview_visible.swap(should_be_visible, Ordering::AcqRel);
                if previous_visibility == should_be_visible {
                    return;
                }

                let Some(webview) = window.app_handle().get_webview(window.label()) else {
                    eprintln!("Unable to find WebView for window '{}'.", window.label());
                    webview_visible.store(previous_visibility, Ordering::Release);
                    return;
                };

                let result = if should_be_visible {
                    webview.show()
                } else {
                    webview.hide()
                };
                if let Err(error) = result {
                    eprintln!("Unable to change WebView visibility: {error}");
                    webview_visible.store(previous_visibility, Ordering::Release);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
