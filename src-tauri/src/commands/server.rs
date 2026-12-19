//! Small helpers that ask the server itself: user and group names, links,
//! recently changed files and packed folder downloads.

use crate::commands::sudo::{valid_link_target, SYMLINK};
use crate::state::{ActiveConnection, AppState};
use filepilot_core::provider::{parse_id_names, shell_quote, ID_NAMES_COMMAND};
use serde::Serialize;
use std::collections::HashMap;
use std::time::Duration;
use tauri::State;

async fn connection(state: &AppState, connection_id: &str) -> Result<ActiveConnection, String> {
    state
        .connections
        .read()
        .await
        .get(connection_id)
        .cloned()
        .ok_or_else(|| format!("Connection {} not found", connection_id))
}

#[derive(Debug, Serialize, Default)]
pub struct IdNames {
    pub users: HashMap<String, String>,
    pub groups: HashMap<String, String>,
}

/// User and group names by id, for the Owner and Group columns (SFTP lists
/// ids). Empty where the server runs no commands (FTP, cloud, SFTP-only
/// accounts) or does not answer within a few seconds.
#[tauri::command]
pub async fn id_names(state: State<'_, AppState>, connection_id: String) -> Result<IdNames, String> {
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    // An account limited to SFTP may never answer a command: do not wait long.
    let out = match tokio::time::timeout(Duration::from_secs(4), provider.exec(ID_NAMES_COMMAND, None)).await {
        Ok(Ok(Some(out))) => out,
        _ => return Ok(IdNames::default()),
    };
    let (users, groups) = parse_id_names(&out.stdout);
    Ok(IdNames { users, groups })
}

/// Make a symbolic link at `link` (a full path) to `target` (absolute, or
/// relative to the link's folder). `replace` swaps an existing link, never a
/// real file. On servers this needs SSH (SFTP); errors that mean "not
/// allowed" say "Permission denied", so the page can offer sudo.
#[tauri::command]
pub async fn create_symlink(
    state: State<'_, AppState>,
    connection_id: String,
    target: String,
    link: String,
    replace: bool,
) -> Result<(), String> {
    valid_link_target(&target)?;
    if connection_id == "local" {
        return local_symlink(&target, &link, replace);
    }
    super::file_ops::check_write_freeze(&state, &connection_id).await?;
    if !link.starts_with('/') {
        return Err(format!("Not a full path on the server: {}", link));
    }
    let cmd = format!(
        "sh -c {} sh {} {} {}",
        shell_quote(SYMLINK),
        shell_quote(&target),
        shell_quote(&link),
        if replace { "replace" } else { "new" }
    );
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    let out = provider
        .exec(&cmd, None)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Links can only be made on SFTP (SSH) servers".to_string())?;
    if out.exit_status == 0 {
        Ok(())
    } else {
        let msg = out.stderr.trim();
        Err(if msg.is_empty() { "The server could not make the link".to_string() } else { msg.to_string() })
    }
}

fn local_symlink(target: &str, link: &str, replace: bool) -> Result<(), String> {
    let link_path = std::path::Path::new(link);
    if let Ok(meta) = std::fs::symlink_metadata(link_path) {
        let name = link_path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if !meta.file_type().is_symlink() {
            return Err(format!("{} already exists and is not a link", name));
        }
        if !replace {
            return Err(format!("A link named {} is already there", name));
        }
        // A link to a folder is removed as a folder on Windows.
        std::fs::remove_file(link_path).or_else(|_| std::fs::remove_dir(link_path)).map_err(|e| e.to_string())?;
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link_path).map_err(|e| e.to_string())
    }
    #[cfg(windows)]
    {
        let resolved = link_path.parent().map(|d| d.join(target)).unwrap_or_else(|| target.into());
        let made = if resolved.is_dir() {
            std::os::windows::fs::symlink_dir(target, link_path)
        } else {
            std::os::windows::fs::symlink_file(target, link_path)
        };
        made.map_err(|e| {
            if e.raw_os_error() == Some(1314) {
                "Windows only lets you make links with Developer Mode on (Settings → For developers) or as administrator".to_string()
            } else {
                e.to_string()
            }
        })
    }
}

/// Files under `root` changed in the last `minutes`, newest first (at most
/// 2,000; a walk stops after 100,000 entries or 30 seconds).
#[tauri::command]
pub async fn find_changed(
    state: State<'_, AppState>,
    connection_id: String,
    root: String,
    minutes: u64,
) -> Result<filepilot_core::changed::Changed, String> {
    use filepilot_core::changed::changed_since;
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    if connection_id == "local" {
        let local = filepilot_core::provider::local::LocalProvider::new();
        return Ok(changed_since(&local, &root, minutes, 2000, 100_000, deadline).await);
    }
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    Ok(changed_since(&**provider, &root, minutes, 2000, 100_000, deadline).await)
}
