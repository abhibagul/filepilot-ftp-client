pub mod local;
pub mod registry;
pub mod sftp;
pub mod ftp;
pub mod proxy;
pub mod cloud;
pub mod completion;
pub mod drive_upload;
pub mod oauth;
pub mod plugin;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::pin::Pin;
use tokio::io::{AsyncRead, AsyncWrite};

// ── Stream types ────────────────────────────────────────────────────────

/// A boxed async byte stream for reading file content.
pub type ReadStream = Pin<Box<dyn AsyncRead + Send + Unpin>>;

/// A boxed async byte stream for writing file content.
pub type WriteStream = Pin<Box<dyn AsyncWrite + Send + Unpin>>;

/// What a command run on the server said.
#[derive(Debug, Clone, Default)]
pub struct ExecOutput {
    pub exit_status: i32,
    pub stdout: String,
    pub stderr: String,
}

/// The hash in `sha256sum` / `shasum -a 256` output ("<hex>  <file>").
pub fn parse_sha256(stdout: &str) -> Option<String> {
    stdout
        .split_whitespace()
        .next()
        .filter(|h| h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit()))
        .map(|h| h.to_ascii_lowercase())
}

#[cfg(test)]
mod exec_tests {
    use super::*;

    #[test]
    fn reads_a_hash_and_quotes_paths() {
        let h = "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855";
        assert_eq!(parse_sha256(&format!("{h}  /var/www/a b.txt\n")), Some(h.to_ascii_lowercase()));
        assert_eq!(parse_sha256("sha256sum: x: No such file or directory"), None);
        assert_eq!(parse_sha256(""), None);
        assert_eq!(shell_quote("/var/www/it's here"), "'/var/www/it'\\''s here'");
    }

    #[test]
    fn reads_user_and_group_names() {
        let out = "root:x:0:0:root:/root:/bin/bash\nwww-data:x:33:33::/var/www:/usr/sbin/nologin\nbad line\n@@@\nroot:x:0:\nwww-data:x:33:\n";
        let (users, groups) = parse_id_names(out);
        assert_eq!(users.get("33").map(String::as_str), Some("www-data"));
        assert_eq!(users.get("0").map(String::as_str), Some("root"));
        assert_eq!(users.len(), 2);
        assert_eq!(groups.get("33").map(String::as_str), Some("www-data"));
        assert!(parse_id_names("").0.is_empty());
    }
}

/// Quote `s` as one POSIX shell word: inside single quotes nothing is
/// interpreted, so only the single quote itself needs care.
pub fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// The command that prints the server's users, a `@@@` line, then its groups.
pub const ID_NAMES_COMMAND: &str =
    "getent passwd 2>/dev/null || cat /etc/passwd; echo @@@; getent group 2>/dev/null || cat /etc/group";

/// Users and groups by id, from what [`ID_NAMES_COMMAND`] printed
/// (`name:x:id:...` lines).
pub fn parse_id_names(out: &str) -> (std::collections::HashMap<String, String>, std::collections::HashMap<String, String>) {
    let (users, groups) = out.split_once("@@@").unwrap_or((out, ""));
    let read = |text: &str| {
        let mut map = std::collections::HashMap::new();
        for line in text.lines() {
            let mut f = line.trim().split(':');
            if let (Some(name), Some(_), Some(id)) = (f.next(), f.next(), f.next()) {
                if !name.is_empty() && id.parse::<u32>().is_ok() {
                    map.entry(id.to_string()).or_insert_with(|| name.to_string());
                }
            }
        }
        map
    };
    (read(users), read(groups))
}

// ── Data types ──────────────────────────────────────────────────────────

/// Metadata for a remote file or directory entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteEntry {
    pub name: String,
    pub path: String,
    pub entry_type: EntryType,
    /// File size in bytes. `None` for directories or when unknown.
    pub size: Option<u64>,
    /// Last modification time.
    pub modified: Option<chrono::DateTime<chrono::Utc>>,
    /// Human-readable permissions string (e.g., "rwxr-xr-x").
    pub permissions: Option<String>,
    /// Owner user name (or the numeric id when the name is unknown).
    pub owner: Option<String>,
    /// Group name (or the numeric id when the name is unknown).
    #[serde(default)]
    pub group: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryType {
    File,
    Directory,
    Symlink,
    Other,
}

