use async_trait::async_trait;
use std::path::Path;
use tokio::fs;
use tracing::instrument;

use super::{
    ConnectionConfig, EntryType, Protocol, ProviderCapabilities, ProviderError, ReadStream,
    RemoteEntry, TransferProvider, WriteStream,
};

/// Local filesystem provider — always available, no connection needed.
pub struct LocalProvider {
    connected: bool,
}

impl LocalProvider {
    pub fn new() -> Self {
        Self { connected: true }
    }
}

impl Default for LocalProvider {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl TransferProvider for LocalProvider {
    fn name(&self) -> &str {
        "Local Filesystem"
    }

    fn protocol(&self) -> Protocol {
        Protocol::Local
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            can_resume: true,
            can_append: true,
            can_random_write: true,
            atomic_upload: false,
            can_presign: false,
            can_rename: true,
            can_chmod: cfg!(unix),
            can_symlink: true,
            can_set_modified: true,
            can_server_side_copy: true,
            max_parallel: None,
        }
    }

    async fn connect(&mut self, _config: &ConnectionConfig) -> Result<(), ProviderError> {
        self.connected = true;
        Ok(())
    }

    async fn disconnect(&mut self) -> Result<(), ProviderError> {
        self.connected = false;
        Ok(())
    }

    async fn is_connected(&self) -> bool {
        self.connected
    }

    #[instrument(skip(self), level = "debug")]
    async fn list_dir(&self, path: &str) -> Result<Vec<RemoteEntry>, ProviderError> {
        let mut entries = Vec::new();
        let mut read_dir = fs::read_dir(path).await.map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                ProviderError::NotFound(path.to_string())
            } else if e.kind() == std::io::ErrorKind::PermissionDenied {
                ProviderError::PermissionDenied(path.to_string())
            } else {
                ProviderError::Io(e)
            }
        })?;

        while let Some(dir_entry) = read_dir.next_entry().await? {
            // One unreadable entry (deleted meanwhile, locked system file)
            // must not hide the whole folder.
            let metadata = match dir_entry.metadata().await {
                Ok(m) => m,
                Err(e) => {
                    tracing::debug!("Skipping {:?}: {}", dir_entry.path(), e);
                    continue;
                }
            };
            let name = dir_entry.file_name().to_string_lossy().to_string();
            let full_path = dir_entry.path().to_string_lossy().to_string();

            let entry_type = if metadata.is_dir() {
                EntryType::Directory
            } else if metadata.is_symlink() {
                EntryType::Symlink
            } else {
                EntryType::File
            };

            let modified = metadata
                .modified()
                .ok()
                .map(|t| chrono::DateTime::<chrono::Utc>::from(t));

            entries.push(RemoteEntry {
                name,
                path: full_path,
                entry_type,
                size: if metadata.is_file() {
                    Some(metadata.len())
                } else {
                    None
                },
                modified,
                permissions: get_permissions_string(&metadata),
                owner: None,
                group: None,
            });
        }

        // Sort: directories first, then alphabetically
        entries.sort_by(|a, b| {
            let type_order = |e: &RemoteEntry| match e.entry_type {
                EntryType::Directory => 0,
                _ => 1,
            };
            type_order(a)
                .cmp(&type_order(b))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        Ok(entries)
    }

    async fn mkdir(&self, path: &str, recursive: bool) -> Result<(), ProviderError> {
        if recursive {
            fs::create_dir_all(path).await?;
        } else {
            fs::create_dir(path).await?;
        }
        Ok(())
    }

    async fn rmdir(&self, path: &str, recursive: bool) -> Result<(), ProviderError> {
        if recursive {
            fs::remove_dir_all(path).await?;
        } else {
            fs::remove_dir(path).await?;
        }
        Ok(())
    }

    #[instrument(skip(self), level = "debug")]
    async fn stat(&self, path: &str) -> Result<RemoteEntry, ProviderError> {
        let p = Path::new(path);
        let metadata = fs::metadata(p).await.map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                ProviderError::NotFound(path.to_string())
            } else {
                ProviderError::Io(e)
            }
        })?;

        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string());

        let entry_type = if metadata.is_dir() {
            EntryType::Directory
        } else if metadata.is_symlink() {
            EntryType::Symlink
        } else {
            EntryType::File
        };

        let modified = metadata
            .modified()
            .ok()
            .map(|t| chrono::DateTime::<chrono::Utc>::from(t));

        Ok(RemoteEntry {
            name,
            path: path.to_string(),
            entry_type,
            size: if metadata.is_file() {
                Some(metadata.len())
            } else {
                None
            },
            modified,
            permissions: get_permissions_string(&metadata),
            owner: None,
            group: None,
        })
    }

    async fn read_file(
        &self,
        path: &str,
        offset: u64,
    ) -> Result<ReadStream, ProviderError> {
        let mut file = fs::File::open(path).await.map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                ProviderError::NotFound(path.to_string())
            } else {
                ProviderError::Io(e)
            }
        })?;

        if offset > 0 {
            use tokio::io::AsyncSeekExt;
            file.seek(std::io::SeekFrom::Start(offset)).await?;
        }

        Ok(Box::pin(file))
    }

    async fn write_file(
        &self,
        path: &str,
        offset: u64,
        total_size: Option<u64>,
    ) -> Result<WriteStream, ProviderError> {
        use tokio::io::AsyncSeekExt;

        let mut file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .open(path)
            .await?;

        if offset > 0 {
            file.seek(std::io::SeekFrom::Start(offset)).await?;
        } else {
            // Replace semantics: never leave stale bytes from a longer file.
            file.set_len(0).await?;
            if let Some(size) = total_size {
                // Best-effort pre-allocation to reduce fragmentation.
                let _ = file.set_len(size).await;
            }
        }

        Ok(Box::pin(file))
    }

    async fn delete_file(&self, path: &str) -> Result<(), ProviderError> {
        fs::remove_file(path).await.map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                ProviderError::NotFound(path.to_string())
            } else {
                ProviderError::Io(e)
            }
        })
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), ProviderError> {
        fs::rename(from, to).await?;
        Ok(())
    }

    async fn copy(&self, from: &str, to: &str) -> Result<(), ProviderError> {
        fs::copy(from, to).await?;
        Ok(())
    }

    async fn set_modified(
        &self,
        path: &str,
        modified: chrono::DateTime<chrono::Utc>,
    ) -> Result<(), ProviderError> {
        let path = path.to_string();
        let time: std::time::SystemTime = modified.into();
        tokio::task::spawn_blocking(move || {
            let file = std::fs::OpenOptions::new().write(true).open(&path)?;
            file.set_times(std::fs::FileTimes::new().set_modified(time).set_accessed(time))
        })
        .await
        .map_err(|e| ProviderError::Protocol(format!("set mtime task: {}", e)))??;
        Ok(())
    }

    /// An octal mode ("644", "2775"), as `capabilities().can_chmod` promises on Unix.
    #[cfg(unix)]
    async fn set_permissions(&self, path: &str, permissions: &str) -> Result<(), ProviderError> {
        use std::os::unix::fs::PermissionsExt;
        let mode = u32::from_str_radix(permissions.trim(), 8)
            .ok()
            .filter(|m| *m <= 0o7777)
            .ok_or_else(|| ProviderError::Protocol(format!("Not a permission mode: {}", permissions)))?;
        fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).await.map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => ProviderError::NotFound(path.to_string()),
            std::io::ErrorKind::PermissionDenied => ProviderError::PermissionDenied(path.to_string()),
            _ => ProviderError::Io(e),
        })
    }
}

