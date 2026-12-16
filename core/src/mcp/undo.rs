//! Undo for changes made by agents. Before a change, what it would replace
//! or remove is copied to this computer; undoing puts it back.
//!
//! Copies live in `<data>/mcp-undo/<activity id>/` and are removed after a
//! week, or sooner when they take more than 1 GB together.

use crate::provider::local::LocalProvider;
use crate::provider::{EntryType, TransferProvider};
use crate::transfer::{TransferEngine, TransferProgress, TransferStatus};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use tokio::sync::mpsc;

/// Changes whose undo copy would be larger than this are refused.
pub const MAX_BACKUP_BYTES: u64 = 100 * 1024 * 1024;
const MAX_BACKUP_FILES: usize = 5000;
const KEEP_DAYS: u64 = 7;
const KEEP_TOTAL_BYTES: u64 = 1024 * 1024 * 1024;

/// How to reverse one change.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum UndoPlan {
    /// Put the saved copy back at `path` (it was replaced or deleted).
    Restore { path: String, is_dir: bool },
    /// Remove what the agent created.
    Remove { path: String, is_dir: bool },
    /// Rename `current` back to `original`; then put back what the rename
    /// replaced at `current`, if it replaced something.
    RenameBack { current: String, original: String, replaced: bool },
}

impl UndoPlan {
    /// A short description for the app ("Put back /a.txt").
    pub fn describe(&self) -> String {
        match self {
            Self::Restore { path, .. } => format!("Put back the earlier {}", path),
            Self::Remove { path, .. } => format!("Delete {}", path),
            Self::RenameBack { current, original, .. } => format!("Rename {} back to {}", current, original),
        }
    }
}

pub fn undo_root(data_dir: &Path) -> PathBuf {
    data_dir.join("mcp-undo")
}

fn entry_dir(data_dir: &Path, id: &str) -> PathBuf {
    // Ids are UUIDs; anything else never reaches the disk.
    let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    undo_root(data_dir).join(safe)
}

fn backup_path(data_dir: &Path, id: &str) -> PathBuf {
    entry_dir(data_dir, id).join("backup")
}

pub fn is_undone(data_dir: &Path, id: &str) -> bool {
    entry_dir(data_dir, id).join("undone").exists()
}

/// Whether the change can still be undone (its folder was not cleared).
pub fn is_available(data_dir: &Path, id: &str) -> bool {
    entry_dir(data_dir, id).is_dir()
}

/// Note that no copy is needed for this change, but keep a place for the
/// undo marker.
pub fn prepare(data_dir: &Path, id: &str) -> Result<(), String> {
    std::fs::create_dir_all(entry_dir(data_dir, id)).map_err(|e| format!("Preparing undo: {}", e))
}

/// Total size of a remote file or folder, refusing ones too large to copy.
async fn measure(remote: &dyn TransferProvider, path: &str, is_dir: bool, size: Option<u64>) -> Result<(), String> {
    let too_big = || {
        format!(
            "{} is too large to keep an undo copy (over {} MB or {} files), so agents may not change it. \
             Ask the user to do this in FilePilot.",
            path,
            MAX_BACKUP_BYTES / 1024 / 1024,
            MAX_BACKUP_FILES
        )
    };
    if !is_dir {
        return if size.unwrap_or(0) > MAX_BACKUP_BYTES { Err(too_big()) } else { Ok(()) };
    }
    let (mut total, mut files) = (0u64, 0usize);
    let mut queue = VecDeque::from([path.to_string()]);
    while let Some(dir) = queue.pop_front() {
        for e in remote.list_dir(&dir).await.map_err(|e| e.to_string())? {
            files += 1;
            if e.entry_type == EntryType::Directory {
                queue.push_back(if e.path.is_empty() { format!("{}/{}", dir.trim_end_matches('/'), e.name) } else { e.path });
            } else {
                total += e.size.unwrap_or(0);
            }
            if total > MAX_BACKUP_BYTES || files > MAX_BACKUP_FILES {
                return Err(too_big());
            }
        }
    }
    Ok(())
}

/// Copy `path` (which exists) before a change. Fails, so the change is not
/// made, when it is too large or cannot be copied.
pub async fn back_up(remote: &dyn TransferProvider, path: &str, data_dir: &Path, id: &str) -> Result<bool, String> {
    let entry = remote.stat(path).await.map_err(|e| e.to_string())?;
    let is_dir = entry.entry_type == EntryType::Directory;
    measure(remote, path, is_dir, entry.size).await?;
    prepare(data_dir, id)?;
    let target = backup_path(data_dir, id);
    let target_s = target.to_string_lossy().to_string();
    transfer(remote, &LocalProvider::new(), path, &target_s, is_dir)
        .await
        .map_err(|e| format!("Keeping an undo copy of {} failed, so nothing was changed: {}", path, e))?;
    Ok(is_dir)
}

