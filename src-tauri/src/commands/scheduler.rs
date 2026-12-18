use crate::scheduler::{self, JobOptions, SyncJob};
use crate::state::AppState;
use serde::Deserialize;
use std::collections::HashMap;
use tauri::State;
use uuid::Uuid;

#[tauri::command]
pub async fn list_sync_jobs(state: State<'_, AppState>) -> Result<Vec<SyncJob>, String> {
    let pool = state.get_db().await?;
    sqlx::query_as::<_, SyncJob>("SELECT * FROM sync_jobs ORDER BY created_at DESC")
        .fetch_all(&pool)
        .await
        .map_err(|e| e.to_string())
}

/// A job as the editor sends it.
#[derive(Debug, Deserialize)]
pub struct SyncJobInput {
    pub name: String,
    /// `None` = this computer.
    pub source_profile: Option<String>,
    pub source_path: String,
    pub dest_profile: Option<String>,
    pub dest_path: String,
    pub schedule: String,
    #[serde(default)]
    pub options: Option<JobOptions>,
}

impl SyncJobInput {
    fn validate(&self) -> Result<(), String> {
        if self.name.trim().is_empty() {
            return Err("Give the job a name.".into());
        }
        if self.source_path.trim().is_empty() || self.dest_path.trim().is_empty() {
            return Err("Choose both a source and a destination folder.".into());
        }
        if self.source_profile == self.dest_profile
            && self.source_path.trim_end_matches(['/', '\\']) == self.dest_path.trim_end_matches(['/', '\\'])
        {
            return Err("The source and destination are the same folder.".into());
        }
        scheduler::parse_schedule(&self.schedule)?;
        Ok(())
    }

    /// Kept for older readers of the column: which way data flows.
    fn direction(&self) -> &'static str {
        match (&self.source_profile, &self.dest_profile) {
            (None, Some(_)) => "upload",
            (Some(_), None) => "download",
            (Some(_), Some(_)) => "remote",
            (None, None) => "local",
        }
    }

    fn options_json(&self) -> String {
        serde_json::to_string(&self.options.clone().unwrap_or_default()).unwrap_or_else(|_| "{}".into())
    }
}

