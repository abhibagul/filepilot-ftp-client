use crate::state::{ActiveConnection, AppState};
use filepilot_core::provider::local::LocalProvider;
use filepilot_core::provider::{EntryType, TransferProvider};
use filepilot_core::transfer::{BandwidthWindow, DirOptions, DirPreview, DirReport, TransferController, TransferEngine, TransferProgress, TransferStatus, CANCELLED_MESSAGE};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{Emitter, State, Window};
use tokio::sync::mpsc;

/// Files smaller than this are never split into parallel segments.
const PARALLEL_MIN_SIZE: u64 = 8 * 1024 * 1024;

/// Transfer-related settings stored in `app_settings`.
struct TransferSettings {
    parallel_enabled: bool,
    threads: u32,
    sched_enabled: bool,
    sched_limit: u64,
    sched_start: u32,
    sched_end: u32,
    integrity_enabled: bool,
    /// Hash copies by reading them back where the server cannot.
    integrity_read_back: bool,
    /// Check uploaded sizes (on unless turned off in Settings).
    verify_enabled: bool,
}

impl Default for TransferSettings {
    fn default() -> Self {
        Self {
            // Big files (8 MB and more) go in several streams: much faster to a
            // distant server, where one stream waits on every round trip.
            parallel_enabled: true,
            threads: 4,
            sched_enabled: false,
            sched_limit: 0,
            sched_start: 9,
            sched_end: 17,
            // On by default: it only checks where that is cheap (see integrity_read_back).
            integrity_enabled: true,
            integrity_read_back: false,
            verify_enabled: true,
        }
    }
}

async fn load_transfer_settings(pool: Option<&sqlx::SqlitePool>) -> TransferSettings {
    let mut s = TransferSettings::default();
    let Some(pool) = pool else { return s };
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT key, value FROM app_settings WHERE key IN ('enable_parallel_transfers','parallel_threads','bandwidth_scheduling_active','bandwidth_scheduled_limit','bandwidth_scheduled_start_hour','bandwidth_scheduled_end_hour','integrity_check','integrity_read_back','verify_uploads')",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    for (key, value) in rows {
        match key.as_str() {
            "enable_parallel_transfers" => s.parallel_enabled = value == "true",
            "parallel_threads" => s.threads = value.parse::<u32>().unwrap_or(4).clamp(1, 16),
            "bandwidth_scheduling_active" => s.sched_enabled = value == "true",
            "bandwidth_scheduled_limit" => s.sched_limit = value.parse().unwrap_or(0),
            "bandwidth_scheduled_start_hour" => s.sched_start = value.parse::<u32>().unwrap_or(9).min(23),
            "bandwidth_scheduled_end_hour" => s.sched_end = value.parse::<u32>().unwrap_or(17).min(24),
            "integrity_check" => s.integrity_enabled = value != "false",
            "integrity_read_back" => s.integrity_read_back = value == "true",
            "verify_uploads" => s.verify_enabled = value != "false",
            _ => {}
        }
    }
    s
}

/// Apply the stored time-of-day bandwidth window to the app-wide limiter.
fn apply_bandwidth_window(state: &AppState, settings: &TransferSettings) {
    state.global_limiter.set_window(settings.sched_enabled.then_some(BandwidthWindow {
        limit: settings.sched_limit,
        start_hour: settings.sched_start,
        end_hour: settings.sched_end,
    }));
}

/// Load the stored bandwidth settings (global limit and time window) into
/// the app-wide limiter. Called at startup and when they change.
pub async fn load_bandwidth_settings(state: &AppState) {
    let pool = state.db.read().await.clone();
    let settings = load_transfer_settings(pool.as_ref()).await;
    apply_bandwidth_window(state, &settings);
    if let Some(pool) = pool.as_ref() {
        let stored: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'global_speed_limit'")
            .fetch_optional(pool)
            .await
            .unwrap_or_default();
        let limit = stored.and_then(|(v,)| v.parse::<u64>().ok()).unwrap_or(0);
        state.global_limiter.set_rate(limit);
    }
}

