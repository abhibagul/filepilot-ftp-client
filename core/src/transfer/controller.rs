use super::limiter::RateLimiter;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

pub struct TransferController {
    pub is_cancelled: AtomicBool,
    pub is_paused: AtomicBool,
    /// This transfer's own limit, shared by all of its files and segments.
    pub limiter: RateLimiter,
    /// The app-wide limit (global cap and time-of-day window), shared by
    /// every transfer that runs.
    pub global_limiter: std::sync::Mutex<Option<Arc<RateLimiter>>>,
    pub integrity_check_active: AtomicBool,
    /// With integrity checks on: also read a copy back to hash it where the
    /// server cannot compute the checksum itself (FTP, cloud storage).
    pub integrity_read_back: AtomicBool,
    /// Compare the uploaded file's size on the server with what was sent.
    pub verify_size_active: AtomicBool,
    pub sqlite_pool: std::sync::Mutex<Option<sqlx::SqlitePool>>,
    pub job_id: std::sync::Mutex<Option<String>>,
    pub is_sync_operation: AtomicBool,
    pub source_root: std::sync::Mutex<Option<String>>,
    pub dest_root: std::sync::Mutex<Option<String>>,
}

impl Default for TransferController {
    fn default() -> Self {
        Self {
            is_cancelled: AtomicBool::new(false),
            is_paused: AtomicBool::new(false),
            limiter: RateLimiter::new(0),
            global_limiter: std::sync::Mutex::new(None),
            integrity_check_active: AtomicBool::new(false),
            integrity_read_back: AtomicBool::new(false),
            verify_size_active: AtomicBool::new(true),
            sqlite_pool: std::sync::Mutex::new(None),
            job_id: std::sync::Mutex::new(None),
            is_sync_operation: AtomicBool::new(false),
            source_root: std::sync::Mutex::new(None),
            dest_root: std::sync::Mutex::new(None),
        }
    }
}

impl TransferController {
    pub fn new() -> Self {
        Self::default()
    }

    /// A controller drawing from the app-wide limiter as well as its own.
    pub fn with_global_limiter(global: Arc<RateLimiter>) -> Self {
        let c = Self::default();
        *c.global_limiter.lock().unwrap_or_else(|e| e.into_inner()) = Some(global);
        c
    }

    /// Account for `bytes` just sent: wait as long as the stricter of this
    /// transfer's limit and the app-wide limit requires.
    pub async fn throttle(&self, bytes: u64) {
        let own = self.limiter.reserve(bytes);
        let global = self
            .global_limiter
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .map(|g| g.reserve(bytes))
            .unwrap_or_default();
        let wait = own.max(global);
        if wait >= std::time::Duration::from_millis(20) {
            tokio::time::sleep(wait).await;
        }
    }
}
