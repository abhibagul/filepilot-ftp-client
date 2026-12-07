//! Files dropped onto the window from the operating system.
//!
//! The main window keeps Tauri's native file-drop handling off so that the
//! UI's own HTML5 drag & drop (between panes, terminal panes) works. The
//! browser does not reveal a dropped file's real path, so the UI streams the
//! file contents here in chunks; they are written to a per-drop staging
//! folder and then transferred like any local file. Staging folders older
//! than a day are removed at startup.

use base64::Engine;
use std::path::{Component, Path, PathBuf};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};

fn staging_root() -> PathBuf {
    filepilot_core::paths::app_data_dir().join("dropped")
}

/// Staging folder of one drop. The session id comes from the UI, so only
/// accept a plain token.
fn session_dir(session: &str) -> Result<PathBuf, String> {
    if session.is_empty() || session.len() > 64 || !session.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Invalid drop session".to_string());
    }
    Ok(staging_root().join(session))
}

/// Resolve a dropped item's relative path ("folder/sub/file.txt") inside the
/// staging folder, refusing anything that could escape it.
fn staged_path(session: &str, relative: &str) -> Result<PathBuf, String> {
    let rel = Path::new(relative);
    if relative.is_empty()
        || rel
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(format!("Invalid dropped file name: {}", relative));
    }
    Ok(session_dir(session)?.join(rel))
}

fn header<'a>(request: &'a tauri::ipc::Request<'_>, name: &str) -> Result<&'a str, String> {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| format!("Missing {} header", name))
}

/// Write one chunk of a dropped file. Headers: `x-drop-session`,
/// `x-drop-path` (base64url of the UTF-8 relative path) and `x-drop-offset`;
/// the body is the raw bytes.
#[tauri::command]
pub async fn stage_dropped_chunk(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw file data".to_string());
    };
    let session = header(&request, "x-drop-session")?;
    let encoded = header(&request, "x-drop-path")?;
    let relative = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(encoded.trim_end_matches('='))
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .ok_or("Invalid x-drop-path header")?;
    let offset: u64 = header(&request, "x-drop-offset")?
        .parse()
        .map_err(|_| "Invalid x-drop-offset header".to_string())?;

    let path = staged_path(session, &relative)?;
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
    }
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(offset == 0)
        .open(&path)
        .await
        .map_err(|e| format!("Staging {}: {}", relative, e))?;
    if offset > 0 {
        file.seek(std::io::SeekFrom::Start(offset)).await.map_err(|e| e.to_string())?;
    }
    file.write_all(bytes).await.map_err(|e| format!("Staging {}: {}", relative, e))?;
    file.flush().await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Create an (empty) folder of a dropped directory tree.
#[tauri::command]
pub async fn stage_dropped_dir(session: String, relative: String) -> Result<(), String> {
    let path = staged_path(&session, &relative)?;
    tokio::fs::create_dir_all(&path).await.map_err(|e| e.to_string())
}

/// Absolute local path of a staged top-level item.
#[tauri::command]
pub async fn staged_drop_path(session: String, relative: String) -> Result<String, String> {
    Ok(staged_path(&session, &relative)?.to_string_lossy().to_string())
}

/// Remove staging folders older than `max_age` (left over from earlier runs).
pub fn cleanup_stale(max_age: std::time::Duration) {
    let Ok(entries) = std::fs::read_dir(staging_root()) else { return };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > max_age);
        if old {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_escaping_paths() {
        assert!(staged_path("abc-123", "../x").is_err());
        assert!(staged_path("abc-123", "/etc/passwd").is_err());
        #[cfg(windows)]
        assert!(staged_path("abc-123", "C:\\x").is_err());
        assert!(staged_path("abc-123", "").is_err());
        assert!(staged_path("../abc", "x").is_err());
        assert!(staged_path("abc-123", "folder/file.txt").is_ok());
    }
}
