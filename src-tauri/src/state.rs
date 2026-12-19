use filepilot_core::provider::TransferProvider;
use filepilot_core::transfer::{RateLimiter, TransferController};
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::RwLock;

/// Details of an active remote connection.
#[derive(Clone)]
pub struct ActiveConnection {
    /// Thread-safe reference to the transfer provider.
    pub provider: Arc<RwLock<Box<dyn TransferProvider>>>,
    /// Protocol used for the connection (e.g. sftp).
    pub protocol: String,
    /// Destination host / server address.
    pub host: String,
    /// Scoped Connection Profile ID if it originated from a profile.
    pub profile_id: Option<String>,
}

pub struct SshSessionState {
    /// An SSH-only connection (the file browser's SSH library).
    pub provider: filepilot_core::provider::sftp::SftpProvider,
    pub history: Vec<String>,
}

pub struct SshPtySession {
    /// Typing, to the shell.
    pub input_tx: tokio::sync::mpsc::Sender<Vec<u8>>,
    /// New terminal sizes (columns, rows).
    pub resize_tx: tokio::sync::mpsc::Sender<(u32, u32)>,
    pub cancel_tx: Option<tokio::sync::mpsc::Sender<()>>,
}

/// Application state shared across all Tauri commands.
#[derive(Clone)]
pub struct AppState {
    /// Active remote connections, keyed by connection ID.
    pub connections: Arc<RwLock<HashMap<String, ActiveConnection>>>,
    /// SQLite connection pool (initialized asynchronously on startup).
    pub db: Arc<RwLock<Option<SqlitePool>>>,
    /// Active transfer controllers, keyed by transfer ID. Shared Arc.
    pub transfer_controllers: Arc<RwLock<HashMap<String, Arc<TransferController>>>>,
    /// App-wide bandwidth limit (global cap and time-of-day window),
    /// shared by every running transfer.
    pub global_limiter: Arc<RateLimiter>,
    /// In-memory master password for encrypting/decrypting profile credentials.
    pub master_password: Arc<RwLock<Option<String>>>,
    /// Active SSH sessions, keyed by "username@host:port".
    pub ssh_sessions: Arc<RwLock<HashMap<String, Arc<tokio::sync::Mutex<SshSessionState>>>>>,
    /// Active SSH PTY terminal sessions, keyed by tab ID (UUID).
    pub ssh_pty_sessions: Arc<RwLock<HashMap<String, Arc<tokio::sync::Mutex<SshPtySession>>>>>,
    /// Pending requests sent to frontend plugins, mapped by request UUID.
    pub plugin_requests: Arc<tokio::sync::Mutex<HashMap<String, tokio::sync::oneshot::Sender<Result<serde_json::Value, String>>>>>,
    /// Limit concurrent file transfers to avoid connection and resource exhaustion.
    pub transfer_semaphore: Arc<tokio::sync::Semaphore>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            connections: Arc::new(RwLock::new(HashMap::new())),
            db: Arc::new(RwLock::new(None)),
            transfer_controllers: Arc::new(RwLock::new(HashMap::new())),
            global_limiter: Arc::new(RateLimiter::new(0)),
            master_password: Arc::new(RwLock::new(None)),
            ssh_sessions: Arc::new(RwLock::new(HashMap::new())),
            ssh_pty_sessions: Arc::new(RwLock::new(HashMap::new())),
            plugin_requests: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
            transfer_semaphore: Arc::new(tokio::sync::Semaphore::new(10)),
        }
    }

    /// Set the database pool after async initialization.
    pub async fn set_db(&self, pool: SqlitePool) {
        let mut db = self.db.write().await;
        *db = Some(pool);
    }

    /// Get a reference to the database pool.
    pub async fn get_db(&self) -> Result<SqlitePool, String> {
        let db = self.db.read().await;
        db.clone()
            .ok_or_else(|| "Database not yet initialized".to_string())
    }
}