/// Capabilities a provider supports. The UI and transfer engine use this
/// to decide which operations and UI elements to show.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ProviderCapabilities {
    /// Supports ranged reads (`read_file` with a non-zero offset).
    pub can_resume: bool,
    /// `write_file` honours a non-zero offset, so an interrupted upload can be
    /// continued by appending to a partial file.
    pub can_append: bool,
    /// Several writers may write disjoint ranges of the same file concurrently
    /// (needed for multi-connection segmented transfers).
    pub can_random_write: bool,
    /// Uploads become visible atomically when the writer is closed (object
    /// stores). The engine then writes straight to the final path instead of
    /// using a `.filepilot-partial` file plus a rename, which on object stores
    /// would cost a full server-side copy.
    pub atomic_upload: bool,
    /// Can generate pre-signed (shareable, expiring) download URLs.
    pub can_presign: bool,
    /// Supports atomic rename.
    pub can_rename: bool,
    /// Supports permission changes (chmod).
    pub can_chmod: bool,
    /// Supports symbolic links.
    pub can_symlink: bool,
    /// Supports setting modification time.
    pub can_set_modified: bool,
    /// Supports server-side copy (no local roundtrip).
    pub can_server_side_copy: bool,
    /// Maximum concurrent connections. `None` means unlimited.
    pub max_parallel: Option<u32>,
}

impl Default for ProviderCapabilities {
    fn default() -> Self {
        Self {
            can_resume: false,
            can_append: false,
            can_random_write: false,
            atomic_upload: false,
            can_presign: false,
            can_rename: true,
            can_chmod: false,
            can_symlink: false,
            can_set_modified: false,
            can_server_side_copy: false,
            max_parallel: None,
        }
    }
}

/// Supported transfer protocols.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    Sftp,
    Ftp,
    Ftps,
    WebDav,
    /// Amazon S3 and every S3-compatible service (R2, B2, Wasabi, MinIO, …).
    S3,
    /// Alibaba Cloud (Aliyun) Object Storage Service, native API.
    Oss,
    /// Tencent Cloud Object Storage, native API.
    Cos,
    /// Huawei Cloud Object Storage Service, native API.
    Obs,
    /// Google Cloud Storage, native JSON API.
    Gcs,
    GoogleDrive,
    Dropbox,
    AzureBlob,
    OneDrive,
    Local,
    Custom,
}

impl std::fmt::Display for Protocol {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Protocol::Sftp => write!(f, "SFTP"),
            Protocol::Ftp => write!(f, "FTP"),
            Protocol::Ftps => write!(f, "FTPS"),
            Protocol::WebDav => write!(f, "WebDAV"),
            Protocol::S3 => write!(f, "S3"),
            Protocol::Oss => write!(f, "Alibaba Cloud OSS"),
            Protocol::Cos => write!(f, "Tencent COS"),
            Protocol::Obs => write!(f, "Huawei OBS"),
            Protocol::Gcs => write!(f, "Google Cloud Storage"),
            Protocol::GoogleDrive => write!(f, "Google Drive"),
            Protocol::Dropbox => write!(f, "Dropbox"),
            Protocol::AzureBlob => write!(f, "Azure Blob"),
            Protocol::OneDrive => write!(f, "OneDrive"),
            Protocol::Local => write!(f, "Local"),
            Protocol::Custom => write!(f, "Custom"),
        }
    }
}

/// Configuration needed to establish a connection.
/// Passwords are NEVER stored here — only a credential_id that
/// references the OS keychain.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionConfig {
    pub protocol: Protocol,
    pub host: String,
    pub port: Option<u16>,
    pub username: Option<String>,
    /// Credential reference resolved via the OS keychain.
    pub credential_id: Option<String>,
    /// Protocol-specific options (e.g., S3 region/bucket, FTP passive mode).
    #[serde(default)]
    pub options: HashMap<String, String>,
}