#[tauri::command]
pub async fn create_sync_job(state: State<'_, AppState>, job: SyncJobInput) -> Result<String, String> {
    job.validate()?;
    let pool = state.get_db().await?;
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO sync_jobs (id, name, source_profile, source_path, dest_profile, dest_path, direction, schedule, enabled, options) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)",
    )
    .bind(&id)
    .bind(job.name.trim())
    .bind(&job.source_profile)
    .bind(job.source_path.trim())
    .bind(&job.dest_profile)
    .bind(job.dest_path.trim())
    .bind(job.direction())
    .bind(job.schedule.trim())
    .bind(job.options_json())
    .execute(&pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub async fn update_sync_job(state: State<'_, AppState>, id: String, job: SyncJobInput) -> Result<(), String> {
    job.validate()?;
    let pool = state.get_db().await?;
    let old: Option<SyncJob> = sqlx::query_as("SELECT * FROM sync_jobs WHERE id = ?")
        .bind(&id)
        .fetch_optional(&pool)
        .await
        .map_err(|e| e.to_string())?;
    let old = old.ok_or("This job no longer exists.")?;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    // Different folders or servers: what was recorded about the old ones
    // means nothing for the new ones.
    let endpoints_changed = old.source_profile != job.source_profile
        || old.dest_profile != job.dest_profile
        || old.source_path != job.source_path.trim()
        || old.dest_path != job.dest_path.trim();
    if endpoints_changed {
        for sql in ["DELETE FROM sync_file_states WHERE job_id = ?", "DELETE FROM sync_conflicts WHERE job_id = ?"] {
            sqlx::query(sql).bind(&id).execute(&mut *tx).await.map_err(|e| e.to_string())?;
        }
    }
    sqlx::query(
        "UPDATE sync_jobs SET name = ?, source_profile = ?, source_path = ?, dest_profile = ?, dest_path = ?, direction = ?, schedule = ?, options = ? WHERE id = ?",
    )
    .bind(job.name.trim())
    .bind(&job.source_profile)
    .bind(job.source_path.trim())
    .bind(&job.dest_profile)
    .bind(job.dest_path.trim())
    .bind(job.direction())
    .bind(job.schedule.trim())
    .bind(job.options_json())
    .bind(&id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn delete_sync_job(state: State<'_, AppState>, id: String) -> Result<(), String> {
    cancel_running(&state, &id).await;
    let pool = state.get_db().await?;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    // Also drop the job's sync state and conflicts, which would otherwise be
    // orphaned (and show up as unresolved conflicts forever).
    for sql in [
        "DELETE FROM sync_file_states WHERE job_id = ?",
        "DELETE FROM sync_conflicts WHERE job_id = ?",
        "DELETE FROM sync_jobs WHERE id = ?",
    ] {
        sqlx::query(sql).bind(&id).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn toggle_sync_job(state: State<'_, AppState>, id: String, enabled: bool) -> Result<(), String> {
    let pool = state.get_db().await?;
    // A resumed job that missed runs while paused runs once, not once per
    // missed run.
    sqlx::query("UPDATE sync_jobs SET enabled = ? WHERE id = ?")
        .bind(if enabled { 1 } else { 0 })
        .bind(&id)
        .execute(&pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// A sync a workflow runs: what a job holds, without saving one.
#[derive(Debug, Deserialize)]
pub struct SyncOnceInput {
    /// Shown in the Transfers panel, e.g. the workflow's name.
    pub name: String,
    pub source_profile: Option<String>,
    pub source_path: String,
    pub dest_profile: Option<String>,
    pub dest_path: String,
    #[serde(default)]
    pub options: Option<JobOptions>,
}

/// What [`run_sync_once`] started: wait for "sync-job-finished" with this
/// `job_id`; the transfer shows in the Transfers panel.
#[derive(Debug, serde::Serialize)]
pub struct SyncOnceStarted {
    pub job_id: String,
    pub transfer_id: String,
}

/// Copy only new and changed files from one folder to another once, with the
/// scheduled jobs' engine (used by workflows' "Sync folders" step).
#[tauri::command]
pub async fn run_sync_once(
    state: State<'_, AppState>,
    app_handle: tauri::AppHandle,
    sync: SyncOnceInput,
) -> Result<SyncOnceStarted, String> {
    let as_input = SyncJobInput {
        name: sync.name.clone(),
        source_profile: sync.source_profile.clone(),
        source_path: sync.source_path.clone(),
        dest_profile: sync.dest_profile.clone(),
        dest_path: sync.dest_path.clone(),
        schedule: "0 0 * * *".into(),
        options: sync.options.clone(),
    };
    as_input.validate()?;
    // The same folders always get the same id: each run then knows what the
    // last one copied, so it can tell a conflict (both sides changed) from an
    // update, and the conflicts can be reviewed. (A new id per run, as before
    // 0.5.0, made every run start without that history.)
    let job_id = format!(
        "workflow:{}",
        Uuid::new_v5(
            &Uuid::NAMESPACE_OID,
            format!(
                "{}\n{}\n{}\n{}",
                sync.source_profile.as_deref().unwrap_or("local"),
                sync.source_path,
                sync.dest_profile.as_deref().unwrap_or("local"),
                sync.dest_path
            )
            .as_bytes()
        )
    );
    let job = SyncJob {
        id: job_id.clone(),
        name: if sync.name.trim().is_empty() { "Workflow".into() } else { sync.name.clone() },
        direction: as_input.direction().to_string(),
        options: Some(as_input.options_json()),
        source_profile: sync.source_profile,
        source_path: sync.source_path,
        dest_profile: sync.dest_profile,
        dest_path: sync.dest_path,
        schedule: String::new(),
        enabled: 0,
        last_run: None,
        created_at: chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        last_status: None,
        last_message: None,
        last_duration_ms: None,
    };
    let transfer_id = scheduler::start_job_with(state.inner().clone(), app_handle, job, false).await?;
    Ok(SyncOnceStarted { job_id, transfer_id })
}

/// Run a job now, whatever its schedule. Returns the transfer id.
#[tauri::command]
pub async fn run_sync_job_now(state: State<'_, AppState>, app_handle: tauri::AppHandle, id: String) -> Result<String, String> {
    let pool = state.get_db().await?;
    let job: Option<SyncJob> = sqlx::query_as("SELECT * FROM sync_jobs WHERE id = ?")
        .bind(&id)
        .fetch_optional(&pool)
        .await
        .map_err(|e| e.to_string())?;
    let job = job.ok_or("This job no longer exists.")?;
    scheduler::start_job(state.inner().clone(), app_handle, job).await
}

async fn cancel_running(state: &AppState, job_id: &str) -> bool {
    let transfer_id = scheduler::running_jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(job_id)
        .cloned();
    let Some(transfer_id) = transfer_id else { return false };
    if let Some(ctrl) = state.transfer_controllers.read().await.get(&transfer_id) {
        ctrl.is_cancelled.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    true
}

#[tauri::command]
pub async fn cancel_sync_job(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    Ok(cancel_running(&state, &id).await)
}

/// Jobs running now: job id → transfer id.
#[tauri::command]
pub async fn running_sync_jobs() -> Result<HashMap<String, String>, String> {
    Ok(scheduler::running_jobs().lock().unwrap_or_else(|e| e.into_inner()).clone())
}

/// The next run times of a schedule (RFC 3339, local time), to show while
/// editing it.
#[tauri::command]
pub async fn preview_schedule(schedule: String, count: Option<usize>) -> Result<Vec<String>, String> {
    Ok(scheduler::next_runs(&schedule, count.unwrap_or(3).clamp(1, 10))?
        .into_iter()
        .map(|t| t.to_rfc3339())
        .collect())
}