/// A controller for a transfer started by the scheduler or a sync job:
/// it obeys the app-wide limit like any other transfer.
pub async fn new_background_controller(state: &AppState) -> TransferController {
    let pool = state.db.read().await.clone();
    let settings = load_transfer_settings(pool.as_ref()).await;
    apply_bandwidth_window(state, &settings);
    let controller = TransferController::with_global_limiter(state.global_limiter.clone());
    controller.integrity_check_active.store(settings.integrity_enabled, Ordering::Relaxed);
    controller.integrity_read_back.store(settings.integrity_read_back, Ordering::Relaxed);
    controller.verify_size_active.store(settings.verify_enabled, Ordering::Relaxed);
    controller
}

/// Create a controller with the stored settings and register it so the UI
/// can pause, resume, throttle or cancel the transfer.
async fn register_controller(state: &AppState, transfer_id: &str, settings: &TransferSettings) -> Arc<TransferController> {
    // Pick up changes to the time window made in Settings since the last transfer.
    apply_bandwidth_window(state, settings);
    let controller = Arc::new(TransferController::with_global_limiter(state.global_limiter.clone()));
    controller.integrity_check_active.store(settings.integrity_enabled, Ordering::Relaxed);
    controller.integrity_read_back.store(settings.integrity_read_back, Ordering::Relaxed);
    controller.verify_size_active.store(settings.verify_enabled, Ordering::Relaxed);

    state
        .transfer_controllers
        .write()
        .await
        .insert(transfer_id.to_string(), controller.clone());
    controller
}

/// A progress event as the UI receives it: the engine's progress plus the
/// server the transfer runs on, so it can be attributed to the right
/// connection (e.g. a vault audit log) whichever pane is focused.
#[derive(serde::Serialize)]
struct ProgressEvent<'a> {
    #[serde(flatten)]
    progress: &'a TransferProgress,
    connection_id: Option<&'a str>,
}

/// Forward progress events from the engine to the window until every sender
/// is dropped.
fn spawn_progress_forwarder(window: &Window, connection_id: Option<String>) -> mpsc::UnboundedSender<TransferProgress> {
    let (tx, mut rx) = mpsc::unbounded_channel::<TransferProgress>();
    let win = window.clone();
    tokio::spawn(async move {
        while let Some(progress) = rx.recv().await {
            let event = ProgressEvent { progress: &progress, connection_id: connection_id.as_deref() };
            let _ = win.emit("transfer-progress", &event);
        }
    });
    tx
}

fn queued_event(id: &str, source: &str, dest: &str, is_upload: bool) -> TransferProgress {
    TransferProgress {
        id: id.to_string(),
        source_path: source.to_string(),
        dest_path: dest.to_string(),
        is_upload,
        total_bytes: None,
        transferred_bytes: 0,
        speed_bps: 0,
        eta_seconds: None,
        status: TransferStatus::Queued,
        error: None,
    }
}

async fn get_connection(state: &AppState, connection_id: &str) -> Result<ActiveConnection, String> {
    // Clone and drop the guard right away: holding the map lock for the
    // whole command would block connects and disconnects.
    state
        .connections
        .read()
        .await
        .get(connection_id)
        .cloned()
        .ok_or_else(|| format!("Connection {} not found", connection_id))
}

/// Common tail of every transfer task: unregister the controller, notify the
/// webhook, and report a failure unless the user cancelled (the engine has
/// already sent `Cancelled` in that case).
#[allow(clippy::too_many_arguments)]
async fn finish_transfer(
    controllers: &tokio::sync::RwLock<std::collections::HashMap<String, Arc<TransferController>>>,
    ctrl: &TransferController,
    pool: Option<&sqlx::SqlitePool>,
    tx: &mpsc::UnboundedSender<TransferProgress>,
    action: &str,
    id: &str,
    source: &str,
    dest: &str,
    is_upload: bool,
    size: Option<u64>,
    result: &Result<(), String>,
) {
    controllers.write().await.remove(id);

    let cancelled = ctrl.is_cancelled.load(Ordering::Relaxed)
        || matches!(result, Err(e) if e.contains(CANCELLED_MESSAGE));
    if cancelled {
        return;
    }

    if let Some(pool) = pool {
        let msg = match result {
            Ok(()) => format!(
                "✅ FilePilot {} succeeded\n• Source: {}\n• Destination: {}{}",
                action,
                source,
                dest,
                size.map(|s| format!("\n• Size: {} bytes", s)).unwrap_or_default()
            ),
            Err(e) => format!(
                "❌ FilePilot {} failed\n• Source: {}\n• Destination: {}\n• Error: {}",
                action, source, dest, e
            ),
        };
        crate::commands::settings::send_webhook_notification(pool, &msg).await;
    }

    if let Err(e) = result {
        let _ = tx.send(TransferProgress {
            id: id.to_string(),
            source_path: source.to_string(),
            dest_path: dest.to_string(),
            is_upload,
            total_bytes: size,
            transferred_bytes: 0,
            speed_bps: 0,
            eta_seconds: None,
            status: TransferStatus::Failed,
            error: Some(e.clone()),
        });
    }
}

