//! "Edit in my editor": download a server file to a private temp folder, open
//! it with the user's editor, and upload it again each time it is saved.

use crate::state::AppState;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};
use tauri::{Emitter, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// Files bigger than this are not opened (a text or image editor is the use).
const MAX_BYTES: u64 = 200 * 1024 * 1024;
/// How often the local copy is checked for saves.
const POLL: Duration = Duration::from_millis(800);
/// Watching stops after this long without a save.
const IDLE_LIMIT: Duration = Duration::from_secs(12 * 60 * 60);

#[derive(Clone, Serialize)]
pub struct ExternalEdit {
    pub id: String,
    pub connection_id: String,
    pub remote_path: String,
    pub local_path: String,
    pub name: String,
}

/// Sent as "external-edit" for every change of state.
#[derive(Clone, Serialize)]
struct EditEvent {
    id: String,
    name: String,
    remote_path: String,
    /// "watching", "uploading", "uploaded", "error" or "stopped".
    status: &'static str,
    message: Option<String>,
}

struct Session {
    info: ExternalEdit,
    stop: Arc<AtomicBool>,
}

fn sessions() -> &'static Mutex<HashMap<String, Session>> {
    static S: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashMap::new()))
}

fn emit(app: &tauri::AppHandle, info: &ExternalEdit, status: &'static str, message: Option<String>) {
    let _ = app.emit(
        "external-edit",
        EditEvent { id: info.id.clone(), name: info.name.clone(), remote_path: info.remote_path.clone(), status, message },
    );
}

/// A file name safe to create locally (servers allow names Windows does not).
pub(crate) fn safe_name(remote_path: &str) -> String {
    let base = remote_path.rsplit(['/', '\\']).find(|s| !s.is_empty()).unwrap_or("file");
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim_end_matches(['.', ' ']).to_string();
    if trimmed.is_empty() { "file".into() } else { trimmed }
}

async fn provider_for(
    app: &tauri::AppHandle,
    connection_id: &str,
) -> Result<crate::state::ActiveConnection, String> {
    let state = app.state::<AppState>();
    let conn = state.connections.read().await.get(connection_id).cloned();
    conn.ok_or_else(|| "The connection was closed. Reconnect and open the file again.".to_string())
}

pub(crate) async fn download(app: &tauri::AppHandle, connection_id: &str, remote: &str, local: &Path) -> Result<(), String> {
    let conn = provider_for(app, connection_id).await?;
    let provider = conn.provider.read().await;
    if let Ok(st) = provider.stat(remote).await {
        if st.size.unwrap_or(0) > MAX_BYTES {
            return Err(format!("The file is larger than {} MB; download it instead.", MAX_BYTES / 1024 / 1024));
        }
    }
    let mut reader = provider.read_file(remote, 0).await.map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    reader.read_to_end(&mut bytes).await.map_err(|e| e.to_string())?;
    tokio::fs::write(local, bytes).await.map_err(|e| e.to_string())
}

pub(crate) async fn upload(app: &tauri::AppHandle, connection_id: &str, remote: &str, local: &Path) -> Result<(), String> {
    let state = app.state::<AppState>();
    crate::commands::file_ops::check_write_freeze(&state, connection_id).await?;
    let bytes = tokio::fs::read(local).await.map_err(|e| e.to_string())?;
    let conn = provider_for(app, connection_id).await?;
    let provider = conn.provider.read().await;
    // Next to the file first, then in its place (keeping its permissions): an
    // upload cut off halfway leaves the server's file as it was. Object
    // stores show an upload only once complete: in place.
    let in_place = provider.capabilities().atomic_upload;
    let old = if in_place { None } else { provider.stat(remote).await.ok() };
    let partial = format!("{}.filepilot-partial", remote);
    let target = if in_place { remote } else { partial.as_str() };
    let sent: Result<(), String> = async {
        let mut w = provider.write_file(target, 0, Some(bytes.len() as u64)).await.map_err(|e| e.to_string())?;
        w.write_all(&bytes).await.map_err(|e| e.to_string())?;
        w.flush().await.map_err(|e| e.to_string())?;
        w.shutdown().await.map_err(|e| e.to_string())
    }
    .await;
    if let Err(e) = sent {
        if !in_place {
            let _ = provider.delete_file(&partial).await;
        }
        return Err(e);
    }
    if !in_place {
        filepilot_core::provider::replace_with(&**provider, &partial, remote, old.as_ref()).await.map_err(|e| e.to_string())?;
    }
    // The server must have all of it (see the transfer engine's check).
    if let Ok(st) = provider.stat(remote).await {
        if let Some(size) = st.size {
            if size != bytes.len() as u64 {
                return Err(format!("The server has {} of {} bytes; save again to retry.", size, bytes.len()));
            }
        }
    }
    Ok(())
}

/// The server copy's size and time, to notice it changing under the user.
async fn remote_stamp(app: &tauri::AppHandle, connection_id: &str, remote: &str) -> Option<(Option<u64>, Option<i64>)> {
    let conn = provider_for(app, connection_id).await.ok()?;
    let provider = conn.provider.read().await;
    let st = provider.stat(remote).await.ok()?;
    Some((st.size, st.modified.map(|m| m.timestamp())))
}

fn stamp(path: &Path) -> Option<(SystemTime, u64)> {
    let m = std::fs::metadata(path).ok()?;
    Some((m.modified().ok()?, m.len()))
}