impl ConnectionConfig {
    /// Returns the effective port for this protocol.
    pub fn effective_port(&self) -> u16 {
        self.port.unwrap_or(match self.protocol {
            Protocol::Sftp => 22,
            Protocol::Ftp => 21,
            // Explicit FTPS (AUTH TLS) runs on the normal FTP port. Implicit
            // FTPS (port 990) is selected with `ftps_mode=implicit` or by
            // setting the port to 990 explicitly.
            Protocol::Ftps => {
                if self.options.get("ftps_mode").map(|m| m == "implicit").unwrap_or(false) {
                    990
                } else {
                    21
                }
            }
            Protocol::WebDav => 443,
            Protocol::S3
            | Protocol::Oss
            | Protocol::Cos
            | Protocol::Obs
            | Protocol::Gcs
            | Protocol::AzureBlob => 443,
            _ => 0,
        })
    }
}

// ── Error type ──────────────────────────────────────────────────────────

/// Errors returned by any TransferProvider implementation.
#[derive(Debug, thiserror::Error)]
pub enum ProviderError {
    #[error("Connection failed: {0}")]
    ConnectionFailed(String),

    #[error("Authentication failed: {0}")]
    AuthenticationFailed(String),

    #[error("Not connected")]
    NotConnected,

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Permission denied: {0}")]
    PermissionDenied(String),

    #[error("Already exists: {0}")]
    AlreadyExists(String),

    #[error("Operation not supported: {0}")]
    Unsupported(String),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("Protocol error: {0}")]
    Protocol(String),

    #[error("Timeout")]
    Timeout,

    #[error("{0}")]
    Other(String),
}

impl serde::Serialize for ProviderError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

// ── The core trait ──────────────────────────────────────────────────────

/// The central abstraction for all file transfer backends.
///
/// Every protocol (SFTP, FTP, S3, etc.) implements this trait. The design
/// prioritizes async streaming I/O and composability.
#[async_trait]
pub trait TransferProvider: Send + Sync {
    /// Human-readable name (e.g., "SFTP", "Amazon S3").
    fn name(&self) -> &str;

    /// Which protocol this provider handles.
    fn protocol(&self) -> Protocol;

    /// Declare what this provider can do.
    fn capabilities(&self) -> ProviderCapabilities;

    /// Permissions for files and folders made through this connection (its
    /// settings, e.g. 644 and 755); none by default.
    fn new_item_modes(&self) -> NewItemModes {
        NewItemModes::default()
    }

    // ── Connection lifecycle ────────────────────────────────────

    /// Establish a connection.
    async fn connect(&mut self, config: &ConnectionConfig) -> Result<(), ProviderError>;

    /// Gracefully disconnect.
    async fn disconnect(&mut self) -> Result<(), ProviderError>;

    /// Check if the connection is still alive.
    async fn is_connected(&self) -> bool;

    // ── Directory operations ────────────────────────────────────

    /// List entries in the given remote directory.
    async fn list_dir(&self, path: &str) -> Result<Vec<RemoteEntry>, ProviderError>;

    /// Absolute form of `path` ("." is the login folder). Used when a
    /// listing is empty and so cannot reveal where it is. Providers without a
    /// working directory treat relative paths as the root.
    async fn resolve_path(&self, path: &str) -> Result<String, ProviderError> {
        Ok(if path.starts_with('/') { path.to_string() } else { "/".to_string() })
    }

    /// Create a directory (and parents if `recursive` is true).
    async fn mkdir(&self, path: &str, recursive: bool) -> Result<(), ProviderError>;

    /// Remove a directory. If `recursive`, delete contents first.
    async fn rmdir(&self, path: &str, recursive: bool) -> Result<(), ProviderError>;

    // ── File operations ─────────────────────────────────────────

    /// Get metadata for a single file or directory.
    async fn stat(&self, path: &str) -> Result<RemoteEntry, ProviderError>;

    /// Open a readable stream for downloading.
    /// `offset` enables resumable downloads (start at byte N).
    async fn read_file(&self, path: &str, offset: u64)
        -> Result<ReadStream, ProviderError>;