/// Pick folder / parallel / single-stream transfer for one item. A folder
/// also yields its report (copied / skipped / failed files).
#[allow(clippy::too_many_arguments)]
async fn run_transfer(
    engine: &TransferEngine,
    source: &dyn TransferProvider,
    dest: &dyn TransferProvider,
    source_path: &str,
    dest_path: &str,
    is_dir: bool,
    size: u64,
    settings: &TransferSettings,
    id: &str,
    tx: mpsc::UnboundedSender<TransferProgress>,
    ctrl: &TransferController,
    dir_options: DirOptions,
) -> (Result<(), String>, Option<DirReport>) {
    if is_dir {
        return match engine
            .transfer_dir_with_report(source, dest, source_path, dest_path, id, tx, Some(ctrl), dir_options)
            .await
        {
            Ok(report) => (report.failure_summary().map_or(Ok(()), Err), Some(report)),
            Err(e) => (Err(e.to_string()), None),
        };
    }
    let result = if settings.parallel_enabled
        && size >= PARALLEL_MIN_SIZE
        && settings.threads > 1
        && TransferEngine::supports_parallel(source, dest)
    {
        engine
            .transfer_file_parallel(source, dest, source_path, dest_path, size, settings.threads, id, tx, Some(ctrl))
            .await
    } else {
        engine
            .transfer_file_retrying(source, dest, source_path, dest_path, id, tx, Some(ctrl), DirOptions::default().retries)
            .await
    };
    (result.map_err(|e| e.to_string()), None)
}

/// Tell the UI what a folder transfer did.
fn emit_report(window: &Window, id: &str, report: Option<DirReport>) {
    if let Some(report) = report {
        let _ = window.emit("transfer-report", serde_json::json!({ "id": id, "report": report }));
    }
}

/// Upload a local file or folder to a remote server.
#[tauri::command]
pub async fn upload_file(
    state: State<'_, AppState>,
    window: Window,
    connection_id: String,
    local_path: String,
    remote_path: String,
) -> Result<String, String> {
    super::file_ops::check_write_freeze(&state, &connection_id).await?;
    let active_conn = get_connection(&state, &connection_id).await?;

    let transfer_id = uuid::Uuid::new_v4().to_string();
    let tx = spawn_progress_forwarder(&window, Some(connection_id.clone()));
    let _ = tx.send(queued_event(&transfer_id, &local_path, &remote_path, true));

    let pool = state.get_db().await.ok();
    let settings = load_transfer_settings(pool.as_ref()).await;
    let ctrl = register_controller(&state, &transfer_id, &settings).await;
    let controllers = state.transfer_controllers.clone();
    let semaphore = state.transfer_semaphore.clone();
    let tid = transfer_id.clone();
    let win = window.clone();

    tokio::spawn(async move {
        let _permit = semaphore.acquire_owned().await.ok();
        let local = LocalProvider::new();
        let engine = TransferEngine::new();
        let provider = active_conn.provider.read().await;

        let meta = tokio::fs::metadata(&local_path).await.ok();
        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let size = meta.as_ref().filter(|m| m.is_file()).map(|m| m.len());

        let (result, report) = run_transfer(
            &engine, &local, &**provider, &local_path, &remote_path, is_dir, size.unwrap_or(0), &settings, &tid, tx.clone(), &ctrl,
            DirOptions::default(),
        )
        .await;
        drop(provider);
        emit_report(&win, &tid, report);

        finish_transfer(&controllers, &ctrl, pool.as_ref(), &tx, "upload", &tid, &local_path, &remote_path, true, size, &result).await;
    });

    Ok(transfer_id)
}