/// Reverse a change. Marks it undone when it worked.
pub async fn run(remote: &dyn TransferProvider, plan: &UndoPlan, data_dir: &Path, id: &str) -> Result<(), String> {
    if is_undone(data_dir, id) {
        return Err("This change was already undone".into());
    }
    if !is_available(data_dir, id) {
        return Err("This change is too old to undo".into());
    }
    let restore = |path: String, is_dir: bool| async move {
        let copy = backup_path(data_dir, id);
        if !copy.exists() {
            return Err("The undo copy is missing".to_string());
        }
        let copy_s = copy.to_string_lossy().to_string();
        transfer(&LocalProvider::new(), remote, &copy_s, &path, is_dir).await
    };
    match plan {
        UndoPlan::Restore { path, is_dir } => {
            // A folder comes back as it was: without files added since.
            if *is_dir && remote.stat(path).await.is_ok() {
                remote.rmdir(path, true).await.map_err(|e| e.to_string())?;
            }
            restore(path.clone(), *is_dir).await?
        }
        UndoPlan::Remove { path, is_dir } => {
            if *is_dir {
                remote.rmdir(path, true).await.map_err(|e| e.to_string())?
            } else {
                remote.delete_file(path).await.map_err(|e| e.to_string())?
            }
        }
        UndoPlan::RenameBack { current, original, replaced } => {
            remote.rename(current, original).await.map_err(|e| e.to_string())?;
            if *replaced {
                let is_dir = backup_path(data_dir, id).is_dir();
                restore(current.clone(), is_dir).await?;
            }
        }
    }
    std::fs::write(entry_dir(data_dir, id).join("undone"), b"").map_err(|e| e.to_string())?;
    // The copy is no longer needed.
    let copy = backup_path(data_dir, id);
    let _ = if copy.is_dir() { std::fs::remove_dir_all(&copy) } else { std::fs::remove_file(&copy) };
    Ok(())
}

fn size_on_disk(path: &Path) -> u64 {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => std::fs::read_dir(path)
            .map(|rd| rd.flatten().map(|e| size_on_disk(&e.path())).sum())
            .unwrap_or(0),
        Ok(m) => m.len(),
        Err(_) => 0,
    }
}

/// Remove copies older than a week, then the oldest ones above 1 GB.
pub fn prune(data_dir: &Path) {
    let Ok(rd) = std::fs::read_dir(undo_root(data_dir)) else { return };
    let now = std::time::SystemTime::now();
    let mut kept: Vec<(std::time::SystemTime, PathBuf, u64)> = Vec::new();
    for e in rd.flatten() {
        let path = e.path();
        let modified = e.metadata().and_then(|m| m.modified()).unwrap_or(now);
        let age = now.duration_since(modified).unwrap_or_default();
        if age.as_secs() > KEEP_DAYS * 24 * 3600 {
            let _ = std::fs::remove_dir_all(&path);
        } else {
            kept.push((modified, path.clone(), size_on_disk(&path)));
        }
    }
    kept.sort_by_key(|k| std::cmp::Reverse(k.0));
    let mut total = 0u64;
    for (_, path, size) in kept {
        total += size;
        if total > KEEP_TOTAL_BYTES {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

/// Copy one file or folder between two providers.
pub(super) async fn transfer(
    source: &dyn TransferProvider,
    dest: &dyn TransferProvider,
    from: &str,
    to: &str,
    is_dir: bool,
) -> Result<(), String> {
    let (tx, mut rx) = mpsc::unbounded_channel::<TransferProgress>();
    let watcher = tokio::spawn(async move {
        let mut last_error = None;
        while let Some(p) = rx.recv().await {
            if p.status == TransferStatus::Failed {
                last_error = p.error.clone();
            }
        }
        last_error
    });
    let engine = TransferEngine::new();
    let result = if is_dir {
        engine.transfer_dir(source, dest, from, to, "mcp", tx, None).await
    } else {
        engine.transfer_file(source, dest, from, to, "mcp", tx, None).await
    };
    let reported = watcher.await.ok().flatten();
    result.map_err(|e| reported.unwrap_or_else(|| e.to_string()))
}