fn get_permissions_string(metadata: &std::fs::Metadata) -> Option<String> {
    let p = metadata.permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = p.mode();
        let mut s = String::with_capacity(10);
        
        if metadata.is_dir() {
            s.push('d');
        } else if metadata.file_type().is_symlink() {
            s.push('l');
        } else {
            s.push('-');
        }
        
        s.push(if mode & 0o400 != 0 { 'r' } else { '-' });
        s.push(if mode & 0o200 != 0 { 'w' } else { '-' });
        s.push(if mode & 0o100 != 0 { 'x' } else { '-' });
        
        s.push(if mode & 0o040 != 0 { 'r' } else { '-' });
        s.push(if mode & 0o020 != 0 { 'w' } else { '-' });
        s.push(if mode & 0o010 != 0 { 'x' } else { '-' });
        
        s.push(if mode & 0o004 != 0 { 'r' } else { '-' });
        s.push(if mode & 0o002 != 0 { 'w' } else { '-' });
        s.push(if mode & 0o001 != 0 { 'x' } else { '-' });
        
        Some(s)
    }
    #[cfg(not(unix))]
    {
        let mut s = String::new();
        if metadata.is_dir() {
            s.push('d');
        } else {
            s.push('-');
        }
        s.push('r');
        if p.readonly() {
            s.push('-');
        } else {
            s.push('w');
        }
        s.push('-');
        Some(s)
    }
}