/// Download a remote file or folder to the local filesystem.
#[tauri::command]
pub async fn download_file(
    state: State<'_, AppState>,
    window: Window,
    connection_id: String,
    remote_path: String,
    local_path: String,
) -> Result<String, String> {
    let active_conn = get_connection(&state, &connection_id).await?;
    if let Some(ref profile_id) = active_conn.profile_id {
        if let Ok(pool) = state.get_db().await {
            if let Ok(profile) = filepilot_core::db::connection_profiles::get_profile(&pool, profile_id).await {
                if super::file_ops::is_profile_suspended(&pool, &profile.tags).await {
                    return Err("Operation Blocked: Connection is suspended by Admin.".to_string());
                }
            }
        }
    }

    let transfer_id = uuid::Uuid::new_v4().to_string();
    let tx = spawn_progress_forwarder(&window, Some(connection_id.clone()));
    let _ = tx.send(queued_event(&transfer_id, &remote_path, &local_path, false));

    let pool = state.get_db().await.ok();
    let settings = load_transfer_settings(pool.as_ref()).await;
    let ctrl = register_controller(&state, &transfer_id, &settings).await;
    let controllers = state.transfer_controllers.clone();
    let semaphore = state.transfer_semaphore.clone();
    let tid = transfer_id.clone();
    let win = window.clone();

    tokio::spawn(async move {
        let _permit = semaphore.acquire_owned().await.ok();
        let local = LocalProvider::new();
        let engine = TransferEngine::new();
        let provider = active_conn.provider.read().await;

        let entry = provider.stat(&remote_path).await.ok();
        let is_dir = entry.as_ref().map(|e| e.entry_type == EntryType::Directory).unwrap_or(false);
        let size = entry.as_ref().filter(|_| !is_dir).and_then(|e| e.size);

        let (result, report) = run_transfer(
            &engine, &**provider, &local, &remote_path, &local_path, is_dir, size.unwrap_or(0), &settings, &tid, tx.clone(), &ctrl,
            DirOptions::default(),
        )
        .await;
        drop(provider);
        emit_report(&win, &tid, report);

        finish_transfer(&controllers, &ctrl, pool.as_ref(), &tx, "download", &tid, &remote_path, &local_path, false, size, &result).await;
    });

    Ok(transfer_id)
}