    /// Open a writable stream for uploading.
    ///
    /// * `offset == 0` creates the file or truncates an existing one.
    /// * `offset > 0` keeps the existing content and writes from byte N
    ///   (only meaningful when `capabilities().can_append` is true).
    ///
    /// `total_size` lets backends pre-allocate or set Content-Length.
    /// The upload is only guaranteed to be complete once `shutdown()` on the
    /// returned stream has succeeded.
    async fn write_file(
        &self,
        path: &str,
        offset: u64,
        total_size: Option<u64>,
    ) -> Result<WriteStream, ProviderError>;

    /// Delete a single file.
    async fn delete_file(&self, path: &str) -> Result<(), ProviderError>;

    /// Rename / move a file or directory within the same remote.
    async fn rename(&self, from: &str, to: &str) -> Result<(), ProviderError>;

    /// Run a shell command on the server (SSH only; others return None),
    /// giving it `input` on its standard input. Used to hash files where they
    /// are, and for sudo (the password goes on the input, never in the command).
    async fn exec(&self, _command: &str, _input: Option<&[u8]>) -> Result<Option<ExecOutput>, ProviderError> {
        Ok(None)
    }

    /// The SHA-256 of a file, computed by the server itself (no download):
    /// with `sha256sum` (or `shasum -a 256`) where commands can run. None:
    /// not possible here, read the file instead.
    async fn sha256(&self, path: &str) -> Result<Option<String>, ProviderError> {
        let q = shell_quote(path);
        let cmd = format!("sha256sum -- {q} 2>/dev/null || shasum -a 256 -- {q} 2>/dev/null");
        Ok(match self.exec(&cmd, None).await? {
            Some(out) if out.exit_status == 0 => parse_sha256(&out.stdout),
            _ => None,
        })
    }

    /// Server-side copy (if supported). Default returns Unsupported.
    async fn copy(&self, _from: &str, _to: &str) -> Result<(), ProviderError> {
        Err(ProviderError::Unsupported("server-side copy".into()))
    }

    /// Generate a time-limited public download URL for a file
    /// (object stores only). Default returns Unsupported.
    async fn presign_url(&self, _path: &str, _expires_secs: u64) -> Result<String, ProviderError> {
        Err(ProviderError::Unsupported("pre-signed URLs".into()))
    }

    /// Set a file's modification time (used to preserve timestamps after a
    /// transfer, which sync relies on). Only called when
    /// `capabilities().can_set_modified` is true. Default returns Unsupported.
    async fn set_modified(
        &self,
        _path: &str,
        _modified: chrono::DateTime<chrono::Utc>,
    ) -> Result<(), ProviderError> {
        Err(ProviderError::Unsupported("set_modified".into()))
    }

    // ── Permissions (optional) ──────────────────────────────────

    /// Change file permissions (e.g., chmod). Default returns Unsupported.
    async fn set_permissions(
        &self,
        _path: &str,
        _permissions: &str,
    ) -> Result<(), ProviderError> {
        Err(ProviderError::Unsupported("set_permissions".into()))
    }
}

/// The octal mode ("644", "4755") of a permissions string such as
/// `-rw-r--r--` or `rwsr-xr-x`; None when it is not one.
pub fn octal_from_permissions(perms: &str) -> Option<String> {
    let p = perms.trim();
    let p = if p.len() == 10 { &p[1..] } else { p };
    let b = p.as_bytes();
    if b.len() != 9 {
        return None;
    }
    let mut special = 0u32;
    let mut digits = [0u32; 3];
    for (i, d) in digits.iter_mut().enumerate() {
        let (r, w, x) = (b[i * 3], b[i * 3 + 1], b[i * 3 + 2]);
        if !matches!(r, b'r' | b'-') || !matches!(w, b'w' | b'-') {
            return None;
        }
        *d = if r == b'r' { 4 } else { 0 } + if w == b'w' { 2 } else { 0 };
        match x {
            b'x' => *d += 1,
            b'-' => {}
            b's' | b't' => {
                *d += 1;
                special |= [4, 2, 1][i];
            }
            b'S' | b'T' => special |= [4, 2, 1][i],
            _ => return None,
        }
    }
    let base = format!("{}{}{}", digits[0], digits[1], digits[2]);
    Some(if special > 0 { format!("{}{}", special, base) } else { base })
}


