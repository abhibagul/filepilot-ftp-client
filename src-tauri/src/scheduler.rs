//! Scheduled folder copies ("jobs") that run in the background while the
//! app is open. A job copies new and changed files from a source folder to a
//! destination folder on a cron schedule written in local time.

use crate::state::AppState;
use chrono::{DateTime, Local, Utc};
use cron::Schedule;
use filepilot_core::db::connection_profiles;
use filepilot_core::provider::local::LocalProvider;
use filepilot_core::provider::registry::ProviderRegistry;
use filepilot_core::provider::{ConnectionConfig, TransferProvider};
use filepilot_core::transfer::{DirOptions, DirReport, TransferEngine, TransferProgress, TransferStatus, CANCELLED_MESSAGE};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Arc;
use tauri::Emitter;
use tracing::{error, info};

#[derive(Debug, sqlx::FromRow, Serialize, Deserialize, Clone)]
pub struct SyncJob {
    pub id: String,
    pub name: String,
    pub source_profile: Option<String>,
    pub source_path: String,
    pub dest_profile: Option<String>,
    pub dest_path: String,
    pub direction: String,
    pub schedule: String,
    pub enabled: i64,
    pub last_run: Option<String>,
    pub created_at: String,
    /// "success", "partial" (some files failed), "failed" or "cancelled".
    #[sqlx(default)]
    pub last_status: Option<String>,
    #[sqlx(default)]
    pub last_message: Option<String>,
    #[sqlx(default)]
    pub last_duration_ms: Option<i64>,
    /// [`JobOptions`] as JSON.
    #[sqlx(default)]
    pub options: Option<String>,
}

/// How a job copies.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobOptions {
    /// Leave files alone that the destination already has (same size, not
    /// older). On by default: a backup should only send what changed.
    #[serde(default = "default_true")]
    pub skip_unchanged: bool,
    #[serde(default = "default_concurrency")]
    pub concurrency: u32,
    /// Exclude patterns (see `filepilot_core::glob`).
    #[serde(default)]
    pub exclude: Vec<String>,
}

fn default_true() -> bool {
    true
}
fn default_concurrency() -> u32 {
    4
}

impl Default for JobOptions {
    fn default() -> Self {
        Self { skip_unchanged: true, concurrency: 4, exclude: Vec::new() }
    }
}

impl SyncJob {
    pub fn job_options(&self) -> JobOptions {
        self.options
            .as_deref()
            .and_then(|o| serde_json::from_str(o).ok())
            .unwrap_or_default()
    }
}

// ── Schedules ──────────────────────────────────────────────────────────

const DAY_NAMES: [&str; 7] = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/// Standard cron numbers weekdays 0–6 from Sunday (7 is Sunday too); the
/// `cron` crate numbers them 1–7. Names mean the same to both, so turn the
/// numbers into names.
fn weekday_field_to_names(field: &str) -> Result<String, String> {
    let name = |n: &str| -> Result<String, String> {
        match n.parse::<usize>() {
            Ok(d) if d <= 7 => Ok(DAY_NAMES[d % 7].to_string()),
            Ok(_) => Err(format!("Day of week {} is out of range (0-7)", n)),
            Err(_) => Ok(n.to_string()), // already a name, or "*"
        }
    };
    let mut parts = Vec::new();
    for part in field.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((r, s)) => (r, Some(s)),
            None => (part, None),
        };
        let converted = match range.split_once('-') {
            // "1-7" (Monday to Sunday) would become MON-SUN, which runs
            // backwards: split off the Sunday.
            Some((a, "7")) if a != "0" && a != "7" => format!("{}-SAT,SUN", name(a)?),
            Some((a, b)) => format!("{}-{}", name(a)?, name(b)?),
            None => name(range)?,
        };
        if let Some(step) = step {
            if converted.contains(',') {
                return Err(format!("Unsupported day-of-week step: {}", part));
            }
            parts.push(format!("{}/{}", converted, step));
        } else {
            parts.push(converted);
        }
    }
    Ok(parts.join(","))
}

/// Parse a schedule: standard 5-field cron ("minute hour day month weekday",
/// local time) or the 6/7-field form with seconds.
pub fn parse_schedule(expr: &str) -> Result<Schedule, String> {
    let fields: Vec<&str> = expr.split_whitespace().collect();
    let normalized = match fields.len() {
        5 => format!(
            "0 {} {} {} {} {}",
            fields[0],
            fields[1],
            fields[2],
            fields[3],
            weekday_field_to_names(fields[4])?
        ),
        6 | 7 => fields.join(" "),
        _ => return Err("A schedule needs 5 fields: minute hour day-of-month month day-of-week".to_string()),
    };
    Schedule::from_str(&normalized).map_err(|e| format!("Invalid schedule '{}': {}", expr, e))
}