#[tauri::command]
pub async fn pause_transfer(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let controllers = state.transfer_controllers.read().await;
    if let Some(ctrl) = controllers.get(&id) {
        ctrl.is_paused.store(true, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    } else {
        Err(format!("Transfer {} not active", id))
    }
}

#[tauri::command]
pub async fn resume_transfer(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let controllers = state.transfer_controllers.read().await;
    if let Some(ctrl) = controllers.get(&id) {
        ctrl.is_paused.store(false, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    } else {
        Err(format!("Transfer {} not active", id))
    }
}

#[tauri::command]
pub async fn cancel_transfer(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let controllers = state.transfer_controllers.read().await;
    if let Some(ctrl) = controllers.get(&id) {
        ctrl.is_cancelled.store(true, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    } else {
        Err(format!("Transfer {} not active", id))
    }
}

#[tauri::command]
pub async fn set_transfer_speed_limit(state: State<'_, AppState>, id: String, limit: u64) -> Result<(), String> {
    let controllers = state.transfer_controllers.read().await;
    if let Some(ctrl) = controllers.get(&id) {
        ctrl.limiter.set_rate(limit);
        Ok(())
    } else {
        Err(format!("Transfer {} not active", id))
    }
}

#[tauri::command]
pub async fn set_global_speed_limit(state: State<'_, AppState>, limit: u64) -> Result<(), String> {
    // One limiter shared by every transfer: running ones slow down (or speed
    // up) at once, and together they stay within the limit.
    state.global_limiter.set_rate(limit);
    if let Ok(pool) = state.get_db().await {
        sqlx::query("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('global_speed_limit', ?)")
            .bind(limit.to_string())
            .execute(&pool)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The app-wide limit (bytes/s, 0 = none) as stored.
#[tauri::command]
pub async fn get_global_speed_limit(state: State<'_, AppState>) -> Result<u64, String> {
    // Read the stored value: the UI may ask before startup has loaded it.
    if let Ok(pool) = state.get_db().await {
        let stored: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'global_speed_limit'")
            .fetch_optional(&pool)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(limit) = stored.and_then(|(v,)| v.parse::<u64>().ok()) {
            return Ok(limit);
        }
    }
    Ok(state.global_limiter.base_rate())
}

/// Re-read the bandwidth settings after they were changed in Settings.
#[tauri::command]
pub async fn reload_bandwidth_settings(state: State<'_, AppState>) -> Result<(), String> {
    load_bandwidth_settings(&state).await;
    Ok(())
}

#[derive(Debug, serde::Deserialize)]
pub struct AuditLogEntry {
    pub id: String,
    pub source_path: String,
    pub dest_path: String,
    pub is_upload: bool,
    pub total_bytes: Option<u64>,
    pub status: String,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn export_transfer_audit_log(history: Vec<AuditLogEntry>) -> Result<bool, String> {
    let file_path = rfd::FileDialog::new()
        .add_filter("Markdown Document", &["md"])
        .add_filter("Text Document", &["txt"])
        .set_file_name("filepilot_transfer_audit_log.md")
        .save_file();

    if let Some(path) = file_path {
        let count = history.len();
        let mut content = String::new();
        content.push_str("# FilePilot Transfer Audit Log\n\n");
        content.push_str(&format!("Generated: {}\n\n", chrono::Local::now().format("%Y-%m-%d %H:%M:%S")));
        content.push_str("| ID | Type | Source | Destination | Size (Bytes) | Status | Details / Error |\n");
        content.push_str("|---|---|---|---|---|---|---|\n");

        // Table cells must not contain pipes or line breaks.
        let cell = |v: &str| v.replace('|', "\\|").replace(['\r', '\n'], " ");
        for log in history {
            let type_str = if log.is_upload { "Upload" } else { "Download" };
            let size_str = log.total_bytes.map(|s| s.to_string()).unwrap_or_else(|| "—".to_string());
            let error_str = log.error.as_deref().map(cell).unwrap_or_else(|| "—".to_string());
            content.push_str(&format!(
                "| `{}` | {} | `{}` | `{}` | {} | **{}** | {} |\n",
                log.id,
                type_str,
                cell(&log.source_path),
                cell(&log.dest_path),
                size_str,
                cell(&log.status),
                error_str
            ));
        }

        content.push_str(&format!("\n{} transfer(s) listed.\n", count));

        std::fs::write(path, content).map_err(|e| e.to_string())?;
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Migrate files directly between two connections (can be local or remote).
#[tauri::command]
pub async fn migrate_folders(
    state: State<'_, AppState>,
    window: Window,
    src_conn_id: Option<String>,
    src_path: String,
    dest_conn_id: Option<String>,
    dest_path: String,
    delete_source: bool,
    skip_unchanged: Option<bool>,
    concurrency: Option<u32>,
    exclude: Option<Vec<String>>,
) -> Result<String, String> {
    let dir_options = DirOptions {
        skip_unchanged: skip_unchanged.unwrap_or(false),
        concurrency: concurrency.unwrap_or(4) as usize,
        exclude: exclude.unwrap_or_default(),
        ..DirOptions::default()
    };
    let src_active = match src_conn_id {
        Some(ref id) => Some(get_connection(&state, id).await.map_err(|e| format!("Source: {}", e))?),
        None => None,
    };
    let dest_active = match dest_conn_id {
        Some(ref id) => {
            super::file_ops::check_write_freeze(&state, id).await?;
            Some(get_connection(&state, id).await.map_err(|e| format!("Destination: {}", e))?)
        }
        None => None,
    };

    let transfer_id = uuid::Uuid::new_v4().to_string();
    let is_upload = src_conn_id.is_none();
    // The server side of the move (the destination when both are servers).
    let tx = spawn_progress_forwarder(&window, dest_conn_id.clone().or_else(|| src_conn_id.clone()));
    let _ = tx.send(queued_event(&transfer_id, &src_path, &dest_path, is_upload));

    let pool = state.get_db().await.ok();
    let settings = load_transfer_settings(pool.as_ref()).await;
    let ctrl = register_controller(&state, &transfer_id, &settings).await;
    let controllers = state.transfer_controllers.clone();
    let semaphore = state.transfer_semaphore.clone();
    let tid = transfer_id.clone();
    let win = window.clone();

    tokio::spawn(async move {
        let _permit = semaphore.acquire_owned().await.ok();
        let local_src = LocalProvider::new();
        let local_dest = LocalProvider::new();

        let src_guard = match src_active {
            Some(ref conn) => Some(conn.provider.read().await),
            None => None,
        };
        let dest_guard = match dest_active {
            Some(ref conn) => Some(conn.provider.read().await),
            None => None,
        };
        let src_prov: &dyn TransferProvider = match src_guard {
            Some(ref g) => &***g,
            None => &local_src,
        };
        let dest_prov: &dyn TransferProvider = match dest_guard {
            Some(ref g) => &***g,
            None => &local_dest,
        };

        let entry = src_prov.stat(&src_path).await.ok();
        let is_dir = entry.as_ref().map(|e| e.entry_type == EntryType::Directory).unwrap_or(false);
        let size = entry.as_ref().filter(|_| !is_dir).and_then(|e| e.size);

        let engine = TransferEngine::new();
        let (mut result, report) = run_transfer(
            &engine, src_prov, dest_prov, &src_path, &dest_path, is_dir, size.unwrap_or(0), &settings, &tid, tx.clone(), &ctrl,
            dir_options,
        )
        .await;
        // Move semantics: delete the source only after a complete copy, and
        // never with something in it that was not copied (it would be lost).
        let not_copied = report.as_ref().and_then(|r| r.not_copied());
        emit_report(&win, &tid, report);
        if let (true, true, Some(what)) = (result.is_ok(), delete_source, &not_copied) {
            result = Err(format!("Copied. The original was kept because some of it was not copied ({}).", what));
        }
        if result.is_ok() && delete_source && !ctrl.is_cancelled.load(Ordering::Relaxed) {
            let removed = if is_dir {
                src_prov.rmdir(&src_path, true).await
            } else {
                src_prov.delete_file(&src_path).await
            };
            if let Err(e) = removed {
                result = Err(format!("Copied, but deleting the source failed: {}", e));
            }
        }
        drop(src_guard);
        drop(dest_guard);

        finish_transfer(&controllers, &ctrl, pool.as_ref(), &tx, "migration", &tid, &src_path, &dest_path, is_upload, size, &result).await;
    });

    Ok(transfer_id)
}

/// What a migration would copy: file counts and sizes, and how many files
/// the destination already has unchanged. Nothing is created or copied.
#[tauri::command]
pub async fn preview_migration(
    state: State<'_, AppState>,
    src_conn_id: Option<String>,
    src_path: String,
    dest_conn_id: Option<String>,
    dest_path: String,
    skip_unchanged: bool,
    exclude: Option<Vec<String>>,
) -> Result<DirPreview, String> {
    let src_active = match src_conn_id {
        Some(ref id) => Some(get_connection(&state, id).await.map_err(|e| format!("Source: {}", e))?),
        None => None,
    };
    let dest_active = match dest_conn_id {
        Some(ref id) => Some(get_connection(&state, id).await.map_err(|e| format!("Destination: {}", e))?),
        None => None,
    };
    let local_src = LocalProvider::new();
    let local_dest = LocalProvider::new();
    let src_guard = match src_active {
        Some(ref conn) => Some(conn.provider.read().await),
        None => None,
    };
    let dest_guard = match dest_active {
        Some(ref conn) => Some(conn.provider.read().await),
        None => None,
    };
    let src_prov: &dyn TransferProvider = match src_guard {
        Some(ref g) => &***g,
        None => &local_src,
    };
    let dest_prov: &dyn TransferProvider = match dest_guard {
        Some(ref g) => &***g,
        None => &local_dest,
    };

    let entry = src_prov.stat(&src_path).await.map_err(|e| format!("Source: {}", e))?;
    if entry.entry_type != EntryType::Directory {
        let size = entry.size.unwrap_or(0);
        let unchanged = skip_unchanged
            && dest_prov
                .stat(&dest_path)
                .await
                .map(|d| d.size == Some(size))
                .unwrap_or(false);
        return Ok(DirPreview {
            files: 1,
            bytes: size,
            to_copy: if unchanged { 0 } else { 1 },
            bytes_to_copy: if unchanged { 0 } else { size },
            unchanged: unchanged as usize,
            links_skipped: 0,
            excluded: 0,
        });
    }
    TransferEngine::new()
        .preview_dir(src_prov, dest_prov, &src_path, &dest_path, skip_unchanged, &exclude.unwrap_or_default())
        .await
        .map_err(|e| e.to_string())
}
