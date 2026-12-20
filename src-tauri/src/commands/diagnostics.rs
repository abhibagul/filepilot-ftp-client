//! Log files and the diagnostics report users can attach to a bug report.
//!
//! Logs go to the console and to `<app log dir>/filepilot.<date>.log`, one
//! file per day, the last 7 kept.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};
use tracing_subscriber::{fmt, layer::SubscriberExt, util::SubscriberInitExt, EnvFilter, Layer};

static LOG_GUARD: OnceLock<tracing_appender::non_blocking::WorkerGuard> = OnceLock::new();
static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

const LOG_PREFIX: &str = "filepilot";

/// Start logging. Without a usable log folder, logs only go to the console.
pub fn init_logging(log_dir: Option<PathBuf>) {
    let filter = || EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let console = fmt::layer().with_filter(filter());

    let file_layer = log_dir.and_then(|dir| {
        std::fs::create_dir_all(&dir).ok()?;
        let appender = tracing_appender::rolling::Builder::new()
            .rotation(tracing_appender::rolling::Rotation::DAILY)
            .filename_prefix(LOG_PREFIX)
            .filename_suffix("log")
            .max_log_files(7)
            .build(&dir)
            .ok()?;
        let (writer, guard) = tracing_appender::non_blocking(appender);
        let _ = LOG_GUARD.set(guard);
        let _ = LOG_DIR.set(dir);
        Some(fmt::layer().with_ansi(false).with_writer(writer).with_filter(filter()))
    });

    let _ = tracing_subscriber::registry().with(console).with(file_layer).try_init();

    // Put crashes in the log too, so they show up in diagnostics.
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        tracing::error!("Crash: {}", info);
        previous(info);
    }));
}


/// The newest log file in `dir`.
fn latest_log(dir: &Path) -> Option<PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(LOG_PREFIX))
        .max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok())
        .map(|e| e.path())
}

/// Hide things that should not be pasted into a public bug report.
pub fn redact(line: &str) -> String {
    let mut out = line.to_string();
    // key=value and "key": "value" pairs whose key looks secret
    for key in ["password", "passphrase", "token", "secret", "authorization", "private_key", "api_key"] {
        let mut search_from = 0;
        while let Some(pos) = out[search_from..].to_ascii_lowercase().find(key) {
            let start = search_from + pos + key.len();
            // skip the rest of the key name and the separator
            let rest = &out[start..];
            let sep = rest
                .char_indices()
                .find(|(_, c)| *c == '=' || *c == ':')
                .filter(|(i, _)| *i <= 12 && !rest[..*i].contains(' '));
            let Some((i, _)) = sep else {
                search_from = start;
                continue;
            };
            let value_start = start + i + 1;
            let value = &out[value_start..];
            let trimmed = value.trim_start_matches([' ', '"', '\'']);
            let lead = value.len() - trimmed.len();
            let is_end = |c: char| c.is_whitespace() || c == '"' || c == '\'' || c == ',' || c == '}' || c == '&';
            let mut len = trimmed.find(is_end).unwrap_or(trimmed.len());
            // "Bearer <token>" / "Basic <credentials>": hide the second word too.
            let scheme = &trimmed[..len];
            if scheme.eq_ignore_ascii_case("bearer") || scheme.eq_ignore_ascii_case("basic") {
                let after = &trimmed[len..];
                let spaces = after.len() - after.trim_start_matches(' ').len();
                let word = after[spaces..].find(is_end).unwrap_or(after.len() - spaces);
                len += spaces + word;
            }
            let from = value_start + lead;
            if len > 0 {
                out.replace_range(from..from + len, "[hidden]");
                search_from = from + "[hidden]".len();
            } else {
                search_from = from;
            }
        }
    }
    out
}

/// Version, system and the end of today's log, for a bug report.
#[tauri::command]
pub async fn get_diagnostics(app: AppHandle) -> Result<String, String> {
    let mut report = String::new();
    report.push_str(&format!("FilePilot {}\n", app.package_info().version));
    report.push_str(&format!(
        "System: {} {} ({})\n",
        std::env::consts::OS,
        os_version(),
        std::env::consts::ARCH
    ));
    if let Ok(v) = tauri::webview_version() {
        report.push_str(&format!("Webview: {}\n", v));
    }
    let dir = LOG_DIR.get().cloned().or_else(|| app.path().app_log_dir().ok());
    match dir.as_deref().and_then(latest_log) {
        Some(file) => {
            let text = std::fs::read_to_string(&file).unwrap_or_default();
            let lines: Vec<&str> = text.lines().collect();
            let tail = &lines[lines.len().saturating_sub(300)..];
            report.push_str(&format!("\nLast {} log lines ({}):\n", tail.len(), file.display()));
            for line in tail {
                report.push_str(&redact(line));
                report.push('\n');
            }
        }
        None => report.push_str("\nNo log file yet.\n"),
    }
    Ok(report)
}

fn os_version() -> String {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "ver"])
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default()
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default()
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        std::fs::read_to_string("/etc/os-release")
            .ok()
            .and_then(|s| {
                s.lines()
                    .find(|l| l.starts_with("PRETTY_NAME="))
                    .map(|l| l.trim_start_matches("PRETTY_NAME=").trim_matches('"').to_string())
            })
            .unwrap_or_default()
    }
}

/// What Settings → About shows about this copy of FilePilot and its system.
#[derive(serde::Serialize)]
pub struct AppInfo {
    version: String,
    os: String,
    os_version: String,
    arch: String,
    webview: Option<String>,
    /// A development build (not a release).
    debug: bool,
    data_dir: Option<String>,
    log_dir: Option<String>,
}

#[tauri::command]
pub async fn app_info(app: AppHandle) -> AppInfo {
    let os = match std::env::consts::OS {
        "windows" => "Windows",
        "macos" => "macOS",
        "linux" => "Linux",
        other => other,
    };
    AppInfo {
        version: app.package_info().version.to_string(),
        os: os.to_string(),
        os_version: os_version(),
        arch: std::env::consts::ARCH.to_string(),
        webview: tauri::webview_version().ok(),
        debug: cfg!(debug_assertions),
        data_dir: crate::data_dir(&app).ok().map(|d| d.to_string_lossy().to_string()),
        log_dir: LOG_DIR.get().cloned().or_else(|| app.path().app_log_dir().ok()).map(|d| d.to_string_lossy().to_string()),
    }
}

/// Open the folder holding FilePilot's data (its database, plugins, keys).
#[tauri::command]
pub async fn open_data_folder(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = crate::data_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Open the folder holding the log files.
#[tauri::command]
pub async fn open_log_folder(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = LOG_DIR
        .get()
        .cloned()
        .or_else(|| app.path().app_log_dir().ok())
        .ok_or("The log folder is not known")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::redact;

    #[test]
    fn secrets_are_hidden() {
        assert_eq!(redact("login password=hunter2 ok"), "login password=[hidden] ok");
        assert_eq!(redact(r#"{"token": "abc.def", "host": "x"}"#), r#"{"token": "[hidden]", "host": "x"}"#);
        assert_eq!(redact("Authorization: Bearer"), "Authorization: [hidden]");
        assert_eq!(redact("authorization: Bearer abc123 next"), "authorization: [hidden] next");
        assert_eq!(redact("connected to example.com"), "connected to example.com");
        assert_eq!(redact("the password was wrong"), "the password was wrong");
        assert_eq!(redact("api_key=1&session_token=2"), "api_key=[hidden]&session_token=[hidden]");
    }
}