/// Permissions a connection gives the files and folders it makes (uploads,
/// new files, new folders), from its settings `upload_file_mode` and
/// `upload_dir_mode`. Replaced files keep their own (see [`replace_with`]).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NewItemModes {
    pub file: Option<String>,
    pub dir: Option<String>,
}

impl NewItemModes {
    pub fn from_options(options: &HashMap<String, String>) -> Self {
        let mode = |k: &str| {
            options
                .get(k)
                .map(|v| v.trim().to_string())
                .filter(|v| (3..=4).contains(&v.len()) && v.chars().all(|c| ('0'..='7').contains(&c)))
        };
        Self { file: mode("upload_file_mode"), dir: mode("upload_dir_mode") }
    }
}

/// Give a newly made item its connection's permissions (nothing when none
/// are set, or when the server refuses: the item is there all the same).
pub async fn apply_new_mode(provider: &dyn TransferProvider, path: &str, is_dir: bool) {
    let modes = provider.new_item_modes();
    let mode = if is_dir { modes.dir } else { modes.file };
    if let Some(mode) = mode {
        let _ = provider.set_permissions(path, &mode).await;
    }
}

/// Put `partial` in the place of `target`, which may exist: renamed over it
/// where the server allows, else after deleting it. The old file's
/// permissions are kept (a private config stays private, a script runnable).
pub async fn replace_with(provider: &dyn TransferProvider, partial: &str, target: &str, old: Option<&RemoteEntry>) -> Result<(), ProviderError> {
    if provider.rename(partial, target).await.is_err() {
        if old.is_some() {
            // Some servers refuse to rename over an existing file.
            let _ = provider.delete_file(target).await;
        }
        provider.rename(partial, target).await?;
    }
    if provider.capabilities().can_chmod {
        if let Some(mode) = old.and_then(|o| o.permissions.as_deref()).and_then(octal_from_permissions) {
            let _ = provider.set_permissions(target, &mode).await;
        }
    }
    Ok(())
}

#[cfg(test)]
mod permission_tests {
    use super::octal_from_permissions as o;

    #[test]
    fn permission_strings_to_octal() {
        assert_eq!(o("-rw-r--r--").as_deref(), Some("644"));
        assert_eq!(o("rw-------").as_deref(), Some("600"));
        assert_eq!(o("-rwxr-xr-x").as_deref(), Some("755"));
        assert_eq!(o("-rwsr-xr-x").as_deref(), Some("4755"));
        assert_eq!(o("drwxrwxrwt").as_deref(), Some("1777"));
        assert_eq!(o("-rwSr--r--").as_deref(), Some("4644"));
        assert_eq!(o("0644"), None);
        assert_eq!(o(""), None);
    }

    #[test]
    fn new_item_modes_come_from_the_connection_settings() {
        use super::NewItemModes;
        let opts = |f: &str, d: &str| [("upload_file_mode".to_string(), f.to_string()), ("upload_dir_mode".to_string(), d.to_string())].into_iter().collect();
        assert_eq!(NewItemModes::from_options(&opts("644", "755")), NewItemModes { file: Some("644".into()), dir: Some("755".into()) });
        assert_eq!(NewItemModes::from_options(&opts(" 0640 ", "")), NewItemModes { file: Some("0640".into()), dir: None });
        assert_eq!(NewItemModes::from_options(&opts("rw-", "999")), NewItemModes::default());
    }

    #[tokio::test]
    async fn a_finished_file_replaces_the_old_one_keeping_its_permissions() {
        use super::{replace_with, TransferProvider};
        let dir = std::env::temp_dir().join(format!("fp-replace-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let (target, partial) = (dir.join("wp-config.php"), dir.join("wp-config.php.filepilot-partial"));
        std::fs::write(&target, "old").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        std::fs::write(&partial, "new").unwrap();
        let local = crate::provider::local::LocalProvider::new();
        let (t, p) = (target.to_string_lossy().to_string(), partial.to_string_lossy().to_string());
        let old = local.stat(&t).await.ok();
        replace_with(&local, &p, &t, old.as_ref()).await.unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "new");
        assert!(!partial.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&target).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
