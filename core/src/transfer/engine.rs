use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;
use tracing::{info, warn};
use std::pin::Pin;
use std::future::Future;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use chrono::{DateTime, Utc};
use futures::StreamExt;
use std::time::{Duration, Instant};
use sha2::Digest;

use super::progress::{TransferProgress, TransferStatus};
use super::controller::TransferController;
use crate::error::FilePilotError;
use crate::provider::{EntryType, Protocol, TransferProvider};

/// Minimum interval between two InProgress events for the same transfer.
/// Without it a fast LAN transfer emits thousands of events per second and
/// floods the UI thread.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(200);

/// Message used for every user cancellation, so callers can recognise it.
pub const CANCELLED_MESSAGE: &str = "Cancelled by user";

/// Note on a sync file left alone because neither copy changed.
const UNCHANGED_MESSAGE: &str = "Unchanged since the last sync";

/// Give the destination file the source's modification time, so later sync
/// comparisons see the two copies as identical. Best effort: a failure only
/// logs, because the data itself was transferred correctly.
async fn preserve_mtime(
    dest: &dyn TransferProvider,
    dest_path: &str,
    modified: Option<chrono::DateTime<chrono::Utc>>,
) {
    let Some(modified) = modified else { return };
    if !dest.capabilities().can_set_modified {
        return;
    }
    if let Err(e) = dest.set_modified(dest_path, modified).await {
        tracing::debug!("Could not preserve modification time of {}: {}", dest_path, e);
    }
}

/// The transfer engine orchestrates file transfers between providers.
///
/// It uses streaming I/O (read_file → write_file) with configurable
/// buffer sizes and emits progress events via a channel.
pub struct TransferEngine {
    /// Buffer size for chunked I/O (default 256KB).
    buffer_size: usize,
}

impl Default for TransferEngine {
    fn default() -> Self {
        Self {
            buffer_size: 256 * 1024, // 256KB chunks
        }
    }
}

/// Builds progress events for one transfer.
struct Reporter<'a> {
    tx: &'a mpsc::UnboundedSender<TransferProgress>,
    id: &'a str,
    source_path: &'a str,
    dest_path: &'a str,
    is_upload: bool,
    total_bytes: Option<u64>,
}

impl Reporter<'_> {
    fn send(&self, status: TransferStatus, transferred: u64, speed_bps: u64, error: Option<String>) {
        let eta_seconds = match (status, self.total_bytes) {
            (TransferStatus::Completed, _) => Some(0),
            (_, Some(total)) if speed_bps > 0 => Some(total.saturating_sub(transferred) / speed_bps),
            _ => None,
        };
        let _ = self.tx.send(TransferProgress {
            id: self.id.to_string(),
            source_path: self.source_path.to_string(),
            dest_path: self.dest_path.to_string(),
            is_upload: self.is_upload,
            total_bytes: self.total_bytes,
            transferred_bytes: transferred,
            speed_bps,
            eta_seconds,
            status,
            error,
        });
    }
}

fn cancelled() -> FilePilotError {
    FilePilotError::Transfer(CANCELLED_MESSAGE.to_string())
}

/// Block while paused. Returns `Err` if the transfer is cancelled meanwhile.
async fn wait_while_paused(
    ctrl: &TransferController,
    on_pause: impl Fn(),
) -> Result<(), FilePilotError> {
    let mut announced = false;
    while ctrl.is_paused.load(Ordering::Relaxed) {
        if ctrl.is_cancelled.load(Ordering::Relaxed) {
            return Err(cancelled());
        }
        if !announced {
            on_pause();
            announced = true;
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    if ctrl.is_cancelled.load(Ordering::Relaxed) {
        return Err(cancelled());
    }
    Ok(())
}

/// Copy the current destination aside before a sync overwrites it.
async fn backup_existing(dest: &dyn TransferProvider, dest_path: &str, job_id: &str) {
    let backup_dir = crate::paths::backups_dir()
        .join("sync")
        .join(crate::paths::sanitize_for_filename(job_id));
    if tokio::fs::create_dir_all(&backup_dir).await.is_err() {
        return;
    }
    let backup_path = backup_dir.join(format!(
        "{}_{}.bak",
        crate::paths::sanitize_for_filename(dest_path),
        chrono::Utc::now().timestamp()
    ));
    let Ok(mut reader) = dest.read_file(dest_path, 0).await else { return };
    let Ok(mut file) = tokio::fs::File::create(&backup_path).await else { return };
    match tokio::io::copy(&mut reader, &mut file).await {
        Ok(_) => {
            let _ = file.flush().await;
            info!("Created pre-overwrite backup: {}", backup_path.display());
        }
        Err(e) => {
            warn!("Backup of {} failed: {}", dest_path, e);
            drop(file);
            let _ = tokio::fs::remove_file(&backup_path).await;
        }
    }
}

/// How a folder transfer runs.
#[derive(Debug, Clone)]
pub struct DirOptions {
    /// Files copied at the same time.
    pub concurrency: usize,
    /// Skip files the destination already has (same size, not older).
    pub skip_unchanged: bool,
    /// Extra attempts for a file after a temporary error.
    pub retries: u32,
    /// Files and folders left out (see [`crate::glob::ExcludeSet`]).
    pub exclude: Vec<String>,
}

impl Default for DirOptions {
    fn default() -> Self {
        Self { concurrency: 4, skip_unchanged: false, retries: 3, exclude: Vec::new() }
    }
}

/// What a folder transfer did.
#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct DirReport {
    pub files_total: usize,
    pub copied: usize,
    /// Already present and unchanged at the destination.
    pub skipped: usize,
    /// Left out because they changed on both sides (folder sync).
    pub conflicts: usize,
    pub bytes_copied: u64,
    /// `(source path, error)` of every file that could not be copied.
    pub failed: Vec<(String, String)>,
    /// Links to folders, which are not followed.
    pub links_skipped: Vec<String>,
    /// The server copied the files itself.
    pub server_side_copy: bool,
    /// Files and folders left out by the exclude patterns.
    pub excluded: usize,
    /// `(source path, name used here)` for files this computer could not
    /// hold under their own name (see [`crate::winname`]).
    pub renamed: Vec<(String, String)>,
    /// Neither files nor folders (sockets, devices…) or names no real file
    /// can have: not copied.
    pub left_out: usize,
    /// Where the copied files went (destination paths), so what a sync
    /// changed can be acted on (e.g. a CDN cache cleared); at most
    /// [`MAX_COPIED_PATHS`], `copied` counts them all.
    pub copied_paths: Vec<String>,
}

/// Most destination paths a folder report lists.
pub const MAX_COPIED_PATHS: usize = 5000;

impl DirReport {
    /// What was in the source but not copied (links to folders, excluded,
    /// changed on both sides, special files): a move must keep its source.
    pub fn not_copied(&self) -> Option<String> {
        let mut parts = Vec::new();
        let n = |k: usize, one: &str, many: &str| format!("{} {}", k, if k == 1 { one } else { many });
        if !self.links_skipped.is_empty() {
            parts.push(n(self.links_skipped.len(), "link to a folder", "links to folders"));
        }
        if self.excluded > 0 {
            parts.push(n(self.excluded, "excluded item", "excluded items"));
        }
        if self.conflicts > 0 {
            parts.push(n(self.conflicts, "file changed on both sides", "files changed on both sides"));
        }
        if self.left_out > 0 {
            parts.push(n(self.left_out, "special item", "special items"));
        }
        if parts.is_empty() {
            None
        } else {
            Some(parts.join(", "))
        }
    }

    /// Error text when some files failed, `None` when all went well.
    pub fn failure_summary(&self) -> Option<String> {
        let (path, err) = self.failed.first()?;
        let more = if self.failed.len() > 1 { format!(" (and {} more)", self.failed.len() - 1) } else { String::new() };
        Some(format!(
            "{} of {} file(s) could not be copied; {} copied. First error: {}: {}{}",
            self.failed.len(),
            self.files_total,
            self.copied,
            path,
            err,
            more
        ))
    }

    /// Short note for a successful run (skipped files, conflicts, links).
    pub fn note(&self) -> Option<String> {
        let mut parts = Vec::new();
        if self.skipped > 0 {
            parts.push(format!("{} unchanged file(s) skipped", self.skipped));
        }
        if self.conflicts > 0 {
            parts.push(format!("{} file(s) skipped because they changed on both sides (review them in the Scheduler tab)", self.conflicts));
        }
        if !self.links_skipped.is_empty() {
            parts.push(format!("{} link(s) to folders not followed", self.links_skipped.len()));
        }
        if let Some((from, to)) = self.renamed.first() {
            let old = from.rsplit(['/', '\\']).next().unwrap_or(from);
            let more = if self.renamed.len() > 1 { format!(" and {} more", self.renamed.len() - 1) } else { String::new() };
            parts.push(format!("saved under a name this computer allows: {} as {}{}", old, to, more));
        }
        if parts.is_empty() { None } else { Some(parts.join("; ")) }
    }
}

/// Counts for a folder transfer that has not run yet.
#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct DirPreview {
    pub files: usize,
    pub bytes: u64,
    pub to_copy: usize,
    pub bytes_to_copy: u64,
    pub unchanged: usize,
    pub links_skipped: usize,
    /// Files and folders left out by the exclude patterns.
    pub excluded: usize,
}

