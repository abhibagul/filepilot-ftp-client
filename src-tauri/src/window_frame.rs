//! The window frame and the splash screen.
//!
//! On Windows and Linux FilePilot draws its own title bar and window buttons
//! (the windows are frameless in tauri.conf.json); macOS keeps its native
//! title bar with the traffic lights.

use serde::Serialize;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, WebviewWindow};

#[derive(Serialize, Clone, Copy)]
pub struct FrameInfo {
    /// The app draws the title bar and the window buttons.
    custom: bool,
    /// The app draws a 1px outline around the window: frameless windows have
    /// no border or shadow on Windows 10 and Linux.
    outline: bool,
}

pub fn info() -> FrameInfo {
    #[cfg(target_os = "macos")]
    {
        FrameInfo { custom: false, outline: false }
    }
    #[cfg(windows)]
    {
        FrameInfo { custom: true, outline: !is_windows_11() }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        FrameInfo { custom: true, outline: true }
    }
}

/// Frame settings for a window, before it is shown.
pub fn setup(window: &WebviewWindow, native_on_mac: bool) {
    #[cfg(target_os = "macos")]
    {
        if native_on_mac {
            let _ = window.set_decorations(true);
        }
    }
    // Windows 11 gives frameless windows a shadow and round corners; on
    // Windows 10 the same setting draws a white 1px border, so the app draws
    // its own outline there instead.
    #[cfg(windows)]
    let _ = window.set_shadow(is_windows_11());
    let _ = (window, native_on_mac);
}

#[cfg(windows)]
fn is_windows_11() -> bool {
    static WIN11: OnceLock<bool> = OnceLock::new();
    *WIN11.get_or_init(|| {
        use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
        let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        let key = wide("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion");
        let value = wide("CurrentBuildNumber");
        let mut buf = [0u16; 32];
        let mut size = std::mem::size_of_val(&buf) as u32;
        // SAFETY: the strings are NUL-terminated and buf holds `size` bytes.
        let rc = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                key.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if rc != 0 {
            return false;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len]).trim().parse::<u32>().is_ok_and(|build| build >= 22000)
    })
}

#[tauri::command]
pub fn window_frame() -> FrameInfo {
    info()
}

// ---- Splash screen ----

const PENDING: u8 = 0;
const READY: u8 = 1;
const FAILED: u8 = 2;

static STARTED: OnceLock<Instant> = OnceLock::new();
static STATE: AtomicU8 = AtomicU8::new(PENDING);
static STATUS: Mutex<(u32, String)> = Mutex::new((0, String::new()));

/// The splash shows at least this long, so its animation and first tip are seen.
const MIN_SPLASH: Duration = Duration::from_millis(1500);
/// Show the app even if starting up never finishes or the page never says it's ready.
const MAX_SPLASH: Duration = Duration::from_secs(20);

#[derive(Serialize)]
pub struct SplashStatus {
    percent: u32,
    text: String,
    version: String,
}

/// Call at startup: the splash's timer starts here, and a fallback shows the
/// main window if the page never asks to.
pub fn start_splash(app: &tauri::AppHandle) {
    STARTED.get_or_init(Instant::now);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(MAX_SPLASH);
        if app.get_webview_window("splashscreen").is_some() {
            tracing::warn!("Showing the main window: the page did not close the splash screen");
            show_main(&app);
        }
    });
}

/// Startup progress, shown on the splash screen.
pub fn splash_status(app: &tauri::AppHandle, percent: u32, text: &str) {
    *STATUS.lock().unwrap_or_else(|e| e.into_inner()) = (percent, text.to_string());
    if let Some(splash) = app.get_webview_window("splashscreen") {
        let _ = splash.emit_to(
            "splashscreen",
            "splash-status",
            serde_json::json!({ "percent": percent, "text": text }),
        );
    }
}

/// Starting up has finished (`ok`) or failed.
pub fn splash_done(ok: bool) {
    STATE.store(if ok { READY } else { FAILED }, Ordering::SeqCst);
}

/// What the splash shows when its page loads: events sent before then are missed.
#[tauri::command]
pub fn get_splash_status(app: tauri::AppHandle) -> SplashStatus {
    let (percent, text) = STATUS.lock().unwrap_or_else(|e| e.into_inner()).clone();
    SplashStatus { percent, text, version: app.package_info().version.to_string() }
}

/// The page is ready: once starting up has finished, show the main window and
/// close the splash.
#[tauri::command]
pub async fn close_splashscreen(app: tauri::AppHandle) {
    let started = *STARTED.get_or_init(Instant::now);
    while STATE.load(Ordering::SeqCst) == PENDING && started.elapsed() < MAX_SPLASH {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let mut wait = MIN_SPLASH.saturating_sub(started.elapsed());
    if STATE.load(Ordering::SeqCst) == FAILED {
        // Leave the error on screen long enough to read.
        wait = wait.max(Duration::from_millis(1500));
    }
    tokio::time::sleep(wait).await;
    show_main(&app);
}

fn show_main(app: &tauri::AppHandle) {
    // Started at sign-in: the window stays hidden (the tray opens it).
    if crate::background::started_in_background() {
        if let Some(splash) = app.get_webview_window("splashscreen") {
            let _ = splash.close();
        }
        return;
    }
    // Show the main window first, so there's no moment with neither on screen.
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.set_focus();
    }
    if let Some(splash) = app.get_webview_window("splashscreen") {
        let _ = splash.close();
    }
}