/// Watch `info.local_path` and upload it after each save (once it has stopped
/// changing for one poll, so a half-written file is not sent).
fn watch(app: tauri::AppHandle, info: ExternalEdit, stop: Arc<AtomicBool>) {
    tauri::async_runtime::spawn(async move {
        let local = PathBuf::from(&info.local_path);
        let mut last = stamp(&local);
        let mut pending: Option<(SystemTime, u64)> = None;
        let mut last_activity = std::time::Instant::now();
        // What the server had when the file was opened (or last uploaded).
        let mut known = remote_stamp(&app, &info.connection_id, &info.remote_path).await;
        // Saved again after being told the server copy changed: upload anyway.
        let mut force = false;
        emit(&app, &info, "watching", None);
        while !stop.load(Ordering::Relaxed) {
            tokio::time::sleep(POLL).await;
            let now = stamp(&local);
            if now.is_none() {
                continue; // editors replace files while saving
            }
            if now != last {
                last = now;
                pending = now;
                last_activity = std::time::Instant::now();
                continue;
            }
            if let Some(p) = pending.take() {
                if Some(p) == now {
                    let current = remote_stamp(&app, &info.connection_id, &info.remote_path).await;
                    if !force && known.is_some() && current.is_some() && current != known {
                        // Uploading would undo what someone else did there.
                        force = true;
                        emit(
                            &app,
                            &info,
                            "error",
                            Some("It was changed on the server since you opened it, so your save was not uploaded. Save again to upload over it, or close it and open it again to get the new version.".into()),
                        );
                        continue;
                    }
                    emit(&app, &info, "uploading", None);
                    match upload(&app, &info.connection_id, &info.remote_path, &local).await {
                        Ok(()) => {
                            force = false;
                            known = remote_stamp(&app, &info.connection_id, &info.remote_path).await;
                            emit(&app, &info, "uploaded", None)
                        }
                        Err(e) => emit(&app, &info, "error", Some(e)),
                    }
                }
            }
            if last_activity.elapsed() > IDLE_LIMIT {
                break;
            }
        }
        sessions().lock().unwrap_or_else(|e| e.into_inner()).remove(&info.id);
        emit(&app, &info, "stopped", None);
    });
}

/// Download `remote_path` and open it with `editor` (a program path) or the
/// system's default app; later saves are uploaded automatically.
#[tauri::command]
pub async fn edit_externally(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    remote_path: String,
    editor: Option<String>,
) -> Result<ExternalEdit, String> {
    let _ = &state;
    // Already open: just bring it up again.
    let existing = sessions()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .values()
        .find(|s| s.info.connection_id == connection_id && s.info.remote_path == remote_path)
        .map(|s| s.info.clone());
    let info = match existing {
        Some(info) => info,
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            let dir = std::env::temp_dir().join("filepilot-edit").join(&id);
            tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
            let name = safe_name(&remote_path);
            let local = dir.join(&name);
            download(&app, &connection_id, &remote_path, &local).await?;
            let info = ExternalEdit {
                id: id.clone(),
                connection_id,
                remote_path,
                local_path: local.to_string_lossy().to_string(),
                name,
            };
            let stop = Arc::new(AtomicBool::new(false));
            sessions()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(id, Session { info: info.clone(), stop: stop.clone() });
            watch(app.clone(), info.clone(), stop);
            info
        }
    };

    match editor.filter(|e| !e.trim().is_empty()) {
        Some(program) => {
            let program = program.trim();
            let mut cmd = if program.ends_with(".app") {
                // macOS application bundle
                let mut c = std::process::Command::new("open");
                c.arg("-a").arg(program);
                c
            } else {
                std::process::Command::new(program)
            };
            cmd.arg(&info.local_path)
                .spawn()
                .map_err(|e| format!("Could not start the editor ({}): {}", program, e))?;
        }
        None => {
            use tauri_plugin_opener::OpenerExt;
            app.opener()
                .open_path(info.local_path.clone(), None::<&str>)
                .map_err(|e| format!("No program is set to open this kind of file: {}", e))?;
        }
    }
    Ok(info)
}

/// Stop watching a file (its local copy is deleted).
#[tauri::command]
pub async fn stop_external_edit(id: String) -> Result<(), String> {
    let session = sessions().lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    if let Some(s) = session {
        s.stop.store(true, Ordering::Relaxed);
        if let Some(dir) = Path::new(&s.info.local_path).parent() {
            let _ = tokio::fs::remove_dir_all(dir).await;
        }
    }
    Ok(())
}

/// Let the user pick a file (the editor program, an SSH key…), starting in
/// `directory` ("~/.ssh" style paths are expanded).
#[tauri::command]
pub async fn pick_file(title: Option<String>, directory: Option<String>) -> Result<Option<String>, String> {
    let mut dialog = rfd::AsyncFileDialog::new().set_title(title.as_deref().unwrap_or("Choose a file"));
    if let Some(dir) = directory {
        let dir = match (dir.strip_prefix("~"), dirs::home_dir()) {
            (Some(rest), Some(home)) => home.join(rest.trim_start_matches(['/', '\\'])),
            _ => PathBuf::from(dir),
        };
        if dir.is_dir() {
            dialog = dialog.set_directory(dir);
        }
    }
    Ok(dialog.pick_file().await.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn list_external_edits() -> Result<Vec<ExternalEdit>, String> {
    Ok(sessions().lock().unwrap_or_else(|e| e.into_inner()).values().map(|s| s.info.clone()).collect())
}

/// Remove local copies left from earlier runs (called at startup).
pub fn clean_old_copies() {
    let dir = std::env::temp_dir().join("filepilot-edit");
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(test)]
mod tests {
    use super::safe_name;

    #[test]
    fn local_names_are_safe() {
        assert_eq!(safe_name("/var/www/index.php"), "index.php");
        assert_eq!(safe_name("/a/b:c*?.txt"), "b_c__.txt");
        assert_eq!(safe_name("/dir/trailing. "), "trailing");
        assert_eq!(safe_name("/"), "file");
    }
}