/// The next `count` run times of a schedule.
pub fn next_runs(expr: &str, count: usize) -> Result<Vec<DateTime<Local>>, String> {
    Ok(parse_schedule(expr)?.upcoming(Local).take(count).collect())
}

// ── Background loop ────────────────────────────────────────────────────

pub fn start_scheduler(state: AppState, app_handle: tauri::AppHandle) {
    tokio::spawn(async move {
        info!("Starting background sync scheduler loop...");
        loop {
            tokio::time::sleep(tokio::time::Duration::from_secs(15)).await;
            if let Err(e) = tick_scheduler(&state, &app_handle).await {
                error!("Scheduler tick error: {}", e);
            }
        }
    });
}

async fn tick_scheduler(state: &AppState, app_handle: &tauri::AppHandle) -> Result<(), String> {
    let pool = state.get_db().await?;
    let jobs: Vec<SyncJob> = sqlx::query_as("SELECT * FROM sync_jobs WHERE enabled = 1")
        .fetch_all(&pool)
        .await
        .map_err(|e| e.to_string())?;
    let now = Utc::now();

    for job in jobs {
        let sched = match parse_schedule(&job.schedule) {
            Ok(s) => s,
            Err(e) => {
                error!("Job {}: {}", job.id, e);
                continue;
            }
        };
        // A job that never ran counts from its creation, so it first runs at
        // its next scheduled time rather than right after being created. A
        // run missed while the app was closed happens once at the next start.
        let reference = job
            .last_run
            .as_deref()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&Utc)))
            .or_else(|| {
                chrono::NaiveDateTime::parse_from_str(&job.created_at, "%Y-%m-%d %H:%M:%S")
                    .ok()
                    .map(|n| n.and_utc())
            });
        let is_due = match reference {
            Some(since) => sched
                .after(&since.with_timezone(&Local))
                .next()
                .is_some_and(|next_run| next_run.with_timezone(&Utc) <= now),
            None => true,
        };
        if is_due {
            if running_jobs().lock().unwrap_or_else(|e| e.into_inner()).contains_key(&job.id) {
                info!("Scheduled job '{}' is still running; skipping this run", job.name);
                // Count the missed run as done so it is not started the
                // moment the current one ends.
                let _ = sqlx::query("UPDATE sync_jobs SET last_run = ? WHERE id = ?")
                    .bind(now.to_rfc3339())
                    .bind(&job.id)
                    .execute(&pool)
                    .await;
                continue;
            }
            info!("Scheduled job '{}' ({}) is due", job.name, job.id);
            if let Err(e) = start_job(state.clone(), app_handle.clone(), job).await {
                error!("Could not start scheduled job: {}", e);
            }
        }
    }
    Ok(())
}

/// Running jobs: job id → transfer id (shown in the Transfers panel).
pub fn running_jobs() -> &'static std::sync::Mutex<HashMap<String, String>> {
    static RUNNING: std::sync::OnceLock<std::sync::Mutex<HashMap<String, String>>> = std::sync::OnceLock::new();
    RUNNING.get_or_init(Default::default)
}

/// Removes the job from the running set when the run ends (even on panic).
struct RunningGuard(String);

impl Drop for RunningGuard {
    fn drop(&mut self) {
        running_jobs().lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
    }
}

/// Start a run of `job` in the background. Returns the transfer id it runs
/// under (cancel or pause it like any transfer).
pub async fn start_job(state: AppState, app_handle: tauri::AppHandle, job: SyncJob) -> Result<String, String> {
    start_job_with(state, app_handle, job, true).await
}

