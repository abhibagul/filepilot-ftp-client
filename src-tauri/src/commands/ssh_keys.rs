//! SSH key login setup for SFTP connections: create a key pair in ~/.ssh and
//! add its public key to the server's authorized_keys.

use crate::state::AppState;
use serde::Serialize;
use std::path::PathBuf;
use tauri::State;

#[derive(Serialize)]
pub struct SshKeyInfo {
    /// Path of the private key file.
    pub path: String,
    /// The public key line (type, key, comment).
    pub public_key: String,
}

fn ssh_dir() -> Result<PathBuf, String> {
    dirs::home_dir().map(|h| h.join(".ssh")).ok_or_else(|| "Could not find your home folder.".to_string())
}

/// Key pairs in ~/.ssh that have both files (private and .pub).
#[tauri::command]
pub async fn list_ssh_keys() -> Result<Vec<SshKeyInfo>, String> {
    let dir = ssh_dir()?;
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(out) };
    for e in entries.flatten() {
        let path = e.path();
        if path.extension().and_then(|x| x.to_str()) != Some("pub") {
            continue;
        }
        let private = path.with_extension("");
        if !private.is_file() {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(&path) {
            let line = text.lines().next().unwrap_or("").trim().to_string();
            if line.starts_with("ssh-") || line.starts_with("ecdsa-") {
                out.push(SshKeyInfo { path: private.to_string_lossy().to_string(), public_key: line });
            }
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

/// Create a new Ed25519 key pair in ~/.ssh named after `name` (a unique file
/// name is chosen if it exists). The private key is readable only by you.
#[tauri::command]
pub async fn create_ssh_key(name: String, comment: String) -> Result<SshKeyInfo, String> {
    let dir = ssh_dir()?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {}", dir.display(), e))?;
    let stem: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect();
    let stem = if stem.is_empty() { "filepilot".to_string() } else { stem };
    let mut path = dir.join(format!("{}_ed25519", stem));
    let mut n = 2;
    while path.exists() || path.with_extension("pub").exists() {
        path = dir.join(format!("{}_ed25519_{}", stem, n));
        n += 1;
    }
    let (private, public) = filepilot_core::sshkeys::generate_ed25519(&comment)?;
    std::fs::write(&path, &private).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    let pub_path = PathBuf::from(format!("{}.pub", path.to_string_lossy()));
    std::fs::write(&pub_path, format!("{}\n", public)).map_err(|e| e.to_string())?;
    Ok(SshKeyInfo { path: path.to_string_lossy().to_string(), public_key: public })
}

/// Add a public key to ~/.ssh/authorized_keys on an open SFTP connection.
/// Returns false if it was already there.
#[tauri::command]
pub async fn install_ssh_key(state: State<'_, AppState>, connection_id: String, public_key: String) -> Result<bool, String> {
    crate::commands::file_ops::check_write_freeze(&state, &connection_id).await?;
    let conn = state
        .connections
        .read()
        .await
        .get(&connection_id)
        .cloned()
        .ok_or_else(|| format!("Connection {} not found", connection_id))?;
    let provider = conn.provider.read().await;
    let home = provider.resolve_path(".").await.unwrap_or_else(|_| ".".to_string());
    filepilot_core::sshkeys::install_authorized_key(provider.as_ref(), &home, &public_key).await
}
