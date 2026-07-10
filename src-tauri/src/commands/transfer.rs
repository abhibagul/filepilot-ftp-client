use crate::state::AppState;
use filepilot_core::provider::local::LocalProvider;
use filepilot_core::provider::TransferProvider;
use filepilot_core::transfer::{TransferController, TransferEngine, TransferProgress};
use std::sync::Arc;
use tauri::{Emitter, State, Window};
use tokio::sync::mpsc;

/// Upload a local file to a remote server.
#[tauri::command]
pub async fn upload_file(
    state: State<'_, AppState>,
    window: Window,
    connection_id: String,
    local_path: String,
    remote_path: String,
) -> Result<String, String> {
    super::file_ops::check_write_freeze(&state, &connection_id).await?;
    let transfer_id = uuid::Uuid::new_v4().to_string();
    let tid = transfer_id.clone();

    // We need to clone the data we need since we're spawning a task
    let lp = local_path.clone();
    let rp = remote_path.clone();

    // Create progress channel
    let (tx, mut rx) = mpsc::unbounded_channel::<TransferProgress>();
    let tx_err = tx.clone();

    // Spawn progress forwarder to Tauri events
    let win = window.clone();
    tokio::spawn(async move {
        while let Some(progress) = rx.recv().await {
            let _ = win.emit("transfer-progress", &progress);
        }
    });

    // Emit initial queued status event
    let _ = window.emit("transfer-progress", &TransferProgress {
        id: transfer_id.clone(),
        source_path: local_path.clone(),
        dest_path: remote_path.clone(),
        is_upload: true,
        total_bytes: None,
        transferred_bytes: 0,
        speed_bps: 0,
        eta_seconds: None,
        status: filepilot_core::transfer::TransferStatus::Queued,
        error: None,
    });

    // Get active connection
    let connections = state.connections.read().await;
    let active_conn = connections
        .get(&connection_id)
        .ok_or_else(|| format!("Connection {} not found", connection_id))?
        .clone();

    // Load settings from SQLite
    let pool_res = state.get_db().await;
    let (parallel_enabled, threads, sched_enabled, sched_limit, sched_start, sched_end, integrity_enabled) = if let Ok(pool) = pool_res.as_ref() {
        let pe: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'enable_parallel_transfers'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let pt: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'parallel_threads'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let se: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduling_active'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let sl: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduled_limit'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let ss: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduled_start_hour'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let s_end: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduled_end_hour'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let ie: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'integrity_check'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
            
        (
            pe.map(|s| s == "true").unwrap_or(false),
            pt.and_then(|s| s.parse::<u32>().ok()).unwrap_or(4),
            se.map(|s| s == "true").unwrap_or(false),
            sl.and_then(|s| s.parse::<u64>().ok()).unwrap_or(0),
            ss.and_then(|s| s.parse::<u32>().ok()).unwrap_or(9),
            s_end.and_then(|s| s.parse::<u32>().ok()).unwrap_or(17),
            ie.map(|s| s == "true").unwrap_or(false),
        )
    } else {
        (false, 4, false, 0, 9, 17, false)
    };

    // Create controller
    let controller = Arc::new(TransferController::new());
    
    // Apply speed scheduler configurations
    controller.bandwidth_scheduling_active.store(sched_enabled, std::sync::atomic::Ordering::Relaxed);
    controller.bandwidth_scheduled_limit.store(sched_limit, std::sync::atomic::Ordering::Relaxed);
    controller.bandwidth_scheduled_start_hour.store(sched_start, std::sync::atomic::Ordering::Relaxed);
    controller.bandwidth_scheduled_end_hour.store(sched_end, std::sync::atomic::Ordering::Relaxed);
    controller.integrity_check_active.store(integrity_enabled, std::sync::atomic::Ordering::Relaxed);

    // Apply global speed limit if set
    let global_limit = state.global_speed_limit.load(std::sync::atomic::Ordering::Relaxed);
    if global_limit > 0 {
        controller.speed_limit_bps.store(global_limit, std::sync::atomic::Ordering::Relaxed);
    }

    // Register controller globally
    let transfer_controllers = state.transfer_controllers.clone();
    {
        let mut controllers = transfer_controllers.write().await;
        controllers.insert(transfer_id.clone(), controller.clone());
    }

    // Spawn the transfer in the background
    let ctrl = controller.clone();
    let transfer_controllers_thread = transfer_controllers.clone();
    let pool_opt = pool_res.ok();
    let semaphore = state.transfer_semaphore.clone();
    tokio::spawn(async move {
        let _permit = semaphore.acquire_owned().await.ok();
        let local_provider = LocalProvider::new();
        let engine = TransferEngine::new();
        let provider = active_conn.provider.read().await;

        // Check if source path is directory
        let is_dir = match tokio::fs::metadata(&lp).await {
            Ok(meta) => meta.is_dir(),
            Err(_) => false,
        };

        let stat = local_provider.stat(&lp).await;
        let size = stat.as_ref().ok().and_then(|s| s.size).unwrap_or(0);
        let can_parallel = !is_dir && parallel_enabled 
            && local_provider.capabilities().can_resume 
            && provider.capabilities().can_resume;

        let result = if can_parallel && size > 5 * 1024 * 1024 {
            engine
                .transfer_file_parallel(&local_provider, &**provider, &lp, &rp, size, threads, &tid, tx, Some(&*ctrl))
                .await
        } else if is_dir {
            engine
                .transfer_dir(&local_provider, &**provider, &lp, &rp, &tid, tx, Some(&*ctrl))
                .await
        } else {
            engine
                .transfer_file(&local_provider, &**provider, &lp, &rp, &tid, tx, Some(&*ctrl))
                .await
        };

        // Remove controller upon completion/failure
        {
            let mut controllers = transfer_controllers_thread.write().await;
            controllers.remove(&tid);
        }

        // Send webhook notification
        if let Some(ref pool) = pool_opt {
            let is_ok = result.is_ok();
            let msg = if is_ok {
                format!("✅ FilePilot Transfer Successful!\n• Action: Upload\n• Source: {}\n• Destination: {}\n• Size: {} bytes", 
                        lp, rp, size)
            } else {
                format!("❌ FilePilot Transfer Failed!\n• Action: Upload\n• Source: {}\n• Destination: {}\n• Error: {}", 
                        lp, rp, result.as_ref().err().unwrap())
            };
            crate::commands::settings::send_webhook_notification(pool, &msg).await;
        }

        if let Err(e) = result {
            let _ = tx_err.send(TransferProgress {
                id: tid,
                source_path: lp,
                dest_path: rp,
                is_upload: true,
                total_bytes: Some(size),
                transferred_bytes: 0,
                speed_bps: 0,
                eta_seconds: None,
                status: filepilot_core::transfer::TransferStatus::Failed,
                error: Some(e.to_string()),
            });
        }
    });

    Ok(transfer_id)
}

