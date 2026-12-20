use crate::AppState;
use chrono::{DateTime, Utc};
use filepilot_core::glob::ExcludeSet;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SyncDifference {
    pub name: String,
    pub path: String,        // Relative path from root
    pub local_path: String,  // Full local path
    pub remote_path: String, // Full remote path
    pub size: Option<u64>,
    pub local_size: Option<u64>,
    pub remote_size: Option<u64>,
    pub local_mtime: Option<String>,
    pub remote_mtime: Option<String>,
    /// "upload", "download", "delete_local", "delete_remote", "conflict", "in_sync"
    pub action: String,
    /// "missing_remote", "missing_local", "newer_local", "newer_remote",
    /// "size_mismatch", "identical", "conflict", "deleted_local" (deleted on
    /// this computer since the last sync), "deleted_remote", "not_in_source"
    /// (mirror: only on the destination)
    pub reason: String,
}

#[derive(Debug, Deserialize)]
pub struct SyncOptions {
    pub local_dir: String,
    pub remote_dir: String,
    pub connection_id: String,
    pub direction: String, // "upload", "download", "two-way"
    pub ignore_patterns: Vec<String>,
    pub job_id: Option<String>,
    /// One-way: also delete files that exist only on the destination.
    /// Two-way: deletions since the last sync are always offered.
    #[serde(default)]
    pub mirror_deletes: bool,
}

type LocalItem = (PathBuf, u64, DateTime<Utc>);
type RemoteItem = (String, u64, Option<DateTime<Utc>>);

/// The relative path of `path` under `base`, with `/`.
fn rel_of(path: &Path, base: &Path) -> String {
    path.strip_prefix(base).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

/// Walk a local tree. `not_compared` gets what is there but not compared
/// (links, folders that could not be read): nothing there is deleted or
/// written over, as it would look missing.
fn collect_local_recursive(
    dir: &Path,
    base_dir: &Path,
    exclude: &ExcludeSet,
    entries: &mut Vec<(String, LocalItem)>,
    not_compared: &mut Vec<String>,
) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        not_compared.push(rel_of(dir, base_dir));
        return;
    };
    for entry in rd {
        let Ok(entry) = entry else {
            // An entry that cannot be read: the whole folder is in doubt.
            not_compared.push(rel_of(dir, base_dir));
            continue;
        };
        let path = entry.path();
        let rel_path = rel_of(&path, base_dir);
        if exclude.is_excluded(&rel_path) {
            continue;
        }
        if entry.file_type().map(|t| t.is_symlink()).unwrap_or(true) {
            not_compared.push(rel_path);
            continue;
        }
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
        if name.ends_with(".filepilot-partial") || name.ends_with(".filepilot-parallel") {
            continue;
        }
        if path.is_dir() {
            collect_local_recursive(&path, base_dir, exclude, entries, not_compared);
        } else if path.is_file() {
            if let Ok(meta) = entry.metadata() {
                let modified = meta.modified().ok().map(DateTime::<Utc>::from).unwrap_or_else(Utc::now);
                entries.push((rel_path, (path, meta.len(), modified)));
            } else {
                not_compared.push(rel_path);
            }
        } else {
            not_compared.push(rel_path);
        }
    }
}

use std::future::Future;
use std::pin::Pin;

/// Walk a remote tree. Relative paths are built from the walk itself (not by
/// cutting a prefix off `entry.path`), so they are right whatever form the
/// provider uses for paths (`/dir/x`, `dir/x` on object stores, …).
fn collect_remote_recursive<'a>(
    provider: &'a dyn filepilot_core::provider::TransferProvider,
    dir: String,
    rel_prefix: String,
    exclude: &'a ExcludeSet,
    entries: &'a mut Vec<(String, RemoteItem)>,
    not_compared: &'a mut Vec<String>,
    depth: u32,
) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(async move {
        if depth > 64 {
            not_compared.push(rel_prefix);
            return Ok(()); // guard against link loops
        }
        let listing = match provider.list_dir(&dir).await {
            Ok(l) => l,
            // The root must be readable; a subfolder we cannot read is not
            // compared (its files would look deleted).
            Err(e) if depth == 0 => return Err(format!("Cannot list {}: {}", dir, e)),
            Err(e) => {
                tracing::warn!("Not comparing unreadable folder {}: {}", dir, e);
                not_compared.push(rel_prefix);
                return Ok(());
            }
        };
        for entry in listing {
            let name = entry.name.trim_end_matches('/').to_string();
            if name.is_empty() || name == ".." || name == "." {
                continue;
            }
            if name.ends_with(".filepilot-partial") || name.ends_with(".filepilot-parallel") {
                continue;
            }
            let rel = if rel_prefix.is_empty() { name.clone() } else { format!("{}/{}", rel_prefix, name) };
            if exclude.is_excluded(&rel) {
                continue;
            }
            match entry.entry_type {
                filepilot_core::provider::EntryType::Directory => {
                    if entry.path != dir && !entry.path.is_empty() {
                        collect_remote_recursive(provider, entry.path.clone(), rel, exclude, entries, not_compared, depth + 1).await?;
                    }
                }
                filepilot_core::provider::EntryType::File => {
                    entries.push((rel, (entry.path.clone(), entry.size.unwrap_or(0), entry.modified)));
                }
                // Links and special files: there, but not compared.
                _ => not_compared.push(rel),
            }
        }
        Ok(())
    })
}