/// One file found while scanning a folder.
struct FileItem {
    source: String,
    dest: String,
    size: u64,
    modified: Option<DateTime<Utc>>,
    /// Size and time of the file already at the destination, if any.
    dest_existing: Option<(Option<u64>, Option<DateTime<Utc>>)>,
}

impl FileItem {
    /// The destination already has this file: same size and not older (a
    /// server that cannot keep file times shows the upload time, which is
    /// newer). Without times on either side the size decides.
    fn unchanged(&self) -> bool {
        let Some((size, modified)) = &self.dest_existing else { return false };
        if *size != Some(self.size) {
            return false;
        }
        match (self.modified, modified) {
            (Some(src), Some(dst)) => dst.timestamp() >= src.timestamp() - 2,
            _ => true,
        }
    }
}

#[derive(Default)]
struct TreeScan {
    files: Vec<FileItem>,
    links_skipped: Vec<String>,
    /// Left out by the exclude patterns.
    exclude: crate::glob::ExcludeSet,
    /// Source folder the scan started from (for relative paths).
    root: String,
    excluded: usize,
    /// `(source path, new name)` of entries saved under another name.
    renamed: Vec<(String, String)>,
    /// Special files and impossible names, not copied.
    left_out: usize,
}

type DestKey = (usize, String);

fn destination_locks() -> &'static std::sync::Mutex<HashMap<DestKey, Arc<tokio::sync::Mutex<()>>>> {
    static LOCKS: std::sync::OnceLock<std::sync::Mutex<HashMap<DestKey, Arc<tokio::sync::Mutex<()>>>>> = std::sync::OnceLock::new();
    LOCKS.get_or_init(Default::default)
}

/// Held while a file is written; dropping it lets the next writer in.
struct DestinationGuard {
    key: DestKey,
    guard: Option<tokio::sync::OwnedMutexGuard<()>>,
}

impl Drop for DestinationGuard {
    fn drop(&mut self) {
        self.guard.take();
        let mut map = destination_locks().lock().unwrap_or_else(|e| e.into_inner());
        if map.get(&self.key).is_some_and(|m| Arc::strong_count(m) == 1) {
            map.remove(&self.key);
        }
    }
}

/// Wait until no other transfer writes `path` on `dest`. A server is told
/// apart by its connection (the provider shared by its transfers); this
/// computer is one place whichever provider value reaches it.
async fn lock_destination(dest: &dyn TransferProvider, path: &str) -> DestinationGuard {
    let server = if dest.protocol() == Protocol::Local { 0 } else { dest as *const dyn TransferProvider as *const () as usize };
    let key = (server, path.to_string());
    let lock = destination_locks()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(key.clone())
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
        .clone();
    let guard = lock.lock_owned().await;
    DestinationGuard { key, guard: Some(guard) }
}

fn is_cancelled(controller: Option<&TransferController>) -> bool {
    controller.map(|c| c.is_cancelled.load(Ordering::Relaxed)).unwrap_or(false)
}

fn is_cancel_error(e: &FilePilotError) -> bool {
    matches!(e, FilePilotError::Transfer(m) if m == CANCELLED_MESSAGE)
}

/// After an upload, check the server holds exactly the bytes that were sent:
/// a connection or middlebox that drops the end of a file can otherwise
/// leave a short file behind while the transfer reports success. Retried
/// like a network error. Skipped when the setting is off or the server does
/// not report sizes.
async fn verify_size(
    controller: Option<&TransferController>,
    dest: &dyn TransferProvider,
    path: &str,
    expected: u64,
) -> Result<(), FilePilotError> {
    if !controller.map(|c| c.verify_size_active.load(Ordering::Relaxed)).unwrap_or(false) {
        return Ok(());
    }
    if let Ok(st) = dest.stat(path).await {
        if let Some(size) = st.size {
            if size != expected {
                return Err(FilePilotError::Transfer(format!(
                    "Upload check failed: the server has {} of {} bytes",
                    size, expected
                )));
            }
        }
    }
    Ok(())
}

/// Whether trying again may help (network, timeouts, server hiccups) — not
/// for missing files, permissions, logins or unsupported operations.
fn is_retryable(e: &FilePilotError) -> bool {
    use crate::provider::ProviderError as P;
    match e {
        FilePilotError::Provider(
            P::NotFound(_) | P::PermissionDenied(_) | P::AuthenticationFailed(_) | P::Unsupported(_) | P::AlreadyExists(_),
        ) => false,
        FilePilotError::Transfer(m) => !(m == CANCELLED_MESSAGE || m.contains("is a folder")),
        FilePilotError::Config(_) | FilePilotError::Credential(_) => false,
        _ => true,
    }
}

