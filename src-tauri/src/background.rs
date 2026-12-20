//! Running in the background: closing the window can leave FilePilot in the
//! tray (next to the clock), so scheduled workflows keep running, and it can
//! start there when the user signs in.

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

/// Started at sign-in: stay in the tray, no window and no splash screen.
pub const BACKGROUND_ARG: &str = "--background";
const TRAY_ID: &str = "filepilot";

pub fn started_in_background() -> bool {
    std::env::args().any(|a| a == BACKGROUND_ARG)
}

/// Bring the main window back (from the tray, or a second start).
pub fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn menu(app: &AppHandle, status: &str, paused: bool) -> tauri::Result<Menu<tauri::Wry>> {
    let open = MenuItem::with_id(app, "open", "Open FilePilot", true, None::<&str>)?;
    let state = MenuItem::with_id(app, "status", status, false, None::<&str>)?;
    let pause = CheckMenuItem::with_id(app, "pause", "Pause scheduled workflows", true, paused, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit FilePilot", true, None::<&str>)?;
    Menu::with_items(
        app,
        &[&open, &PredefinedMenuItem::separator(app)?, &state, &pause, &PredefinedMenuItem::separator(app)?, &quit],
    )
}

/// Show, update or remove the tray icon. `status` is a line such as
/// "3 scheduled workflows"; `paused` ticks "Pause scheduled workflows".
#[tauri::command]
pub fn set_tray(app: AppHandle, shown: bool, status: String, paused: bool) -> Result<(), String> {
    if !shown {
        let _ = app.remove_tray_by_id(TRAY_ID);
        return Ok(());
    }
    let menu = menu(&app, &status, paused).map_err(|e| e.to_string())?;
    let tooltip = format!("FilePilot · {}", status);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
        let _ = tray.set_tooltip(Some(&tooltip));
        return Ok(());
    }
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(&tooltip)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            // The window decides: it knows the workflows and asks before quitting.
            "pause" => {
                let _ = app.emit("tray-pause", ());
            }
            "quit" => {
                let _ = app.emit("tray-quit", ());
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(&app).map_err(|e| e.to_string())?;
    Ok(())
}

/// Close the window but keep running (in the tray).
#[tauri::command]
pub fn hide_to_tray(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
}

/// Quit for good (from the tray, once the window agreed).
#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// Was this start at sign-in (in the background)?
#[tauri::command]
pub fn started_hidden() -> bool {
    started_in_background()
}

/// Is FilePilot set to start when the user signs in?
#[tauri::command]
pub fn autostart_enabled(app: AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
pub fn set_autostart(app: AppHandle, on: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let launcher = app.autolaunch();
    if on { launcher.enable() } else { launcher.disable() }.map_err(|e| e.to_string())
}