/// Is `rel` one of `paths`, or inside one of them?
fn is_under_any(rel: &str, paths: &[String]) -> bool {
    paths.iter().any(|p| rel == p || (rel.len() > p.len() && rel.starts_with(p.as_str()) && rel.as_bytes()[p.len()] == b'/'))
}

/// Timestamps closer than this are treated as equal (FAT, FTP and some
/// object stores only keep 1–2 s precision).
const MTIME_TOLERANCE_SECS: i64 = 2;

fn newer(a: &DateTime<Utc>, b: &Option<DateTime<Utc>>) -> bool {
    match b {
        Some(b) => a.timestamp() - b.timestamp() > MTIME_TOLERANCE_SECS,
        None => false,
    }
}

#[tauri::command]
pub async fn compare_directories(
    state: State<'_, AppState>,
    options: SyncOptions,
) -> Result<Vec<SyncDifference>, String> {
    if options.connection_id == "local" {
        return Err("Connect to a server in the right-hand pane first.".to_string());
    }
    let exclude = ExcludeSet::new(&options.ignore_patterns);
    let local_base = PathBuf::from(&options.local_dir);
    if !local_base.is_dir() {
        return Err(format!("The folder {} does not exist on this computer.", options.local_dir));
    }

    // Walking a large local tree is blocking work: keep it off the async
    // runtime.
    let (local_items, mut not_compared) = {
        let base = local_base.clone();
        let exclude = exclude.clone();
        tokio::task::spawn_blocking(move || {
            let mut items = Vec::new();
            let mut not_compared = Vec::new();
            collect_local_recursive(&base, &base, &exclude, &mut items, &mut not_compared);
            (items, not_compared)
        })
        .await
        .map_err(|e| e.to_string())?
    };
    // The folder itself must be readable: else everything would look deleted.
    if not_compared.iter().any(|p| p.is_empty()) {
        return Err(format!("Cannot read the folder {} on this computer.", options.local_dir));
    }

    let active = state
        .connections
        .read()
        .await
        .get(&options.connection_id)
        .cloned()
        .ok_or_else(|| "The server connection was closed.".to_string())?;
    let server_key = active.profile_id.clone().unwrap_or_else(|| active.host.clone());
    let mut remote_items = Vec::new();
    {
        let provider = active.provider.read().await;
        collect_remote_recursive(&**provider, options.remote_dir.clone(), String::new(), &exclude, &mut remote_items, &mut not_compared, 0)
            .await?;
    }

    // Names compared in one Unicode form: macOS may write "é" as e + accent
    // where the server has é; else one file looks like two (each "missing"
    // on the other side, which a two-way sync could take for a delete).
    use unicode_normalization::UnicodeNormalization;
    let nfc = |s: &str| s.nfc().collect::<String>();
    let local_map: HashMap<String, LocalItem> = local_items.into_iter().map(|(k, v)| (nfc(&k), v)).collect();
    let remote_map: HashMap<String, RemoteItem> = remote_items.into_iter().map(|(k, v)| (nfc(&k), v)).collect();
    let not_compared: Vec<String> = not_compared.iter().map(|p| nfc(p)).collect();

    // Determine job_id and fetch last synced states
    let is_manual = options.job_id.is_none();
    let job_id = options
        .job_id
        .clone()
        .unwrap_or_else(|| manual_job_id(&options.local_dir, &options.remote_dir, &server_key));

    let pool = state.get_db().await.map_err(|e| e.to_string())?;
    let manual_states = if is_manual { load_manual_states(&pool, &job_id).await } else { HashMap::new() };
    // Files found identical here become the baseline for manual syncs.
    let mut baseline: Vec<ManualState> = Vec::new();
    let states_list = sqlx::query_as::<_, (String, i64, String)>(
        "SELECT file_path, last_sync_size, last_sync_mtime FROM sync_file_states WHERE job_id = ?",
    )
    .bind(&job_id)
    .fetch_all(&pool)
    .await
    .unwrap_or_default();
    let state_map: HashMap<String, (i64, String)> =
        states_list.into_iter().map(|(file_path, size, mtime)| (file_path, (size, mtime))).collect();

    let direction = options.direction.as_str();
    let mirror = options.mirror_deletes;
    let remote_join = |rel: &str| {
        if options.remote_dir.ends_with('/') {
            format!("{}{}", options.remote_dir, rel)
        } else {
            format!("{}/{}", options.remote_dir, rel)
        }
    };
    let local_join = |rel: &str| {
        rel.split('/')
            .fold(local_base.clone(), |p, part| p.join(part))
            .to_string_lossy()
            .to_string()
    };

    let mut differences = Vec::new();
    let mut diff = |rel: &str, local: Option<&LocalItem>, remote: Option<&RemoteItem>, action: &str, reason: &str| {
        // In or at something not compared on one side (a link, a folder that
        // could not be read): left alone, as its copy only looks missing.
        let (action, reason) = if action != "in_sync" && is_under_any(rel, &not_compared) { ("in_sync", "not_compared") } else { (action, reason) };
        let name = rel.rsplit('/').next().unwrap_or(rel).to_string();
        differences.push(SyncDifference {
            name,
            path: rel.to_string(),
            local_path: local.map(|l| l.0.to_string_lossy().to_string()).unwrap_or_else(|| local_join(rel)),
            remote_path: remote.map(|r| r.0.clone()).unwrap_or_else(|| remote_join(rel)),
            size: local.map(|l| l.1).or(remote.map(|r| r.1)),
            local_size: local.map(|l| l.1),
            remote_size: remote.map(|r| r.1),
            local_mtime: local.map(|l| l.2.to_rfc3339()),
            remote_mtime: remote.and_then(|r| r.2.map(|m| m.to_rfc3339())),
            action: action.to_string(),
            reason: reason.to_string(),
        });
    };

    // 1. Files on this computer.
    for (rel, local) in &local_map {
        let (l_path, l_size, l_modified) = local;
        let Some(remote) = remote_map.get(rel) else {
            // Only here. Synced before means it was deleted on the server.
            let synced_before = manual_states.get(rel);
            let local_changed = synced_before
                .map(|last| side_changed(*l_size, Some(*l_modified), last.local_size, &last.local_mtime))
                .unwrap_or(true);
            let (action, reason) = match direction {
                "download" if mirror => ("delete_local", "not_in_source"),
                "download" => ("in_sync", "missing_remote"),
                "two-way" if synced_before.is_some() && !local_changed => ("delete_local", "deleted_remote"),
                _ => ("upload", "missing_remote"),
            };
            diff(rel, Some(local), None, action, reason);
            continue;
        };
        let (_r_path, r_size, r_modified) = remote;

        // Manual sync with a recorded state: compare each copy with what
        // it was at the last sync. That tells which side changed even
        // when a server cannot keep file times (its copy just looks newer).
        if let Some(last) = manual_states.get(rel) {
            let local_changed = side_changed(*l_size, Some(*l_modified), last.local_size, &last.local_mtime);
            let remote_changed = side_changed(*r_size, *r_modified, last.remote_size, &last.remote_mtime);
            let (action, reason) = match (direction, local_changed, remote_changed) {
                (_, false, false) => ("in_sync", "identical"),
                // One-way syncs make the destination a copy of the source.
                ("upload", lc, _) => ("upload", if lc { "newer_local" } else { "newer_remote" }),
                ("download", _, rc) => ("download", if rc { "newer_remote" } else { "newer_local" }),
                (_, true, true) => ("conflict", "conflict"),
                (_, true, false) => ("upload", "newer_local"),
                (_, false, true) => ("download", "newer_remote"),
            };
            diff(rel, Some(local), Some(remote), action, reason);
            continue;
        }

        // A scheduled job's recorded state (one shared time).
        let mut is_conflict = false;
        if let Some((last_size, last_mtime_str)) = state_map.get(rel) {
            let last_mtime = chrono::DateTime::parse_from_rfc3339(last_mtime_str).ok();
            let dest_changed = *r_size as i64 != *last_size
                || match (last_mtime, r_modified) {
                    (Some(lm), Some(rm)) => (lm.timestamp() - rm.timestamp()).abs() > MTIME_TOLERANCE_SECS,
                    _ => false,
                };
            let src_changed = *l_size as i64 != *last_size
                || last_mtime.map(|lm| (lm.timestamp() - l_modified.timestamp()).abs() > MTIME_TOLERANCE_SECS).unwrap_or(true);
            is_conflict = dest_changed && src_changed;
        }

        if is_conflict {
            diff(rel, Some(local), Some(remote), "conflict", "conflict");
        } else if l_size != r_size {
            let action = match direction {
                "upload" => "upload",
                "download" => "download",
                _ if r_modified.map(|r| *l_modified > r).unwrap_or(true) => "upload",
                _ => "download",
            };
            diff(rel, Some(local), Some(remote), action, "size_mismatch");
        } else if newer(l_modified, r_modified) {
            let action = if direction == "download" { "in_sync" } else { "upload" };
            diff(rel, Some(local), Some(remote), action, "newer_local");
        } else if r_modified.map(|r| newer(&r, &Some(*l_modified))).unwrap_or(false) {
            let action = if direction == "upload" { "in_sync" } else { "download" };
            diff(rel, Some(local), Some(remote), action, "newer_remote");
        } else {
            if is_manual {
                baseline.push(ManualState {
                    file_path: rel.clone(),
                    local_size: *l_size as i64,
                    local_mtime: Some(l_modified.to_rfc3339()),
                    remote_size: *r_size as i64,
                    remote_mtime: r_modified.map(|m| m.to_rfc3339()),
                });
            }
            let _ = l_path;
            diff(rel, Some(local), Some(remote), "in_sync", "identical");
        }
    }

    // 2. Files only on the server.
    for (rel, remote) in &remote_map {
        if local_map.contains_key(rel) {
            continue;
        }
        let (_, r_size, r_modified) = remote;
        // Synced before means it was deleted on this computer.
        let synced_before = manual_states.get(rel);
        let remote_changed = synced_before
            .map(|last| side_changed(*r_size, *r_modified, last.remote_size, &last.remote_mtime))
            .unwrap_or(true);
        let (action, reason) = match direction {
            "upload" if mirror => ("delete_remote", "not_in_source"),
            "upload" => ("in_sync", "missing_local"),
            "two-way" if synced_before.is_some() && !remote_changed => ("delete_remote", "deleted_local"),
            _ => ("download", "missing_local"),
        };
        diff(rel, None, Some(remote), action, reason);
    }

    for s in &baseline {
        save_manual_state(&pool, &job_id, s).await;
    }
    // Forget files that are gone from both sides: a new file with the same
    // name later must not look like one deleted on the other side.
    let gone: Vec<&String> = manual_states
        .keys()
        .filter(|rel| !local_map.contains_key(*rel) && !remote_map.contains_key(*rel))
        .collect();
    for rel in gone {
        let _ = sqlx::query("DELETE FROM manual_sync_states WHERE job_id = ? AND file_path = ?")
            .bind(&job_id)
            .bind(rel)
            .execute(&pool)
            .await;
    }

    Ok(differences)
}