impl TransferEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_buffer_size(mut self, size: usize) -> Self {
        self.buffer_size = size;
        self
    }

    /// Transfer a single file from source provider to destination provider.
    ///
    /// Streams bytes from `source.read_file()` into `dest.write_file()` in chunks,
    /// sending `TransferProgress` updates through the provided channel.
    ///
    /// * Object stores (`atomic_upload`) are written in place: their uploads
    ///   only become visible when complete, and a partial-file + rename would
    ///   cost a full server-side copy (and fail above 5 GB on S3).
    /// * Other destinations receive `<name>.filepilot-partial`, which is
    ///   resumed on the next attempt when the destination supports appends,
    ///   and renamed over the target once everything arrived.
    pub async fn transfer_file(
        &self,
        source: &dyn TransferProvider,
        dest: &dyn TransferProvider,
        source_path: &str,
        dest_path: &str,
        transfer_id: &str,
        progress_tx: mpsc::UnboundedSender<TransferProgress>,
        controller: Option<&TransferController>,
    ) -> Result<(), FilePilotError> {
        // One transfer at a time into a destination file: two (the same
        // file dropped twice, a retry while it still runs, a sync meanwhile)
        // would write the same partial file and spoil it.
        let _one_writer = lock_destination(dest, dest_path).await;

        // Get source file metadata for total size
        let stat = source.stat(source_path).await?;
        if stat.entry_type == EntryType::Directory {
            return Err(FilePilotError::Transfer(format!("{} is a folder, not a file", source_path)));
        }
        let total_bytes = stat.size;
        let is_upload = source.protocol() == Protocol::Local;
        let report = Reporter {
            tx: &progress_tx,
            id: transfer_id,
            source_path,
            dest_path,
            is_upload,
            total_bytes,
        };
        let dest_caps = dest.capabilities();
        let source_caps = source.capabilities();

        // DB / Sync flags setup
        let mut db_pool: Option<sqlx::SqlitePool> = None;
        let mut job_id: Option<String> = None;
        let mut is_sync = false;

        if let Some(ctrl) = controller {
            if ctrl.is_cancelled.load(Ordering::Relaxed) {
                report.send(TransferStatus::Cancelled, 0, 0, Some(CANCELLED_MESSAGE.to_string()));
                return Err(cancelled());
            }
            is_sync = ctrl.is_sync_operation.load(Ordering::Relaxed);
            if is_sync {
                db_pool = ctrl.sqlite_pool.lock().unwrap_or_else(|e| e.into_inner()).clone();
                job_id = ctrl.job_id.lock().unwrap_or_else(|e| e.into_inner()).clone();
            }
        }

        // Check destination file existence and handle sync conflicts
        let dest_stat = dest
            .stat(dest_path)
            .await
            .ok()
            .filter(|st| st.entry_type != EntryType::Directory);
        let dest_exists = dest_stat.is_some();

        let mut file_path = dest_path.to_string();
        if let Some(ctrl) = controller {
            if let Some(ref d_root) = *ctrl.dest_root.lock().unwrap_or_else(|e| e.into_inner()) {
                if dest_path.starts_with(d_root) {
                    file_path = dest_path[d_root.len()..].trim_start_matches(['/', '\\']).to_string().replace('\\', "/");
                }
            }
        }

        if is_sync {
            if let (Some(ref pool), Some(ref jid), Some(ref dest_st)) = (&db_pool, &job_id, &dest_stat) {
                // Fetch last synced state
                let last_state = sqlx::query_as::<_, (i64, String, Option<String>, Option<i64>)>(
                    "SELECT last_sync_size, last_sync_mtime, dest_mtime, dest_size FROM sync_file_states WHERE job_id = ? AND file_path = ?"
                )
                .bind(jid)
                .bind(&file_path)
                .fetch_optional(pool)
                .await;

                if let Ok(Some((last_size, last_mtime_str, last_dest_mtime, last_dest_size))) = last_state {
                    let dest_size = dest_st.size.unwrap_or(0) as i64;
                    let last_mtime = chrono::DateTime::parse_from_rfc3339(&last_mtime_str).ok();
                    // Compare the destination with its own time at the last
                    // sync: where file times cannot be set it differs from
                    // the source's, which would look like a change.
                    let last_dest = last_dest_mtime
                        .as_deref()
                        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                        .or(last_mtime);

                    let mut dest_changed = dest_size != last_dest_size.unwrap_or(last_size);
                    if let (Some(lm), Some(dm)) = (last_dest, dest_st.modified) {
                        if (lm.timestamp() - dm.timestamp()).abs() > 2 {
                            dest_changed = true;
                        }
                    }

                    let src_size = stat.size.unwrap_or(0) as i64;
                    let mut src_changed = src_size != last_size;
                    if let (Some(lm), Some(sm)) = (last_mtime, stat.modified) {
                        if (lm.timestamp() - sm.timestamp()).abs() > 2 {
                            src_changed = true;
                        }
                    }

                    if dest_changed && src_changed {
                        info!("Genuine conflict detected for: {}", dest_path);
                        let conflict_id = uuid::Uuid::new_v4().to_string();
                        let src_mtime_val = stat.modified.map(|dt| dt.to_rfc3339()).unwrap_or_default();
                        let dest_mtime_val = dest_st.modified.map(|dt| dt.to_rfc3339()).unwrap_or_default();
                        let _ = sqlx::query(
                            "INSERT OR REPLACE INTO sync_conflicts (id, job_id, file_path, local_path, remote_path, local_size, local_mtime, remote_size, remote_mtime, resolved) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)"
                        )
                        .bind(&conflict_id)
                        .bind(jid)
                        .bind(&file_path)
                        .bind(source_path)
                        .bind(dest_path)
                        .bind(src_size)
                        .bind(&src_mtime_val)
                        .bind(dest_size)
                        .bind(&dest_mtime_val)
                        .execute(pool)
                        .await;

                        report.send(
                            TransferStatus::Failed,
                            0,
                            0,
                            Some("Sync Conflict: modified on both sides".to_string()),
                        );
                        return Ok(()); // Skip the conflicting file
                    }
                    if !dest_changed && !src_changed {
                        // Neither copy changed since the last sync (e.g. the
                        // destination's copy was chosen to resolve a conflict).
                        report.send(TransferStatus::Completed, 0, 0, Some(UNCHANGED_MESSAGE.to_string()));
                        return Ok(());
                    }
                }
            }
        }

        // Overwrite safety for sync jobs: keep a copy of what we replace.
        if is_sync && dest_exists {
            backup_existing(dest, dest_path, job_id.as_deref().unwrap_or("default")).await;
        }

        let atomic = dest_caps.atomic_upload;
        let dest_partial_path = format!("{}.filepilot-partial", dest_path);
        let write_target: &str = if atomic { dest_path } else { &dest_partial_path };
        let mut offset = 0u64;

        if !atomic {
            if let Ok(partial_stat) = dest.stat(&dest_partial_path).await {
                let partial_size = partial_stat.size.unwrap_or(0);
                let total_sz = total_bytes.unwrap_or(0);
                let can_continue = dest_caps.can_append
                    && source_caps.can_resume
                    && partial_size > 0
                    && total_sz > 0
                    && partial_size <= total_sz;
                if can_continue {
                    let mut integrity_ok = true;
                    if source.protocol() == Protocol::Local && dest.protocol() == Protocol::Local {
                        match (
                            self.compute_provider_sha256_range(source, source_path, partial_size).await,
                            self.compute_provider_sha256_range(dest, &dest_partial_path, partial_size).await,
                        ) {
                            (Ok(a), Ok(b)) if a == b => {}
                            _ => {
                                integrity_ok = false;
                                warn!("Partial file integrity mismatch. Discarding partial file.");
                            }
                        }
                    }
                    if integrity_ok {
                        offset = partial_size;
                        info!("Resuming transfer of {} from offset {}", dest_path, offset);
                    } else {
                        let _ = dest.delete_file(&dest_partial_path).await;
                    }
                } else {
                    let _ = dest.delete_file(&dest_partial_path).await;
                }
            }
        }

        // Open streams
        let mut reader = source.read_file(source_path, offset).await?;
        let mut writer = dest.write_file(write_target, offset, total_bytes).await?;

        let mut transferred: u64 = offset;
        let mut buffer = vec![0u8; self.buffer_size];
        let start_time = Instant::now();
        let mut last_emit = Instant::now() - PROGRESS_INTERVAL;
        // Speed is measured over a sliding window so it reacts to changes.
        let mut window_start = Instant::now();
        let mut window_bytes: u64 = 0;
        let mut speed_bps: u64 = 0;

        report.send(TransferStatus::InProgress, transferred, 0, None);

        loop {
            if let Some(ctrl) = controller {
                if ctrl.is_cancelled.load(Ordering::Relaxed) {
                    report.send(TransferStatus::Cancelled, transferred, 0, Some(CANCELLED_MESSAGE.to_string()));
                    return Err(cancelled());
                }
                if ctrl.is_paused.load(Ordering::Relaxed) {
                    let paused_at = transferred;
                    if let Err(e) = wait_while_paused(ctrl, || {
                        report.send(TransferStatus::Paused, paused_at, 0, None)
                    })
                    .await
                    {
                        report.send(TransferStatus::Cancelled, transferred, 0, Some(CANCELLED_MESSAGE.to_string()));
                        return Err(e);
                    }
                    window_start = Instant::now();
                    window_bytes = 0;
                }
            }

            let bytes_read = reader
                .read(&mut buffer)
                .await
                .map_err(|e| FilePilotError::Transfer(format!("Read error: {}", e)))?;

            if bytes_read == 0 {
                break; // EOF
            }

            writer
                .write_all(&buffer[..bytes_read])
                .await
                .map_err(|e| FilePilotError::Transfer(format!("Write error: {}", e)))?;

            transferred += bytes_read as u64;
            window_bytes += bytes_read as u64;

            // Speed limit (shared with the other files of this transfer and
            // with every other transfer for the global limit).
            if let Some(ctrl) = controller {
                ctrl.throttle(bytes_read as u64).await;
            }

            let window = window_start.elapsed();
            if window >= Duration::from_secs(1) {
                let instant = (window_bytes as f64 / window.as_secs_f64()) as u64;
                speed_bps = if speed_bps == 0 { instant } else { (speed_bps * 3 + instant) / 4 };
                window_start = Instant::now();
                window_bytes = 0;
            } else if speed_bps == 0 {
                let elapsed = start_time.elapsed().as_secs_f64();
                if elapsed > 0.0 {
                    speed_bps = ((transferred - offset) as f64 / elapsed) as u64;
                }
            }

            if last_emit.elapsed() >= PROGRESS_INTERVAL {
                report.send(TransferStatus::InProgress, transferred, speed_bps, None);
                last_emit = Instant::now();
            }
        }

        // Flush and shutdown writer to finalize transfer (completes multipart
        // uploads on object stores and the STOR on FTP).
        writer
            .flush()
            .await
            .map_err(|e| FilePilotError::Transfer(format!("Flush error: {}", e)))?;
        writer
            .shutdown()
            .await
            .map_err(|e| FilePilotError::Transfer(format!("Finalize error: {}", e)))?;
        drop(writer);
        drop(reader);

        // A connection that drops mid-stream can look like a clean EOF.
        if let Some(total) = total_bytes {
            if transferred < total {
                return Err(FilePilotError::Transfer(format!(
                    "Transfer incomplete: received {} of {} bytes (the connection was probably interrupted; retry to resume)",
                    transferred, total
                )));
            }
        }

        verify_size(controller, dest, write_target, transferred).await?;

        // Integrity Checksum Verification
        if let Some(ctrl) = controller {
            if ctrl.integrity_check_active.load(Ordering::Relaxed) {
                report.send(
                    TransferStatus::InProgress,
                    transferred,
                    0,
                    Some("Verifying checksum integrity (SHA-256)...".to_string()),
                );
                let read_back = ctrl.integrity_read_back.load(Ordering::Relaxed);
                let src_hash = self.hash_of(source, source_path, read_back).await?;
                let dest_hash = match src_hash {
                    Some(_) => self.hash_of(dest, write_target, read_back).await?,
                    None => None,
                };
                if let (Some(src_hash), Some(dest_hash)) = (&src_hash, &dest_hash) {
                if src_hash != dest_hash {
                    let _ = dest.delete_file(write_target).await;
                    return Err(FilePilotError::Transfer(
                        "Integrity check failed: checksum mismatch".to_string(),
                    ));
                }
                info!("Integrity check passed! Hash matches: {}", src_hash);
                } else {
                    info!("Not verified by checksum: the server cannot compute one, and reading the copy back is off");
                }
            }
        }

        if !atomic {
            // Over the old file, keeping its permissions.
            crate::provider::replace_with(dest, &dest_partial_path, dest_path, dest_stat.as_ref()).await.map_err(|e| {
                FilePilotError::Transfer(format!("Rename completed file failed: {}", e))
            })?;
        }
        if !dest_exists {
            // A new file: the connection's permissions for new files, if set.
            crate::provider::apply_new_mode(dest, dest_path, false).await;
        }

        preserve_mtime(dest, dest_path, stat.modified).await;

        // Update sync history state
        if is_sync {
            if let (Some(ref pool), Some(ref jid)) = (&db_pool, &job_id) {
                let new_mtime = stat.modified.map(|dt| dt.to_rfc3339()).unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
                let new_size = stat.size.unwrap_or(0) as i64;
                let dest_now = dest.stat(dest_path).await.ok();
                let dest_mtime = dest_now.as_ref().and_then(|st| st.modified).map(|dt| dt.to_rfc3339());
                let dest_size = dest_now.as_ref().and_then(|st| st.size).map(|s| s as i64);
                let _ = sqlx::query(
                    "INSERT OR REPLACE INTO sync_file_states (job_id, file_path, last_sync_size, last_sync_mtime, dest_mtime, dest_size) VALUES (?, ?, ?, ?, ?, ?)"
                )
                .bind(jid)
                .bind(&file_path)
                .bind(new_size)
                .bind(&new_mtime)
                .bind(&dest_mtime)
                .bind(dest_size)
                .execute(pool)
                .await;
                info!("Updated sync state for {}: size={}, mtime={}", dest_path, new_size, new_mtime);
            }
        }

        report.send(TransferStatus::Completed, transferred, 0, None);
        Ok(())
    }

    /// Walk `source_path` recursively and collect every file to copy. Creates
    /// the destination folders unless `dry_run`. With `with_dest` the
    /// destination folders are listed too, so unchanged files can be skipped
    /// without a request per file.
    #[allow(clippy::too_many_arguments)]
    fn collect_tree<'a>(
        &'a self,
        source: &'a dyn TransferProvider,
        dest: &'a dyn TransferProvider,
        source_path: String,
        dest_path: String,
        with_dest: bool,
        dry_run: bool,
        out: &'a mut TreeScan,
        controller: Option<&'a TransferController>,
        depth: u32,
    ) -> Pin<Box<dyn Future<Output = Result<(), FilePilotError>> + Send + 'a>> {
        Box::pin(async move {
            if let Some(ctrl) = controller {
                if ctrl.is_cancelled.load(Ordering::Relaxed) {
                    return Err(cancelled());
                }
            }
            if depth > 128 {
                return Err(FilePilotError::Transfer(format!("{}: folder nesting too deep", source_path)));
            }
            if !dry_run {
                // A folder made here gets the connection's permissions for new folders.
                let made = dest.new_item_modes().dir.is_some() && dest.stat(&dest_path).await.is_err();
                dest.mkdir(&dest_path, true).await?;
                if made {
                    crate::provider::apply_new_mode(dest, &dest_path, true).await;
                }
            }
            let existing: HashMap<String, (Option<u64>, Option<DateTime<Utc>>)> = if with_dest {
                dest.list_dir(&dest_path)
                    .await
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|e| e.entry_type != EntryType::Directory)
                    .map(|e| (e.name.trim_end_matches('/').to_string(), (e.size, e.modified)))
                    .collect()
            } else {
                HashMap::new()
            };

            let entries = source.list_dir(&source_path).await?;
            // Downloads: names this computer cannot hold, or that differ
            // only in case from another one here, get a name that works.
            let to_this_computer = dest.protocol() == Protocol::Local;
            let mut names = crate::winname::FolderNames::default();
            for entry in entries {
                // Never copy our own temporary files.
                if entry.name.ends_with(".filepilot-partial") || entry.name.ends_with(".filepilot-parallel") {
                    continue;
                }
                let name = entry.name.trim_end_matches('/').to_string();
                if crate::paths::is_unsafe_listed_name(&name) {
                    if !name.is_empty() && name != "." && name != ".." {
                        out.left_out += 1;
                    }
                    continue;
                }
                let relative_name = if to_this_computer {
                    names.name_for(&name, crate::winname::STRICT_CHARS, crate::winname::CASE_INSENSITIVE)
                } else {
                    name.clone()
                };

                let next_source = format!("{}/{}", source_path.trim_end_matches(['/', '\\']), name);
                let next_dest = format!("{}/{}", dest_path.trim_end_matches(['/', '\\']), relative_name);

                if !out.exclude.is_empty() {
                    let rel = next_source.strip_prefix(out.root.as_str()).unwrap_or(&next_source);
                    if out.exclude.is_excluded(rel) {
                        out.excluded += 1;
                        continue;
                    }
                }

                let (kind, size, modified) = match entry.entry_type {
                    EntryType::Symlink => match source.stat(&next_source).await {
                        // A link to a file is copied as that file; a link to
                        // a folder is skipped (it could loop back on itself).
                        Ok(target) if target.entry_type == EntryType::File => (EntryType::File, target.size, target.modified),
                        Ok(_) => {
                            out.links_skipped.push(next_source);
                            continue;
                        }
                        Err(_) => {
                            out.links_skipped.push(next_source);
                            continue;
                        }
                    },
                    EntryType::Other => {
                        out.left_out += 1;
                        continue;
                    }
                    t => (t, entry.size, entry.modified),
                };

                if relative_name != name {
                    out.renamed.push((next_source.clone(), relative_name.clone()));
                }
                if kind == EntryType::Directory {
                    self.collect_tree(source, dest, next_source, next_dest, with_dest, dry_run, out, controller, depth + 1)
                        .await?;
                } else {
                    out.files.push(FileItem {
                        source: next_source,
                        dest: next_dest,
                        size: size.unwrap_or(0),
                        modified,
                        dest_existing: existing.get(&relative_name).cloned(),
                    });
                }
            }
            Ok(())
        })
    }

    /// [`Self::transfer_file`], tried again (resuming where possible) after a
    /// temporary error, waiting 1 s, 2 s, 4 s… between attempts.
    #[allow(clippy::too_many_arguments)]
    pub async fn transfer_file_retrying(
        &self,
        source: &dyn TransferProvider,
        dest: &dyn TransferProvider,
        source_path: &str,
        dest_path: &str,
        transfer_id: &str,
        progress_tx: mpsc::UnboundedSender<TransferProgress>,
        controller: Option<&TransferController>,
        retries: u32,
    ) -> Result<(), FilePilotError> {
        let mut attempt = 0u32;
        loop {
            match self
                .transfer_file(source, dest, source_path, dest_path, transfer_id, progress_tx.clone(), controller)
                .await
            {
                Ok(()) => return Ok(()),
                Err(e) => {
                    if is_cancelled(controller) || is_cancel_error(&e) || attempt >= retries || !is_retryable(&e) {
                        return Err(e);
                    }
                    attempt += 1;
                    let wait = Duration::from_secs(1 << (attempt - 1));
                    warn!("{} failed ({}); retry {} of {} in {:?}", source_path, e, attempt, retries, wait);
                    let deadline = Instant::now() + wait;
                    while Instant::now() < deadline {
                        if is_cancelled(controller) {
                            return Err(cancelled());
                        }
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                }
            }
        }
    }

    /// Count what a folder copy would do, without changing anything.
    pub async fn preview_dir(
        &self,
        source: &dyn TransferProvider,
        dest: &dyn TransferProvider,
        source_path: &str,
        dest_path: &str,
        skip_unchanged: bool,
        exclude: &[String],
    ) -> Result<DirPreview, FilePilotError> {
        let mut scan = TreeScan {
            exclude: crate::glob::ExcludeSet::new(exclude),
            root: source_path.trim_end_matches(['/', '\\']).to_string(),
            ..Default::default()
        };
        self.collect_tree(source, dest, source_path.to_string(), dest_path.to_string(), skip_unchanged, true, &mut scan, None, 0)
            .await?;
        let mut p = DirPreview { links_skipped: scan.links_skipped.len(), excluded: scan.excluded, ..Default::default() };
        for f in &scan.files {
            p.files += 1;
            p.bytes += f.size;
            if skip_unchanged && f.unchanged() {
                p.unchanged += 1;
            } else {
                p.to_copy += 1;
                p.bytes_to_copy += f.size;
            }
        }
        Ok(p)
    }

    /// Recursively transfer a directory (see [`Self::transfer_dir_with_report`]).
    /// Fails if any file could not be copied, after trying all of them.
    pub fn transfer_dir<'a>(
        &'a self,
        source: &'a dyn TransferProvider,
        dest: &'a dyn TransferProvider,
        source_path: &'a str,
        dest_path: &'a str,
        transfer_id: &'a str,
        progress_tx: mpsc::UnboundedSender<TransferProgress>,
        controller: Option<&'a TransferController>,
    ) -> Pin<Box<dyn Future<Output = Result<(), FilePilotError>> + Send + 'a>> {
        Box::pin(async move {
            let report = self
                .transfer_dir_with_report(source, dest, source_path, dest_path, transfer_id, progress_tx, controller, DirOptions::default())
                .await?;
            match report.failure_summary() {
                Some(summary) => Err(FilePilotError::Transfer(summary)),
                None => Ok(()),
            }
        })
    }

    /// Recursively transfer a directory from source provider to destination
    /// provider, several files at a time.
    ///
    /// Progress is reported as one aggregated transfer (bytes of the whole
    /// tree) under `transfer_id`. A file that fails is retried, then recorded
    /// in the report while the others continue; only cancelling, or failing
    /// to list the source, stops the whole transfer.
    #[allow(clippy::too_many_arguments)]
    pub async fn transfer_dir_with_report(
        &self,
        source: &dyn TransferProvider,
        dest: &dyn TransferProvider,
        source_path: &str,
        dest_path: &str,
        transfer_id: &str,
        progress_tx: mpsc::UnboundedSender<TransferProgress>,
        controller: Option<&TransferController>,
        options: DirOptions,
    ) -> Result<DirReport, FilePilotError> {
        let is_upload = source.protocol() == Protocol::Local;
        let mut report_tx = Reporter {
            tx: &progress_tx,
            id: transfer_id,
            source_path,
            dest_path,
            is_upload,
            total_bytes: None,
        };
        report_tx.send(TransferStatus::InProgress, 0, 0, Some("Scanning folder…".to_string()));

        let mut scan = TreeScan {
            exclude: crate::glob::ExcludeSet::new(&options.exclude),
            root: source_path.trim_end_matches(['/', '\\']).to_string(),
            ..Default::default()
        };
        if let Err(e) = self
            .collect_tree(
                source,
                dest,
                source_path.to_string(),
                dest_path.to_string(),
                options.skip_unchanged,
                false,
                &mut scan,
                controller,
                0,
            )
            .await
        {
            if is_cancelled(controller) {
                report_tx.send(TransferStatus::Cancelled, 0, 0, Some(CANCELLED_MESSAGE.to_string()));
            }
            return Err(e);
        }

        let mut report = DirReport {
            files_total: scan.files.len(),
            excluded: scan.excluded,
            links_skipped: scan.links_skipped.clone(),
            renamed: scan.renamed.clone(),
            left_out: scan.left_out,
            ..Default::default()
        };

        // Unchanged files are not copied again (resuming an interrupted job).
        let mut to_copy = Vec::new();
        for f in scan.files {
            if options.skip_unchanged && f.unchanged() {
                report.skipped += 1;
            } else {
                to_copy.push(f);
            }
        }
        let grand_total: u64 = to_copy.iter().map(|f| f.size).sum();
        report_tx.total_bytes = Some(grand_total);
        let report_tx = report_tx;
        report_tx.send(TransferStatus::InProgress, 0, 0, None);

        // Within one connection (or one computer) the server copies the data
        // itself instead of sending it through this app.
        let same_endpoint = std::ptr::eq(
            source as *const dyn TransferProvider as *const u8,
            dest as *const dyn TransferProvider as *const u8,
        ) || (source.protocol() == Protocol::Local && dest.protocol() == Protocol::Local);
        // Folder syncs keep the streaming path: it checks for conflicts and
        // backs up what it overwrites.
        let is_sync = controller.map(|c| c.is_sync_operation.load(Ordering::Relaxed)).unwrap_or(false);
        let server_side = same_endpoint && !is_sync && source.capabilities().can_server_side_copy;
        report.server_side_copy = server_side;

        let limit = [source.capabilities().max_parallel, dest.capabilities().max_parallel]
            .into_iter()
            .flatten()
            .min()
            .map(|m| m.max(1) as usize)
            .unwrap_or(usize::MAX);
        let concurrency = options.concurrency.clamp(1, 16).min(limit);

        let start = Instant::now();
        let done_bytes = AtomicU64::new(0);
        let in_flight: std::sync::Mutex<HashMap<usize, u64>> = std::sync::Mutex::new(HashMap::new());
        let copied = AtomicUsize::new(0);
        let copied_paths: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
        let conflicts = AtomicUsize::new(0);
        // Files the sync check found unchanged after all.
        let skipped_later = AtomicUsize::new(0);
        let failures: std::sync::Mutex<Vec<(String, String)>> = std::sync::Mutex::new(Vec::new());
        let paused = AtomicBool::new(false);

        let emit = |status: TransferStatus| {
            let flying: u64 = in_flight.lock().unwrap_or_else(|e| e.into_inner()).values().sum();
            let so_far = done_bytes.load(Ordering::Relaxed) + flying;
            let elapsed = start.elapsed().as_secs_f64();
            let speed = if elapsed > 0.0 && status == TransferStatus::InProgress { (so_far as f64 / elapsed) as u64 } else { 0 };
            report_tx.send(status, so_far, speed, None);
        };

        futures::stream::iter(to_copy.into_iter().enumerate())
            .for_each_concurrent(concurrency, |(idx, item)| {
                let emit = &emit;
                let in_flight = &in_flight;
                let done_bytes = &done_bytes;
                let copied = &copied;
                let copied_paths = &copied_paths;
                let conflicts = &conflicts;
                let skipped_later = &skipped_later;
                let failures = &failures;
                let paused = &paused;
                async move {
                    if is_cancelled(controller) {
                        return;
                    }
                    let mut attempt = 0u32;
                    loop {
                        let saw_conflict = AtomicBool::new(false);
                        let saw_unchanged = AtomicBool::new(false);
                        let result = if server_side {
                            let r = source.copy(&item.source, &item.dest).await.map_err(FilePilotError::from);
                            if r.is_ok() {
                                preserve_mtime(dest, &item.dest, item.modified).await;
                            }
                            r
                        } else {
                            let (inner_tx, mut inner_rx) = mpsc::unbounded_channel::<TransferProgress>();
                            let file_fut =
                                self.transfer_file(source, dest, &item.source, &item.dest, transfer_id, inner_tx, controller);
                            let forward = async {
                                while let Some(p) = inner_rx.recv().await {
                                    match p.status {
                                        TransferStatus::InProgress | TransferStatus::Queued => {
                                            in_flight.lock().unwrap_or_else(|e| e.into_inner()).insert(idx, p.transferred_bytes);
                                            paused.store(false, Ordering::Relaxed);
                                            emit(TransferStatus::InProgress);
                                        }
                                        TransferStatus::Paused => {
                                            paused.store(true, Ordering::Relaxed);
                                            emit(TransferStatus::Paused);
                                        }
                                        // A file reported failed inside a folder sync
                                        // is a conflict (real errors are returned).
                                        TransferStatus::Failed => saw_conflict.store(true, Ordering::Relaxed),
                                        TransferStatus::Completed if p.error.as_deref() == Some(UNCHANGED_MESSAGE) => {
                                            saw_unchanged.store(true, Ordering::Relaxed)
                                        }
                                        TransferStatus::Cancelled | TransferStatus::Completed => {}
                                    }
                                }
                            };
                            let (r, ()) = tokio::join!(file_fut, forward);
                            r
                        };
                        in_flight.lock().unwrap_or_else(|e| e.into_inner()).remove(&idx);

                        match result {
                            Ok(()) => {
                                if saw_conflict.load(Ordering::Relaxed) {
                                    conflicts.fetch_add(1, Ordering::Relaxed);
                                } else if saw_unchanged.load(Ordering::Relaxed) {
                                    skipped_later.fetch_add(1, Ordering::Relaxed);
                                } else {
                                    copied.fetch_add(1, Ordering::Relaxed);
                                    done_bytes.fetch_add(item.size, Ordering::Relaxed);
                                    let mut paths = copied_paths.lock().unwrap_or_else(|e| e.into_inner());
                                    if paths.len() < MAX_COPIED_PATHS {
                                        paths.push(item.dest.clone());
                                    }
                                }
                                emit(TransferStatus::InProgress);
                                return;
                            }
                            Err(e) => {
                                if is_cancelled(controller) || is_cancel_error(&e) {
                                    return;
                                }
                                if attempt < options.retries && is_retryable(&e) {
                                    attempt += 1;
                                    let wait = Duration::from_secs(1 << (attempt - 1));
                                    warn!("{} failed ({}); retry {} of {} in {:?}", item.source, e, attempt, options.retries, wait);
                                    let deadline = Instant::now() + wait;
                                    while Instant::now() < deadline {
                                        if is_cancelled(controller) {
                                            return;
                                        }
                                        tokio::time::sleep(Duration::from_millis(100)).await;
                                    }
                                    continue;
                                }
                                failures.lock().unwrap_or_else(|e| e.into_inner()).push((item.source.clone(), e.to_string()));
                                return;
                            }
                        }
                    }
                }
            })
            .await;

        if is_cancelled(controller) {
            report_tx.send(TransferStatus::Cancelled, done_bytes.load(Ordering::Relaxed), 0, Some(CANCELLED_MESSAGE.to_string()));
            return Err(cancelled());
        }

        report.copied = copied.into_inner();
        report.copied_paths = copied_paths.into_inner().unwrap_or_else(|e| e.into_inner());
        report.copied_paths.sort();
        report.conflicts = conflicts.into_inner();
        report.skipped += skipped_later.into_inner();
        report.failed = failures.into_inner().unwrap_or_else(|e| e.into_inner());
        report.bytes_copied = done_bytes.into_inner();

        match report.failure_summary() {
            Some(summary) => report_tx.send(TransferStatus::Failed, report.bytes_copied, 0, Some(summary)),
            None => report_tx.send(TransferStatus::Completed, grand_total, 0, report.note()),
        }
        Ok(report)
    }

    /// The SHA-256 of a file: computed by the server itself where it can
    /// (SSH: `sha256sum`, no download); on this computer by reading it; on
    /// other servers by reading it back only when `read_back`. None: not
    /// checked (that would mean downloading the copy).
    async fn hash_of(&self, provider: &dyn TransferProvider, path: &str, read_back: bool) -> Result<Option<String>, FilePilotError> {
        if let Ok(Some(hash)) = provider.sha256(path).await {
            return Ok(Some(hash));
        }
        if provider.protocol() == crate::provider::Protocol::Local || read_back {
            return self.compute_provider_sha256(provider, path).await.map(Some);
        }
        Ok(None)
    }

    async fn compute_provider_sha256(
        &self,
        provider: &dyn TransferProvider,
        path: &str,
    ) -> Result<String, FilePilotError> {
        let mut reader = provider
            .read_file(path, 0)
            .await
            .map_err(|e| FilePilotError::Transfer(format!("Hash read failed: {}", e)))?;

        let mut hasher = sha2::Sha256::new();
        let mut buffer = vec![0u8; 64 * 1024];

        loop {
            let bytes_read = reader
                .read(&mut buffer)
                .await
                .map_err(|e| FilePilotError::Transfer(format!("Hash I/O error: {}", e)))?;
            if bytes_read == 0 {
                break;
            }
            hasher.update(&buffer[..bytes_read]);
        }

        Ok(format!("{:x}", hasher.finalize()))
    }

    async fn compute_provider_sha256_range(
        &self,
        provider: &dyn TransferProvider,
        path: &str,
        range_limit: u64,
    ) -> Result<String, FilePilotError> {
        let mut reader = provider
            .read_file(path, 0)
            .await
            .map_err(|e| FilePilotError::Transfer(format!("Hash read failed: {}", e)))?;

        let mut hasher = sha2::Sha256::new();
        let mut buffer = vec![0u8; 64 * 1024];
        let mut remaining = range_limit;

        while remaining > 0 {
            let chunk_size = std::cmp::min(buffer.len() as u64, remaining) as usize;
            let bytes_read = reader
                .read(&mut buffer[..chunk_size])
                .await
                .map_err(|e| FilePilotError::Transfer(format!("Hash I/O error: {}", e)))?;
            if bytes_read == 0 {
                break;
            }
            hasher.update(&buffer[..bytes_read]);
            remaining -= bytes_read as u64;
        }

        Ok(format!("{:x}", hasher.finalize()))
    }

    /// True when a segmented (multi-stream) transfer is possible between the
    /// two providers: ranged reads on the source, concurrent ranged writes on
    /// the destination.
    pub fn supports_parallel(source: &dyn TransferProvider, dest: &dyn TransferProvider) -> bool {
        source.capabilities().can_resume && dest.capabilities().can_random_write
    }

    /// Segmented transfer: `num_chunks` streams copy disjoint byte ranges of
    /// one file concurrently into `<dest>.filepilot-parallel`, which is renamed
    /// over the target once every segment finished. Falls back to
    /// [`TransferEngine::transfer_file`] when the providers can't do it.
    #[allow(clippy::too_many_arguments)]
    pub async fn transfer_file_parallel(
        &self,
        source: &dyn TransferProvider,
        dest: &dyn TransferProvider,
        source_path: &str,
        dest_path: &str,
        total_bytes: u64,
        num_chunks: u32,
        transfer_id: &str,
        progress_tx: mpsc::UnboundedSender<TransferProgress>,
        controller: Option<&TransferController>,
    ) -> Result<(), FilePilotError> {
        if !Self::supports_parallel(source, dest) || total_bytes == 0 {
            return self
                .transfer_file(source, dest, source_path, dest_path, transfer_id, progress_tx, controller)
                .await;
        }

        // An interrupted sequential transfer can be resumed: prefer that.
        let dest_partial_path = format!("{}.filepilot-partial", dest_path);
        if dest.stat(&dest_partial_path).await.is_ok() {
            info!("Partial transfer file exists. Falling back to sequential resumable engine.");
            return self
                .transfer_file(source, dest, source_path, dest_path, transfer_id, progress_tx, controller)
                .await;
        }

        // One writer at a time (see transfer_file; not held for its fallbacks above).
        let _one_writer = lock_destination(dest, dest_path).await;
        let temp_path = format!("{}.filepilot-parallel", dest_path);
        // A segmented temp file has holes, so it can never be resumed safely.
        let _ = dest.delete_file(&temp_path).await;

        let result = self
            .parallel_inner(
                source,
                dest,
                source_path,
                dest_path,
                &temp_path,
                total_bytes,
                num_chunks,
                transfer_id,
                &progress_tx,
                controller,
            )
            .await;

        if result.is_err() {
            let _ = dest.delete_file(&temp_path).await;
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    async fn parallel_inner(
        &self,
        source: &dyn TransferProvider,
        dest: &dyn TransferProvider,
        source_path: &str,
        dest_path: &str,
        temp_path: &str,
        total_bytes: u64,
        num_chunks: u32,
        transfer_id: &str,
        progress_tx: &mpsc::UnboundedSender<TransferProgress>,
        controller: Option<&TransferController>,
    ) -> Result<(), FilePilotError> {
        use futures::StreamExt;

        let report = Reporter {
            tx: progress_tx,
            id: transfer_id,
            source_path,
            dest_path,
            is_upload: source.protocol() == Protocol::Local,
            total_bytes: Some(total_bytes),
        };

        let num_chunks = u64::from(num_chunks.clamp(1, 16));
        let chunk_size = total_bytes.div_ceil(num_chunks);

        // Open every writer before any data flows: the first one (offset 0)
        // creates/truncates the file, the others then write at their offsets.
        let mut segments = Vec::new();
        let mut seg_start = 0u64;
        while seg_start < total_bytes {
            let seg_end = (seg_start + chunk_size).min(total_bytes);
            let writer = dest
                .write_file(temp_path, seg_start, Some(total_bytes))
                .await
                .map_err(|e| FilePilotError::Transfer(format!("Open segment at {}: {}", seg_start, e)))?;
            segments.push((seg_start, seg_end, writer));
            seg_start = seg_end;
        }


        let shared_transferred = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        let mut futures = futures::stream::FuturesUnordered::new();

        for (i, (start, end, mut writer)) in segments.into_iter().enumerate() {
            let shared_transferred = shared_transferred.clone();
            futures.push(async move {
                let mut reader = source
                    .read_file(source_path, start)
                    .await
                    .map_err(|e| FilePilotError::Transfer(format!("Parallel read failed at chunk {}: {}", i, e)))?;
                let chunk_len = end - start;
                let mut chunk_transferred = 0u64;
                let mut buffer = vec![0u8; 128 * 1024];

                while chunk_transferred < chunk_len {
                    if let Some(ctrl) = controller {
                        if ctrl.is_cancelled.load(Ordering::Relaxed) {
                            return Err(cancelled());
                        }
                        wait_while_paused(ctrl, || {}).await?;
                    }

                    let max_to_read = std::cmp::min(buffer.len() as u64, chunk_len - chunk_transferred) as usize;
                    let bytes_read = reader
                        .read(&mut buffer[..max_to_read])
                        .await
                        .map_err(|e| FilePilotError::Transfer(format!("Parallel read chunk {} error: {}", i, e)))?;
                    if bytes_read == 0 {
                        break;
                    }

                    writer
                        .write_all(&buffer[..bytes_read])
                        .await
                        .map_err(|e| FilePilotError::Transfer(format!("Parallel write chunk {} error: {}", i, e)))?;

                    chunk_transferred += bytes_read as u64;
                    shared_transferred.fetch_add(bytes_read as u64, Ordering::Relaxed);

                    if let Some(ctrl) = controller {
                        // The segments share the transfer's limiter.
                        ctrl.throttle(bytes_read as u64).await;
                    }
                }

                if chunk_transferred < chunk_len {
                    return Err(FilePilotError::Transfer(format!(
                        "Segment {} ended early ({} of {} bytes)",
                        i, chunk_transferred, chunk_len
                    )));
                }

                writer
                    .flush()
                    .await
                    .map_err(|e| FilePilotError::Transfer(format!("Parallel flush chunk {} error: {}", i, e)))?;
                writer
                    .shutdown()
                    .await
                    .map_err(|e| FilePilotError::Transfer(format!("Parallel shutdown chunk {} error: {}", i, e)))?;

                Ok::<(), FilePilotError>(())
            });
        }

        let started = Instant::now();
        let mut ticker = tokio::time::interval(PROGRESS_INTERVAL);
        report.send(TransferStatus::InProgress, 0, 0, None);
        loop {
            tokio::select! {
                next = futures.next() => match next {
                    Some(Ok(())) => {}
                    Some(Err(e)) => {
                        if controller.map(|c| c.is_cancelled.load(Ordering::Relaxed)).unwrap_or(false) {
                            report.send(
                                TransferStatus::Cancelled,
                                shared_transferred.load(Ordering::Relaxed),
                                0,
                                Some(CANCELLED_MESSAGE.to_string()),
                            );
                        }
                        return Err(e);
                    }
                    None => break,
                },
                _ = ticker.tick() => {
                    let done = shared_transferred.load(Ordering::Relaxed);
                    let paused = controller.map(|c| c.is_paused.load(Ordering::Relaxed)).unwrap_or(false);
                    let elapsed = started.elapsed().as_secs_f64();
                    let speed = if elapsed > 0.0 && !paused { (done as f64 / elapsed) as u64 } else { 0 };
                    let status = if paused { TransferStatus::Paused } else { TransferStatus::InProgress };
                    report.send(status, done, speed, None);
                }
            }
        }
        drop(futures);

        verify_size(controller, dest, temp_path, total_bytes).await?;

        // Integrity Checksum Verification
        if let Some(ctrl) = controller {
            if ctrl.integrity_check_active.load(Ordering::Relaxed) {
                report.send(
                    TransferStatus::InProgress,
                    total_bytes,
                    0,
                    Some("Verifying checksum integrity (SHA-256)...".to_string()),
                );
                let read_back = ctrl.integrity_read_back.load(Ordering::Relaxed);
                let src_hash = self.hash_of(source, source_path, read_back).await?;
                let dest_hash = match src_hash {
                    Some(_) => self.hash_of(dest, temp_path, read_back).await?,
                    None => None,
                };
                if let (Some(src_hash), Some(dest_hash)) = (&src_hash, &dest_hash) {
                if src_hash != dest_hash {
                    return Err(FilePilotError::Transfer(format!(
                        "Integrity check failed: checksum mismatch (source: {}, dest: {})",
                        src_hash, dest_hash
                    )));
                }
                info!("Integrity check passed! Hash matches: {}", src_hash);
                } else {
                    info!("Not verified by checksum: the server cannot compute one, and reading the copy back is off");
                }
            }
        }

        // Over the old file, keeping its permissions.
        let old = dest.stat(dest_path).await.ok().filter(|st| st.entry_type != EntryType::Directory);
        crate::provider::replace_with(dest, temp_path, dest_path, old.as_ref()).await.map_err(|e| {
            FilePilotError::Transfer(format!("Rename completed file failed: {}", e))
        })?;
        if old.is_none() {
            crate::provider::apply_new_mode(dest, dest_path, false).await;
        }

        if let Ok(src) = source.stat(source_path).await {
            preserve_mtime(dest, dest_path, src.modified).await;
        }

        report.send(TransferStatus::Completed, total_bytes, 0, None);
        Ok(())
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider::local::LocalProvider;
    use tokio::sync::mpsc;

    fn write_tree(root: &std::path::Path) {
        std::fs::create_dir_all(root.join("a/b")).unwrap();
        std::fs::create_dir_all(root.join("empty")).unwrap();
        std::fs::write(root.join("top.txt"), "top").unwrap();
        std::fs::write(root.join("a/one.txt"), "one-one").unwrap();
        std::fs::write(root.join("a/b/two.bin"), vec![7u8; 300_000]).unwrap();
        for i in 0..20 {
            std::fs::write(root.join(format!("a/many_{i}.txt")), format!("file {i}")).unwrap();
        }
    }

    #[tokio::test]
    async fn folder_copy_is_complete_and_reruns_skip_unchanged() {
        let temp = std::env::temp_dir().join(format!("filepilot_dir_{}", uuid::Uuid::new_v4()));
        let src = temp.join("src");
        let dst = temp.join("dst");
        write_tree(&src);
        let (s, d) = (src.to_string_lossy().to_string(), dst.to_string_lossy().to_string());
        let source = LocalProvider::new();
        let dest = LocalProvider::new();
        let engine = TransferEngine::default();

        // Dry run counts without creating anything.
        let preview = engine.preview_dir(&source, &dest, &s, &d, true, &[]).await.unwrap();
        assert_eq!(preview.files, 23);
        assert_eq!(preview.to_copy, 23);
        assert!(!dst.exists());

        let (tx, _rx) = mpsc::unbounded_channel();
        let options = DirOptions { concurrency: 4, skip_unchanged: true, retries: 0, exclude: Vec::new() };
        let report = engine
            .transfer_dir_with_report(&source, &dest, &s, &d, "t1", tx, None, options.clone())
            .await
            .unwrap();
        assert_eq!(report.copied, 23);
        assert_eq!(report.copied_paths.len(), 23);
        assert!(report.failed.is_empty());
        assert!(dst.join("empty").is_dir());
        assert_eq!(std::fs::read(dst.join("a/b/two.bin")).unwrap().len(), 300_000);
        assert_eq!(std::fs::read_to_string(dst.join("a/many_13.txt")).unwrap(), "file 13");

        // A second run only copies what changed.
        std::fs::write(src.join("a/one.txt"), "one-one-changed").unwrap();
        let (tx, _rx) = mpsc::unbounded_channel();
        let report = engine
            .transfer_dir_with_report(&source, &dest, &s, &d, "t2", tx, None, options)
            .await
            .unwrap();
        assert_eq!(report.copied, 1);
        assert_eq!(report.skipped, 22);
        assert_eq!(std::fs::read_to_string(dst.join("a/one.txt")).unwrap(), "one-one-changed");

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[tokio::test]
    async fn a_folder_copy_says_what_it_left_out_so_a_move_keeps_its_source() {
        let temp = std::env::temp_dir().join(format!("filepilot_dir_{}", uuid::Uuid::new_v4()));
        let src = temp.join("src");
        let dst = temp.join("dst");
        write_tree(&src);
        let (s, d) = (src.to_string_lossy().to_string(), dst.to_string_lossy().to_string());
        let (source, dest, engine) = (LocalProvider::new(), LocalProvider::new(), TransferEngine::default());

        let (tx, _rx) = mpsc::unbounded_channel();
        let all = DirOptions { concurrency: 2, skip_unchanged: false, retries: 0, exclude: Vec::new() };
        let report = engine.transfer_dir_with_report(&source, &dest, &s, &d, "t1", tx, None, all.clone()).await.unwrap();
        assert_eq!(report.not_copied(), None);

        let (tx, _rx) = mpsc::unbounded_channel();
        let some = DirOptions { exclude: vec!["many_1*.txt".into()], ..all };
        let report = engine.transfer_dir_with_report(&source, &dest, &s, &d, "t2", tx, None, some).await.unwrap();
        assert_eq!(report.not_copied().as_deref(), Some("11 excluded items"));

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[tokio::test]
    async fn two_copies_into_one_file_at_once_take_turns() {
        let temp = std::env::temp_dir().join(format!("filepilot_twice_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp).unwrap();
        let src = temp.join("big.bin");
        let data: Vec<u8> = (0..3_000_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&src, &data).unwrap();
        let dst = temp.join("copy.bin");
        let (s, d) = (src.to_string_lossy().to_string(), dst.to_string_lossy().to_string());
        let (a, b) = (LocalProvider::new(), LocalProvider::new());
        let engine = TransferEngine::default();
        let (tx1, _r1) = mpsc::unbounded_channel();
        let (tx2, _r2) = mpsc::unbounded_channel();
        let (one, two) = tokio::join!(
            engine.transfer_file(&a, &a, &s, &d, "t1", tx1, None),
            engine.transfer_file(&b, &b, &s, &d, "t2", tx2, None)
        );
        one.unwrap();
        two.unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), data);
        assert!(!temp.join("copy.bin.filepilot-partial").exists());
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn retry_policy() {
        use crate::provider::ProviderError;
        assert!(!is_retryable(&FilePilotError::Provider(ProviderError::NotFound("x".into()))));
        assert!(!is_retryable(&FilePilotError::Provider(ProviderError::PermissionDenied("x".into()))));
        assert!(!is_retryable(&cancelled()));
        assert!(is_retryable(&FilePilotError::Provider(ProviderError::Timeout)));
        assert!(is_retryable(&FilePilotError::Provider(ProviderError::ConnectionFailed("reset".into()))));
    }

    #[tokio::test]
    async fn test_conflict_safety_and_resume() {
        let temp_dir = std::env::temp_dir().join(format!("filepilot_test_{}", uuid::Uuid::new_v4()));
        let db_path = temp_dir.join("test_sync.db");
        let pool = crate::db::init_db(&db_path).await.unwrap();

        let src_dir = temp_dir.join("src");
        let dst_dir = temp_dir.join("dst");
        std::fs::create_dir_all(&src_dir).unwrap();
        std::fs::create_dir_all(&dst_dir).unwrap();

        let source = LocalProvider::new();
        let dest = LocalProvider::new();
        let engine = TransferEngine::default();

        let src_file = src_dir.join("file.txt");
        let dst_file = dst_dir.join("file.txt");
        let partial_file = dst_dir.join("file.txt.filepilot-partial");

        // 1. Test standard resumable transfer
        std::fs::write(&src_file, "Hello World! Detailed content for resume testing.").unwrap();
        std::fs::create_dir_all(&dst_dir).unwrap();
        std::fs::write(&partial_file, "Hello World!").unwrap();

        let (tx, mut rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Some(_) = rx.recv().await {}
        });

        // Run transfer_file
        engine.transfer_file(
            &source,
            &dest,
            src_file.to_str().unwrap(),
            dst_file.to_str().unwrap(),
            "test_transfer_1",
            tx.clone(),
            None
        ).await.unwrap();

        // Check that final file exists and partial is deleted/renamed
        assert!(dst_file.exists());
        assert!(!partial_file.exists());
        let final_content = std::fs::read_to_string(&dst_file).unwrap();
        assert_eq!(final_content, "Hello World! Detailed content for resume testing.");

        // 2. Test integrity check fail fallback
        std::fs::remove_file(&dst_file).unwrap();
        std::fs::write(&partial_file, "Corrupted content").unwrap();
        engine.transfer_file(
            &source,
            &dest,
            src_file.to_str().unwrap(),
            dst_file.to_str().unwrap(),
            "test_transfer_2",
            tx.clone(),
            None
        ).await.unwrap();
        assert!(dst_file.exists());
        assert_eq!(std::fs::read_to_string(&dst_file).unwrap(), "Hello World! Detailed content for resume testing.");

        // 3. Test Conflict Safety
        let controller = TransferController::default();
        controller.is_sync_operation.store(true, std::sync::atomic::Ordering::Relaxed);
        *controller.job_id.lock().unwrap() = Some("job_123".to_string());
        *controller.sqlite_pool.lock().unwrap() = Some(pool.clone());
        *controller.source_root.lock().unwrap() = Some(src_dir.to_str().unwrap().to_string());
        *controller.dest_root.lock().unwrap() = Some(dst_dir.to_str().unwrap().to_string());

        // First, record successful sync state
        let last_time = chrono::Utc::now().to_rfc3339();
        sqlx::query(
            "INSERT INTO sync_file_states (job_id, file_path, last_sync_size, last_sync_mtime) VALUES ('job_123', 'file.txt', ?, ?)"
        )
        .bind(dst_file.metadata().unwrap().len() as i64)
        .bind(&last_time)
        .execute(&pool)
        .await
        .unwrap();

        // Modify both files so mtimes and sizes change, simulating a conflict
        std::fs::write(&src_file, "Conflict Source Content").unwrap();
        std::fs::write(&dst_file, "Conflict Destination Content").unwrap();

        // Run transfer_file
        engine.transfer_file(
            &source,
            &dest,
            src_file.to_str().unwrap(),
            dst_file.to_str().unwrap(),
            "test_transfer_3",
            tx.clone(),
            Some(&controller)
        ).await.unwrap();

        // Verify that the destination file was NOT overwritten (remains destination content)
        let content = std::fs::read_to_string(&dst_file).unwrap();
        assert_eq!(content, "Conflict Destination Content");

        // Verify that the conflict is recorded in the sync_conflicts database table
        let conflict_recorded: (String,) = sqlx::query_as("SELECT file_path FROM sync_conflicts WHERE job_id = 'job_123'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(conflict_recorded.0, "file.txt");

        // Cleanup
        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