/// Like [`start_job`]; `saved` is false for a sync a workflow runs, which has
/// no row in `sync_jobs` and sends no job webhook (the workflow has its own
/// steps for that).
pub async fn start_job_with(state: AppState, app_handle: tauri::AppHandle, job: SyncJob, saved: bool) -> Result<String, String> {
    let transfer_id = uuid::Uuid::new_v4().to_string();
    {
        let mut running = running_jobs().lock().unwrap_or_else(|e| e.into_inner());
        if running.contains_key(&job.id) {
            return Err(format!("'{}' is already running", job.name));
        }
        running.insert(job.id.clone(), transfer_id.clone());
    }
    let guard = RunningGuard(job.id.clone());

    // Record the start now, so the next tick does not start it again.
    let pool = state.get_db().await?;
    if saved {
        let _ = sqlx::query("UPDATE sync_jobs SET last_run = ? WHERE id = ?")
            .bind(Utc::now().to_rfc3339())
            .bind(&job.id)
            .execute(&pool)
            .await;
    }

    let id = transfer_id.clone();
    tokio::spawn(async move {
        let _guard = guard;
        execute_sync_job(job, state, app_handle, id, saved).await;
    });
    Ok(transfer_id)
}

/// Connect a saved profile for a scheduled job.
async fn connect_profile(
    state: &AppState,
    pool: &sqlx::SqlitePool,
    profile_id: &str,
    is_destination: bool,
) -> Result<Box<dyn TransferProvider>, String> {
    let side = if is_destination { "destination" } else { "source" };
    let profile = connection_profiles::get_profile(pool, profile_id)
        .await
        .map_err(|_| format!("The {} connection of this job was deleted; edit the job to choose another", side))?;
    is_profile_suspended_or_frozen(pool, &profile.tags, is_destination)
        .await
        .map_err(|e| format!("Sync {} error: {}", side, e))?;

    let password = match profile.credential_id {
        Some(ref id) => crate::secrets::read_stored_secret(state, pool, id)
            .await?
            .ok_or_else(|| format!("The saved password for the {} profile '{}' is missing from the keychain", side, profile.name))
            .map(Some)?,
        None => None,
    };
    let mut options = profile.options.clone();
    crate::commands::profiles::hydrate_secret_options(state, pool, &profile.id, &mut options).await?;
    crate::commands::oauth::prepare_drive_options(pool, profile.protocol, Some(&profile.id), &mut options).await;
    let route = filepilot_core::routes::apply_saved(pool, Some(&profile.id), profile.protocol, &mut options).await?;
    let route_options = options.clone();

    let config = ConnectionConfig {
        protocol: profile.protocol,
        host: profile.host.clone(),
        port: profile.port,
        username: profile.username.clone(),
        credential_id: password,
        options,
    };
    let mut prov = ProviderRegistry::create(config.protocol).map_err(|e| format!("Create {} provider: {}", side, e))?;
    prov.connect(&config)
        .await
        .map_err(|e| format!("Could not connect to the {} '{}': {}", side, profile.name, filepilot_core::routes::explain(route.as_deref(), &route_options, e.to_string())))?;
    Ok(prov)
}