/// Key of a manual Folder Sync: the two folders and the server.
fn manual_job_id(local_dir: &str, remote_dir: &str, server: &str) -> String {
    use sha2::Digest;
    let combo = format!("adhoc:{}|{}|{}", server, local_dir, remote_dir);
    let mut hasher = sha2::Sha256::new();
    hasher.update(combo.as_bytes());
    format!("{:x}", hasher.finalize())
}

struct ManualState {
    file_path: String,
    local_size: i64,
    local_mtime: Option<String>,
    remote_size: i64,
    remote_mtime: Option<String>,
}

async fn load_manual_states(pool: &sqlx::SqlitePool, job_id: &str) -> HashMap<String, ManualState> {
    let rows = sqlx::query_as::<_, (String, i64, Option<String>, i64, Option<String>)>(
        "SELECT file_path, local_size, local_mtime, remote_size, remote_mtime FROM manual_sync_states WHERE job_id = ?",
    )
    .bind(job_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    rows.into_iter()
        .map(|(file_path, local_size, local_mtime, remote_size, remote_mtime)| {
            (file_path.clone(), ManualState { file_path, local_size, local_mtime, remote_size, remote_mtime })
        })
        .collect()
}

async fn save_manual_state(pool: &sqlx::SqlitePool, job_id: &str, s: &ManualState) {
    let _ = sqlx::query(
        "INSERT OR REPLACE INTO manual_sync_states (job_id, file_path, local_size, local_mtime, remote_size, remote_mtime) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(job_id)
    .bind(&s.file_path)
    .bind(s.local_size)
    .bind(&s.local_mtime)
    .bind(s.remote_size)
    .bind(&s.remote_mtime)
    .execute(pool)
    .await;
}

/// Whether one copy differs from its state at the last sync.
fn side_changed(size: u64, mtime: Option<DateTime<Utc>>, last_size: i64, last_mtime: &Option<String>) -> bool {
    if size as i64 != last_size {
        return true;
    }
    let last = last_mtime.as_deref().and_then(|s| DateTime::parse_from_rfc3339(s).ok());
    match (mtime, last) {
        (Some(m), Some(l)) => (m.timestamp() - l.timestamp()).abs() > MTIME_TOLERANCE_SECS,
        _ => false,
    }
}

#[derive(Debug, Deserialize)]
pub struct SyncedFile {
    /// Path relative to the synced folders.
    pub path: String,
    pub local_path: String,
    pub remote_path: String,
}

/// Remember the state of files a manual Folder Sync just transferred: both
/// copies are read back, so the next compare sees them as in sync.
#[tauri::command]
pub async fn record_synced_files(
    state: State<'_, AppState>,
    local_dir: String,
    remote_dir: String,
    connection_id: String,
    files: Vec<SyncedFile>,
) -> Result<(), String> {
    let active = state
        .connections
        .read()
        .await
        .get(&connection_id)
        .cloned()
        .ok_or_else(|| "Connection not found".to_string())?;
    let server_key = active.profile_id.clone().unwrap_or_else(|| active.host.clone());
    let job_id = manual_job_id(&local_dir, &remote_dir, &server_key);
    let pool = state.get_db().await?;
    let provider = active.provider.read().await;
    for f in files {
        let Ok(local) = tokio::fs::metadata(&f.local_path).await else { continue };
        let Ok(remote) = provider.stat(&f.remote_path).await else { continue };
        let s = ManualState {
            file_path: f.path,
            local_size: local.len() as i64,
            local_mtime: local.modified().ok().map(|t| DateTime::<Utc>::from(t).to_rfc3339()),
            remote_size: remote.size.unwrap_or(0) as i64,
            remote_mtime: remote.modified.map(|m| m.to_rfc3339()),
        };
        save_manual_state(&pool, &job_id, &s).await;
    }
    Ok(())
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SyncConflict {
    pub id: String,
    pub job_id: String,
    pub file_path: String,
    pub local_path: String,
    pub remote_path: String,
    pub local_size: Option<i64>,
    pub local_mtime: Option<String>,
    pub remote_size: Option<i64>,
    pub remote_mtime: Option<String>,
}

#[tauri::command]
pub async fn get_unresolved_conflicts(
    state: State<'_, AppState>,
) -> Result<Vec<SyncConflict>, String> {
    let pool = state.get_db().await.map_err(|e| e.to_string())?;
    let conflicts = sqlx::query_as::<_, (String, String, String, String, String, Option<i64>, Option<String>, Option<i64>, Option<String>)>(
        "SELECT id, job_id, file_path, local_path, remote_path, local_size, local_mtime, remote_size, remote_mtime FROM sync_conflicts WHERE resolved = 0"
    )
    .fetch_all(&pool)
    .await
    .map_err(|e| e.to_string())?;

    let list = conflicts.into_iter().map(|c| SyncConflict {
        id: c.0,
        job_id: c.1,
        file_path: c.2,
        local_path: c.3,
        remote_path: c.4,
        local_size: c.5,
        local_mtime: c.6,
        remote_size: c.7,
        remote_mtime: c.8,
    }).collect();

    Ok(list)
}

#[tauri::command]
pub async fn resolve_conflict(
    state: State<'_, AppState>,
    conflict_id: String,
    // "source": the job's source copy wins and is copied on the next run.
    // "dest": the destination's copy is kept; the file is left alone until
    //         one of the copies changes again.
    // "skip": decide later (the conflict comes back on the next run).
    // "keep_local" / "keep_remote" are accepted for older callers.
    resolution: String,
) -> Result<(), String> {
    let pool = state.get_db().await.map_err(|e| e.to_string())?;

    let conflict = sqlx::query_as::<_, (String, String, String, String, String, Option<i64>, Option<String>, Option<i64>, Option<String>)>(
        "SELECT id, job_id, file_path, local_path, remote_path, local_size, local_mtime, remote_size, remote_mtime FROM sync_conflicts WHERE id = ?"
    )
    .bind(&conflict_id)
    .fetch_one(&pool)
    .await
    .map_err(|e| format!("Conflict not found: {}", e))?;

    let job_id = conflict.1;
    let file_path = conflict.2;
    // A conflict stores the job's source side in local_* and its destination
    // in remote_*.
    let (src_size, src_mtime, dest_size, dest_mtime) = (conflict.5, conflict.6, conflict.7, conflict.8);

    let winner = match resolution.as_str() {
        "source" | "dest" | "skip" => resolution.clone(),
        "keep_local" | "keep_remote" => {
            // Translate "local"/"remote" into the job's sides.
            let direction: Option<(String,)> = sqlx::query_as("SELECT direction FROM sync_jobs WHERE id = ?")
                .bind(&job_id)
                .fetch_optional(&pool)
                .await
                .unwrap_or(None);
            let local_is_source = !direction.map(|(d,)| d == "download").unwrap_or(false);
            let wants_local = resolution == "keep_local";
            if wants_local == local_is_source { "source".into() } else { "dest".into() }
        }
        _ => return Err("Invalid resolution".to_string()),
    };

    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    sqlx::query("UPDATE sync_conflicts SET resolved = 1 WHERE id = ?")
        .bind(&conflict_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    match winner.as_str() {
        // No recorded state: the next run copies the source as usual.
        "source" => {
            sqlx::query("DELETE FROM sync_file_states WHERE job_id = ? AND file_path = ?")
                .bind(&job_id)
                .bind(&file_path)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        }
        // Both copies as they are now become the synced state, so neither
        // looks changed on the next run.
        "dest" => {
            sqlx::query(
                "INSERT OR REPLACE INTO sync_file_states (job_id, file_path, last_sync_size, last_sync_mtime, dest_mtime, dest_size) VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind(&job_id)
            .bind(&file_path)
            .bind(src_size.unwrap_or(0))
            .bind(src_mtime.unwrap_or_default())
            .bind(dest_mtime)
            .bind(dest_size)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        }
        _ => {}
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod not_compared_tests {
    use super::*;

    #[test]
    fn inside_what_was_not_compared() {
        let skipped = vec!["wp-content/uploads".to_string(), "config.php".to_string()];
        assert!(is_under_any("wp-content/uploads", &skipped));
        assert!(is_under_any("wp-content/uploads/2026/a.jpg", &skipped));
        assert!(is_under_any("config.php", &skipped));
        assert!(!is_under_any("wp-content/uploads-old/a.jpg", &skipped));
        assert!(!is_under_any("wp-content/index.php", &skipped));
        assert!(!is_under_any("config.php.bak", &skipped));
    }

    #[test]
    fn a_folder_that_cannot_be_read_is_not_compared() {
        let base = std::env::temp_dir().join(format!("fp-sync-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(base.join("a")).unwrap();
        std::fs::write(base.join("a/x.txt"), "x").unwrap();
        let (mut items, mut skipped) = (Vec::new(), Vec::new());
        collect_local_recursive(&base, &base, &ExcludeSet::new(&Vec::<String>::new()), &mut items, &mut skipped);
        assert_eq!(items.len(), 1);
        assert!(skipped.is_empty());
        // Gone (or unreadable) while walking: noted, not taken as empty.
        let (mut items, mut skipped) = (Vec::new(), Vec::new());
        collect_local_recursive(&base.join("missing"), &base, &ExcludeSet::new(&Vec::<String>::new()), &mut items, &mut skipped);
        assert_eq!(skipped, vec!["missing".to_string()]);
        let _ = std::fs::remove_dir_all(&base);
    }
}