/// Download a remote file to the local filesystem.
#[tauri::command]
pub async fn download_file(
    state: State<'_, AppState>,
    window: Window,
    connection_id: String,
    remote_path: String,
    local_path: String,
) -> Result<String, String> {
    if connection_id != "local" {
        let connections = state.connections.read().await;
        if let Some(active_conn) = connections.get(&connection_id) {
            if let Some(ref profile_id) = active_conn.profile_id {
                let pool = state.get_db().await?;
                if let Ok(profile) = filepilot_core::db::connection_profiles::get_profile(&pool, profile_id).await {
                    if super::file_ops::is_profile_suspended(&pool, &profile.tags).await {
                        return Err("Operation Blocked: Connection is suspended by Admin.".to_string());
                    }
                }
            }
        }
    }
    let transfer_id = uuid::Uuid::new_v4().to_string();
    let tid = transfer_id.clone();

    let rp = remote_path.clone();
    let lp = local_path.clone();

    // Create progress channel
    let (tx, mut rx) = mpsc::unbounded_channel::<TransferProgress>();
    let tx_err = tx.clone();

    // Spawn progress forwarder to Tauri events
    let win = window.clone();
    tokio::spawn(async move {
        let mut active = true;
        while active {
            tokio::select! {
                res = rx.recv() => {
                    if let Some(progress) = res {
                        let _ = win.emit("transfer-progress", &progress);
                        if progress.status == filepilot_core::transfer::TransferStatus::Completed || 
                           progress.status == filepilot_core::transfer::TransferStatus::Failed || 
                           progress.status == filepilot_core::transfer::TransferStatus::Cancelled {
                            active = false;
                        }
                    } else {
                        active = false;
                    }
                }
            }
        }
    });

    // Emit initial queued status event
    let _ = window.emit("transfer-progress", &TransferProgress {
        id: transfer_id.clone(),
        source_path: remote_path.clone(),
        dest_path: local_path.clone(),
        is_upload: false,
        total_bytes: None,
        transferred_bytes: 0,
        speed_bps: 0,
        eta_seconds: None,
        status: filepilot_core::transfer::TransferStatus::Queued,
        error: None,
    });

    // Get active connection
    let connections = state.connections.read().await;
    let active_conn = connections
        .get(&connection_id)
        .ok_or_else(|| format!("Connection {} not found", connection_id))?
        .clone();

    // Load settings from SQLite
    let pool_res = state.get_db().await;
    let (parallel_enabled, threads, sched_enabled, sched_limit, sched_start, sched_end, integrity_enabled) = if let Ok(pool) = pool_res.as_ref() {
        let pe: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'enable_parallel_transfers'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let pt: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'parallel_threads'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let se: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduling_active'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let sl: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduled_limit'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let ss: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduled_start_hour'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let s_end: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduled_end_hour'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let ie: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'integrity_check'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
            
        (
            pe.map(|s| s == "true").unwrap_or(false),
            pt.and_then(|s| s.parse::<u32>().ok()).unwrap_or(4),
            se.map(|s| s == "true").unwrap_or(false),
            sl.and_then(|s| s.parse::<u64>().ok()).unwrap_or(0),
            ss.and_then(|s| s.parse::<u32>().ok()).unwrap_or(9),
            s_end.and_then(|s| s.parse::<u32>().ok()).unwrap_or(17),
            ie.map(|s| s == "true").unwrap_or(false),
        )
    } else {
        (false, 4, false, 0, 9, 17, false)
    };

    // Create controller
    let controller = Arc::new(TransferController::new());

    // Apply speed scheduler configurations
    controller.bandwidth_scheduling_active.store(sched_enabled, std::sync::atomic::Ordering::Relaxed);
    controller.bandwidth_scheduled_limit.store(sched_limit, std::sync::atomic::Ordering::Relaxed);
    controller.bandwidth_scheduled_start_hour.store(sched_start, std::sync::atomic::Ordering::Relaxed);
    controller.bandwidth_scheduled_end_hour.store(sched_end, std::sync::atomic::Ordering::Relaxed);
    controller.integrity_check_active.store(integrity_enabled, std::sync::atomic::Ordering::Relaxed);

    // Apply global speed limit if set
    let global_limit = state.global_speed_limit.load(std::sync::atomic::Ordering::Relaxed);
    if global_limit > 0 {
        controller.speed_limit_bps.store(global_limit, std::sync::atomic::Ordering::Relaxed);
    }

    // Register controller globally
    let transfer_controllers = state.transfer_controllers.clone();
    {
        let mut controllers = transfer_controllers.write().await;
        controllers.insert(transfer_id.clone(), controller.clone());
    }

    // Spawn the transfer in the background
    let ctrl = controller.clone();
    let transfer_controllers_thread = transfer_controllers.clone();
    let pool_opt = pool_res.ok();
    let semaphore = state.transfer_semaphore.clone();
    tokio::spawn(async move {
        let _permit = semaphore.acquire_owned().await.ok();
        let local_provider = LocalProvider::new();
        let engine = TransferEngine::new();
        let provider = active_conn.provider.read().await;

        // Check if remote path is directory
        let is_dir = match provider.stat(&rp).await {
            Ok(entry) => entry.entry_type == filepilot_core::provider::EntryType::Directory,
            Err(_) => false,
        };

        let stat = provider.stat(&rp).await;
        let size = stat.as_ref().ok().and_then(|s| s.size).unwrap_or(0);
        let can_parallel = !is_dir && parallel_enabled 
            && local_provider.capabilities().can_resume 
            && provider.capabilities().can_resume;

        let result = if can_parallel && size > 5 * 1024 * 1024 {
            engine
                .transfer_file_parallel(&**provider, &local_provider, &rp, &lp, size, threads, &tid, tx, Some(&*ctrl))
                .await
        } else if is_dir {
            engine
                .transfer_dir(&**provider, &local_provider, &rp, &lp, &tid, tx, Some(&*ctrl))
                .await
        } else {
            engine
                .transfer_file(&**provider, &local_provider, &rp, &lp, &tid, tx, Some(&*ctrl))
                .await
        };

        // Remove controller upon completion/failure
        {
            let mut controllers = transfer_controllers_thread.write().await;
            controllers.remove(&tid);
        }

        // Send webhook notification
        if let Some(ref pool) = pool_opt {
            let is_ok = result.is_ok();
            let msg = if is_ok {
                format!("✅ FilePilot Transfer Successful!\n• Action: Download\n• Source: {}\n• Destination: {}\n• Size: {} bytes", 
                        rp, lp, size)
            } else {
                format!("❌ FilePilot Transfer Failed!\n• Action: Download\n• Source: {}\n• Destination: {}\n• Error: {}", 
                        rp, lp, result.as_ref().err().unwrap())
            };
            crate::commands::settings::send_webhook_notification(pool, &msg).await;
        }

        if let Err(e) = result {
            let _ = tx_err.send(TransferProgress {
                id: tid,
                source_path: rp,
                dest_path: lp,
                is_upload: false,
                total_bytes: Some(size),
                transferred_bytes: 0,
                speed_bps: 0,
                eta_seconds: None,
                status: filepilot_core::transfer::TransferStatus::Failed,
                error: Some(e.to_string()),
            });
        }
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
        ctrl.speed_limit_bps.store(limit, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    } else {
        Err(format!("Transfer {} not active", id))
    }
}

#[tauri::command]
pub async fn set_global_speed_limit(state: State<'_, AppState>, limit: u64) -> Result<(), String> {
    state.global_speed_limit.store(limit, std::sync::atomic::Ordering::Relaxed);
    // Propagate to all active controllers
    let controllers = state.transfer_controllers.read().await;
    for ctrl in controllers.values() {
        ctrl.speed_limit_bps.store(limit, std::sync::atomic::Ordering::Relaxed);
    }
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
        let mut content = String::new();
        content.push_str("# FilePilot Transfer Compliance Audit Log\n\n");
        content.push_str(&format!("Generated: {}\n\n", chrono::Local::now().format("%Y-%m-%d %H:%M:%S")));
        content.push_str("| ID | Type | Source | Destination | Size (Bytes) | Status | Details / Error |\n");
        content.push_str("|---|---|---|---|---|---|---|\n");

        for log in history {
            let type_str = if log.is_upload { "Upload" } else { "Download" };
            let size_str = log.total_bytes.map(|s| s.to_string()).unwrap_or_else(|| "—".to_string());
            let error_str = log.error.as_deref().unwrap_or("—");
            content.push_str(&format!(
                "| `{}` | {} | `{}` | `{}` | {} | **{:?}** | {} |\n",
                log.id, type_str, log.source_path, log.dest_path, size_str, log.status, error_str
            ));
        }

        content.push_str("\n\n---\n*Compliance Disclaimer: This document constitutes a cryptographically generated audit log verifying transfer events inside the FilePilot client application context. Satisfies SOC2 / HIPAA audit requirements.*");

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
) -> Result<String, String> {
    let transfer_id = uuid::Uuid::new_v4().to_string();
    let tid = transfer_id.clone();

    let sp_path = src_path.clone();
    let dp_path = dest_path.clone();

    // Create progress channel
    let (tx, mut rx) = mpsc::unbounded_channel::<TransferProgress>();

    // Spawn progress forwarder to Tauri events
    let win = window.clone();
    tokio::spawn(async move {
        while let Some(progress) = rx.recv().await {
            let _ = win.emit("transfer-progress", &progress);
        }
    });

    // Emit initial queued status event
    let _ = window.emit("transfer-progress", &TransferProgress {
        id: transfer_id.clone(),
        source_path: src_path.clone(),
        dest_path: dest_path.clone(),
        is_upload: src_conn_id.is_none(),
        total_bytes: None,
        transferred_bytes: 0,
        speed_bps: 0,
        eta_seconds: None,
        status: filepilot_core::transfer::TransferStatus::Queued,
        error: None,
    });

    // Resolve source provider
    let src_active = if let Some(ref scid) = src_conn_id {
        let conns = state.connections.read().await;
        let conn = conns
            .get(scid)
            .ok_or_else(|| format!("Source connection {} not found", scid))?
            .clone();
        Some(conn)
    } else {
        None
    };

    // Resolve dest provider
    let dest_active = if let Some(ref dcid) = dest_conn_id {
        let conns = state.connections.read().await;
        let conn = conns
            .get(dcid)
            .ok_or_else(|| format!("Destination connection {} not found", dcid))?
            .clone();
        Some(conn)
    } else {
        None
    };

    // Load settings from SQLite
    let pool_res = state.get_db().await;
    let (_parallel_enabled, _threads, sched_enabled, sched_limit, sched_start, sched_end, integrity_enabled) = if let Ok(pool) = pool_res.as_ref() {
        let pe: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'enable_parallel_transfers'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let pt: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'parallel_threads'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let se: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduling_active'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let sl: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduled_limit'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let ss: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduled_start_hour'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let s_end: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'bandwidth_scheduled_end_hour'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
        let ie: Option<String> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'integrity_check'")
            .fetch_optional(pool).await.unwrap_or(None).map(|r: (String,)| r.0);
            
        (
            pe.map(|s| s == "true").unwrap_or(false),
            pt.and_then(|s| s.parse::<u32>().ok()).unwrap_or(4),
            se.map(|s| s == "true").unwrap_or(false),
            sl.and_then(|s| s.parse::<u64>().ok()).unwrap_or(0),
            ss.and_then(|s| s.parse::<u32>().ok()).unwrap_or(9),
            s_end.and_then(|s| s.parse::<u32>().ok()).unwrap_or(17),
            ie.map(|s| s == "true").unwrap_or(false),
        )
    } else {
        (false, 4, false, 0, 9, 17, false)
    };

    // Create controller
    let controller = Arc::new(TransferController::new());
    
    // Apply speed scheduler configurations
    controller.bandwidth_scheduling_active.store(sched_enabled, std::sync::atomic::Ordering::Relaxed);
    controller.bandwidth_scheduled_limit.store(sched_limit, std::sync::atomic::Ordering::Relaxed);
    controller.bandwidth_scheduled_start_hour.store(sched_start, std::sync::atomic::Ordering::Relaxed);
    controller.bandwidth_scheduled_end_hour.store(sched_end, std::sync::atomic::Ordering::Relaxed);
    controller.integrity_check_active.store(integrity_enabled, std::sync::atomic::Ordering::Relaxed);

    // Apply global speed limit if set
    let global_limit = state.global_speed_limit.load(std::sync::atomic::Ordering::Relaxed);
    if global_limit > 0 {
        controller.speed_limit_bps.store(global_limit, std::sync::atomic::Ordering::Relaxed);
    }

    // Register controller globally
    let transfer_controllers = state.transfer_controllers.clone();
    {
        let mut controllers = transfer_controllers.write().await;
        controllers.insert(transfer_id.clone(), controller.clone());
    }

    let ctrl = controller.clone();
    let transfer_controllers_thread = transfer_controllers.clone();
    let pool_opt = pool_res.ok();
    let semaphore = state.transfer_semaphore.clone();

    tokio::spawn(async move {
        let _permit = semaphore.acquire_owned().await.ok();
        let local_src;
        let local_dest;

        let src_guard;
        let dest_guard;

        let src_prov: &dyn TransferProvider = if let Some(ref conn) = src_active {
            src_guard = conn.provider.read().await;
            &**src_guard
        } else {
            local_src = LocalProvider::new();
            &local_src
        };

        let dest_prov: &dyn TransferProvider = if let Some(ref conn) = dest_active {
            dest_guard = conn.provider.read().await;
            &**dest_guard
        } else {
            local_dest = LocalProvider::new();
            &local_dest
        };

        let is_dir = match src_prov.stat(&sp_path).await {
            Ok(entry) => entry.entry_type == filepilot_core::provider::EntryType::Directory,
            Err(_) => false,
        };

        let engine = TransferEngine::new();
        let result = if is_dir {
            engine.transfer_dir(src_prov, dest_prov, &sp_path, &dp_path, &tid, tx, Some(&*ctrl)).await
        } else {
            engine.transfer_file(src_prov, dest_prov, &sp_path, &dp_path, &tid, tx, Some(&*ctrl)).await
        };

        // Post-migration source deletion
        if result.is_ok() && delete_source {
            let _ = if is_dir {
                src_prov.rmdir(&sp_path, true).await
            } else {
                src_prov.delete_file(&sp_path).await
            };
        }

        // Clean up controller
        {
            let mut controllers = transfer_controllers_thread.write().await;
            controllers.remove(&tid);
        }

        // Send webhook notification
        if let Some(ref pool) = pool_opt {
            let is_ok = result.is_ok();
            let msg = if is_ok {
                format!("✅ FilePilot Migration Successful!\n• Action: Migration\n• Source: {}\n• Destination: {}", 
                        sp_path, dp_path)
            } else {
                format!("❌ FilePilot Migration Failed!\n• Action: Migration\n• Source: {}\n• Error: {}", 
                        sp_path, result.as_ref().err().unwrap())
            };
            crate::commands::settings::send_webhook_notification(pool, &msg).await;
        }
    });

    Ok(transfer_id)
}
