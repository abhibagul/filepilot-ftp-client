//! The bin on servers (see filepilot_core::bin), and the system Recycle Bin
//! for files on this computer.

use crate::logger::{emit_log, LogLevel};
use crate::state::{ActiveConnection, AppState};
use filepilot_core::bin::{Bin, BinItem};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Deserialize)]
pub struct BinTarget {
    pub path: String,
}

#[derive(Debug, Serialize)]
pub struct BinOutcome {
    pub path: String,
    /// Moved to the bin.
    pub item: Option<BinItem>,
    /// Why it could not be (nothing was erased).
    pub error: Option<String>,
}

/// The connection's handle, cloned so the connection map is not locked meanwhile.
async fn connection(state: &AppState, connection_id: &str) -> Result<ActiveConnection, String> {
    state
        .connections
        .read()
        .await
        .get(connection_id)
        .cloned()
        .ok_or_else(|| format!("Connection {} not found", connection_id))
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn tag() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..6].to_string()
}

/// Delete by moving to the server's bin. Each path says whether it went; one
/// that could not be moved (the server refuses renames there, or it is on
/// another disk) is left as it was, for the caller to ask about erasing it.
/// Then items older than `keep_days` are erased from the bin.
#[tauri::command]
pub async fn bin_delete(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    targets: Vec<BinTarget>,
    keep_days: Option<u32>,
) -> Result<Vec<BinOutcome>, String> {
    super::file_ops::check_write_freeze(&state, &connection_id).await?;
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    let bin = Bin::of(&**provider).await;
    let now = now();
    let mut out = Vec::with_capacity(targets.len());
    for t in targets {
        emit_log(&app_handle, LogLevel::Command, &format!("move to the bin: {}", t.path));
        match bin.put(&**provider, &t.path, now, &tag()).await {
            Ok(item) => out.push(BinOutcome { path: t.path, item: Some(item), error: None }),
            Err(e) => {
                emit_log(&app_handle, LogLevel::Error, &format!("could not move {} to the bin: {}", t.path, e));
                out.push(BinOutcome { path: t.path, item: None, error: Some(e.to_string()) });
            }
        }
    }
    if let Some(days) = keep_days.filter(|d| *d > 0) {
        if let Ok(n) = bin.erase_older_than(&**provider, days, now).await {
            if n > 0 {
                emit_log(&app_handle, LogLevel::Response, &format!("bin: erased {} item(s) older than {} days", n, days));
            }
        }
    }
    Ok(out)
}

/// What is in the server's bin, newest first, and where the bin is.
#[derive(Debug, Serialize)]
pub struct BinListing {
    pub root: String,
    /// Every bin in use: the login folder's, and where it is read-only, those
    /// at the top of its folders.
    pub roots: Vec<String>,
    pub items: Vec<BinItem>,
}

#[tauri::command]
pub async fn bin_list(state: State<'_, AppState>, connection_id: String) -> Result<BinListing, String> {
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    let bin = Bin::of(&**provider).await;
    let items = bin.list(&**provider).await.map_err(|e| e.to_string())?;
    let roots = bin.roots(&**provider).await;
    Ok(BinListing { root: bin.root, roots, items })
}

/// Put items back. Returns where each went (by id), or why not.
#[derive(Debug, Serialize)]
pub struct RestoreOutcome {
    pub id: String,
    pub restored_to: Option<String>,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn bin_restore(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    ids: Vec<String>,
) -> Result<Vec<RestoreOutcome>, String> {
    super::file_ops::check_write_freeze(&state, &connection_id).await?;
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    let bin = Bin::of(&**provider).await;
    let mut out = Vec::new();
    for id in ids {
        match bin.restore(&**provider, &id).await {
            Ok(to) => {
                emit_log(&app_handle, LogLevel::Command, &format!("restored from the bin: {}", to));
                out.push(RestoreOutcome { id, restored_to: Some(to), error: None });
            }
            Err(e) => out.push(RestoreOutcome { id, restored_to: None, error: Some(e.to_string()) }),
        }
    }
    Ok(out)
}

/// Erase items from the bin for good; no ids: empty it.
#[tauri::command]
pub async fn bin_erase(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    ids: Option<Vec<String>>,
) -> Result<usize, String> {
    super::file_ops::check_write_freeze(&state, &connection_id).await?;
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    let bin = Bin::of(&**provider).await;
    let ids = match ids {
        Some(ids) => ids,
        None => bin.list(&**provider).await.map_err(|e| e.to_string())?.into_iter().map(|i| i.id).collect(),
    };
    let mut n = 0;
    for id in &ids {
        bin.erase(&**provider, id).await.map_err(|e| e.to_string())?;
        n += 1;
    }
    emit_log(&app_handle, LogLevel::Command, &format!("bin: erased {} item(s)", n));
    Ok(n)
}

/// Files on this computer go to the system Recycle Bin (Trash), restorable there.
#[tauri::command]
pub async fn move_to_recycle_bin(app_handle: tauri::AppHandle, paths: Vec<String>) -> Result<(), String> {
    for p in &paths {
        emit_log(&app_handle, LogLevel::Command, &format!("move to the Recycle Bin: {}", p));
    }
    tokio::task::spawn_blocking(move || trash::delete_all(&paths))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Could not move to the Recycle Bin: {}", e))
}

#[derive(Debug, Deserialize)]
pub struct MeasureTarget {
    pub path: String,
    pub is_dir: bool,
}

/// What files and folders cover, before a delete says so. Stops after 20,000
/// entries or 5 seconds (then the numbers are "at least").
#[tauri::command]
pub async fn measure_paths(
    state: State<'_, AppState>,
    connection_id: String,
    targets: Vec<MeasureTarget>,
) -> Result<filepilot_core::measure::Measure, String> {
    let targets: Vec<(String, bool)> = targets.into_iter().map(|t| (t.path, t.is_dir)).collect();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    if connection_id == "local" {
        let local = filepilot_core::provider::local::LocalProvider::new();
        return Ok(filepilot_core::measure::measure(&local, &targets, 20_000, deadline).await);
    }
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    Ok(filepilot_core::measure::measure(&**provider, &targets, 20_000, deadline).await)
}