pub async fn is_profile_suspended_or_frozen(pool: &sqlx::SqlitePool, tags: &[String], check_freeze: bool) -> Result<(), String> {
    let vaults_str_opt: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'corporate_vaults'")
        .fetch_optional(pool)
        .await
        .unwrap_or_default();
    if let Some((vaults_json,)) = vaults_str_opt {
        if let Ok(vaults_list) = serde_json::from_str::<Vec<serde_json::Value>>(&vaults_json) {
            for t in tags {
                if let Some(vault_id) = t.strip_prefix("vault:") {
                    for v in &vaults_list {
                        if v.get("id").and_then(|id| id.as_str()) == Some(vault_id) {
                            if v.get("suspended").and_then(|s| s.as_bool()) == Some(true) {
                                return Err("Profile is suspended by Administrator".to_string());
                            }
                            if check_freeze
                                && (v.get("legal_hold_freeze_writes").and_then(|s| s.as_str()) == Some("true")
                                    || v.get("legal_hold_freeze_writes").and_then(|s| s.as_bool()) == Some(true))
                            {
                                return Err("Profile is frozen under Legal Hold".to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 { format!("{} B", bytes) } else { format!("{:.1} {}", value, UNITS[unit]) }
}

/// One line describing a finished run.
fn summarize(report: &DirReport) -> String {
    let mut parts = vec![format!(
        "{} file{} copied ({})",
        report.copied,
        if report.copied == 1 { "" } else { "s" },
        format_bytes(report.bytes_copied)
    )];
    if report.skipped > 0 {
        parts.push(format!("{} unchanged", report.skipped));
    }
    if report.conflicts > 0 {
        parts.push(format!("{} conflict{}", report.conflicts, if report.conflicts == 1 { "" } else { "s" }));
    }
    if !report.failed.is_empty() {
        let (path, err) = &report.failed[0];
        parts.push(format!("{} failed (first: {}: {})", report.failed.len(), path, err));
    }
    parts.join(", ")
}

/// Sent when a run ends ("sync-job-finished"), for the Scheduler tab,
/// notifications and automations.
#[derive(Serialize, Clone)]
pub struct JobFinished {
    pub job_id: String,
    pub name: String,
    pub transfer_id: String,
    pub status: String,
    pub message: String,
    pub conflicts: usize,
}

async fn execute_sync_job(job: SyncJob, state: AppState, app_handle: tauri::AppHandle, transfer_id: String, saved: bool) {
    let Ok(pool) = state.get_db().await else { return };
    let started = std::time::Instant::now();
    let started_at = Utc::now().to_rfc3339();
    let options = job.job_options();

    let _ = sqlx::query(
        "INSERT INTO transfer_history (id, profile_id, direction, local_path, remote_path, status, started_at) VALUES (?, ?, ?, ?, ?, 'inprogress', ?)",
    )
    .bind(&transfer_id)
    .bind(job.dest_profile.as_ref().or(job.source_profile.as_ref()))
    .bind(&job.direction)
    .bind(&job.source_path)
    .bind(&job.dest_path)
    .bind(&started_at)
    .execute(&pool)
    .await;

    // Progress goes to the Transfers panel like any other transfer.
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<TransferProgress>();
    let win = app_handle.clone();
    tokio::spawn(async move {
        while let Some(progress) = rx.recv().await {
            let _ = win.emit("transfer-progress", &progress);
        }
    });
    let label = |path: &str, profile: &Option<String>| match profile {
        Some(_) => format!("[{}] {}", job.name, path),
        None => path.to_string(),
    };
    let send = |status: TransferStatus, error: Option<String>| {
        let _ = tx.send(TransferProgress {
            id: transfer_id.clone(),
            source_path: label(&job.source_path, &job.source_profile),
            dest_path: label(&job.dest_path, &job.dest_profile),
            is_upload: job.source_profile.is_none(),
            total_bytes: None,
            transferred_bytes: 0,
            speed_bps: 0,
            eta_seconds: None,
            status,
            error,
        });
    };
    send(TransferStatus::InProgress, Some(format!("Scheduled job '{}': connecting…", job.name)));

    // Cancel and pause work from the Transfers panel.
    let controller = Arc::new(crate::commands::transfer::new_background_controller(&state).await);
    controller.is_sync_operation.store(true, std::sync::atomic::Ordering::Relaxed);
    *controller.job_id.lock().unwrap_or_else(|e| e.into_inner()) = Some(job.id.clone());
    *controller.sqlite_pool.lock().unwrap_or_else(|e| e.into_inner()) = Some(pool.clone());
    *controller.source_root.lock().unwrap_or_else(|e| e.into_inner()) = Some(job.source_path.clone());
    *controller.dest_root.lock().unwrap_or_else(|e| e.into_inner()) = Some(job.dest_path.clone());
    state
        .transfer_controllers
        .write()
        .await
        .insert(transfer_id.clone(), controller.clone());

    let result: Result<DirReport, String> = async {
        let source_prov = match &job.source_profile {
            Some(pid) => Some(connect_profile(&state, &pool, pid, false).await?),
            None => None,
        };
        let dest_prov = match &job.dest_profile {
            Some(pid) => match connect_profile(&state, &pool, pid, true).await {
                Ok(p) => Some(p),
                Err(e) => {
                    if let Some(mut p) = source_prov {
                        let _ = p.disconnect().await;
                    }
                    return Err(e);
                }
            },
            None => None,
        };
        let local_prov = LocalProvider::new();
        let src_ref: &dyn TransferProvider = match &source_prov {
            Some(p) => &**p,
            None => &local_prov,
        };
        let dst_ref: &dyn TransferProvider = match &dest_prov {
            Some(p) => &**p,
            None => &local_prov,
        };
        let outcome = TransferEngine::new()
            .transfer_dir_with_report(
                src_ref,
                dst_ref,
                &job.source_path,
                &job.dest_path,
                &transfer_id,
                tx.clone(),
                Some(&controller),
                DirOptions {
                    concurrency: options.concurrency.clamp(1, 16) as usize,
                    skip_unchanged: options.skip_unchanged,
                    exclude: options.exclude.clone(),
                    ..DirOptions::default()
                },
            )
            .await
            .map_err(|e| e.to_string());
        if let Some(mut p) = source_prov {
            let _ = p.disconnect().await;
        }
        if let Some(mut p) = dest_prov {
            let _ = p.disconnect().await;
        }
        outcome
    }
    .await;

    state.transfer_controllers.write().await.remove(&transfer_id);
    let cancelled = controller.is_cancelled.load(std::sync::atomic::Ordering::Relaxed);

    let (status, message, conflicts) = match &result {
        _ if cancelled => ("cancelled", "Cancelled".to_string(), 0),
        Ok(report) if report.failed.is_empty() => ("success", summarize(report), report.conflicts),
        Ok(report) => ("partial", summarize(report), report.conflicts),
        Err(e) if e == CANCELLED_MESSAGE => ("cancelled", "Cancelled".to_string(), 0),
        Err(e) => ("failed", e.clone(), 0),
    };
    if let Ok(report) = &result {
        let _ = app_handle.emit("transfer-report", serde_json::json!({ "id": transfer_id, "report": report }));
    }
    // The engine already reports the end of a folder run; a failure before
    // it started (e.g. could not connect) is reported here.
    if result.is_err() && !cancelled {
        send(TransferStatus::Failed, Some(message.clone()));
    } else if cancelled {
        send(TransferStatus::Cancelled, Some(CANCELLED_MESSAGE.to_string()));
    }

    let duration_ms = started.elapsed().as_millis() as i64;
    if saved {
        let _ = sqlx::query("UPDATE sync_jobs SET last_status = ?, last_message = ?, last_duration_ms = ? WHERE id = ?")
            .bind(status)
            .bind(&message)
            .bind(duration_ms)
            .bind(&job.id)
            .execute(&pool)
            .await;
    }
    let history_status = match status {
        "success" => "completed",
        "cancelled" => "cancelled",
        _ => "failed",
    };
    let _ = sqlx::query("UPDATE transfer_history SET status = ?, completed_at = ?, error_message = ? WHERE id = ?")
        .bind(history_status)
        .bind(Utc::now().to_rfc3339())
        .bind(if status == "success" { None } else { Some(&message) })
        .bind(&transfer_id)
        .execute(&pool)
        .await;

    info!("Scheduled job '{}' finished: {} ({})", job.name, status, message);
    if saved && status != "cancelled" {
        let icon = if status == "success" { "✅" } else { "❌" };
        let _ = crate::commands::settings::send_webhook_notification(
            &pool,
            &format!("{} FilePilot job '{}': {}", icon, job.name, message),
        )
        .await;
    }
    let _ = app_handle.emit(
        "sync-job-finished",
        JobFinished {
            job_id: job.id.clone(),
            name: job.name.clone(),
            transfer_id: transfer_id.clone(),
            status: status.to_string(),
            message,
            conflicts,
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Datelike, Timelike, Weekday};

    #[test]
    fn weekday_numbers_follow_standard_cron() {
        assert_eq!(weekday_field_to_names("0").unwrap(), "SUN");
        assert_eq!(weekday_field_to_names("7").unwrap(), "SUN");
        assert_eq!(weekday_field_to_names("1-5").unwrap(), "MON-FRI");
        assert_eq!(weekday_field_to_names("1-7").unwrap(), "MON-SAT,SUN");
        assert_eq!(weekday_field_to_names("0,6").unwrap(), "SUN,SAT");
        assert_eq!(weekday_field_to_names("*").unwrap(), "*");
        assert!(weekday_field_to_names("9").is_err());
    }

    #[test]
    fn schedules_run_on_the_right_day() {
        // "Weekly on Sunday" used to be rejected, and Monday ran on Sunday.
        for (expr, day) in [("0 0 * * 0", Weekday::Sun), ("30 2 * * 1", Weekday::Mon), ("0 9 * * 5", Weekday::Fri)] {
            let runs = next_runs(expr, 3).unwrap();
            assert_eq!(runs.len(), 3);
            for r in runs {
                assert_eq!(r.weekday(), day, "{expr}");
            }
        }
        let daily = next_runs("15 2 * * *", 2).unwrap();
        assert!(daily.iter().all(|r| r.hour() == 2 && r.minute() == 15));
        assert!(parse_schedule("not a schedule").is_err());
        assert!(parse_schedule("*/5 * * * *").is_ok());
    }
}
