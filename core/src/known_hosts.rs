//! Trust-on-first-use SSH host key store.
//!
//! The first time FilePilot connects to `host:port` the server's key
//! fingerprint is remembered. On later connections a different key is
//! rejected, which is what protects SFTP sessions from man-in-the-middle
//! attacks. Users can deliberately forget a host (for example after a server
//! reinstall) with [`forget`].

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Mutex;

static LOCK: Mutex<()> = Mutex::new(());

/// Prefix of the error returned when a stored key does not match. The UI looks
/// for it to offer the "trust the new key" flow.
pub const HOST_KEY_CHANGED_MARKER: &str = "REMOTE HOST IDENTIFICATION HAS CHANGED";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KnownHost {
    pub algorithm: String,
    pub fingerprint: String,
    pub added_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostKeyStatus {
    /// Key matches the stored fingerprint.
    Trusted,
    /// Host was unknown; the key has now been stored.
    NewlyTrusted,
    /// Stored fingerprint differs from the presented one.
    Mismatch { expected: String },
}

fn host_id(host: &str, port: u16) -> String {
    format!("[{}]:{}", host.trim().to_lowercase(), port)
}

fn load() -> BTreeMap<String, KnownHost> {
    std::fs::read_to_string(crate::paths::known_hosts_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save(map: &BTreeMap<String, KnownHost>) -> std::io::Result<()> {
    let path = crate::paths::known_hosts_file();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(map).map_err(std::io::Error::other)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json)?;
    std::fs::rename(tmp, path)
}

/// Check a presented host key against the store, trusting it if the host is new.
pub fn verify_or_trust(host: &str, port: u16, algorithm: &str, fingerprint: &str) -> HostKeyStatus {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut map = load();
    let id = host_id(host, port);
    match map.get(&id) {
        Some(known) if known.fingerprint == fingerprint => HostKeyStatus::Trusted,
        Some(known) => HostKeyStatus::Mismatch {
            expected: known.fingerprint.clone(),
        },
        None => {
            map.insert(
                id,
                KnownHost {
                    algorithm: algorithm.to_string(),
                    fingerprint: fingerprint.to_string(),
                    added_at: chrono::Utc::now().to_rfc3339(),
                },
            );
            if let Err(e) = save(&map) {
                tracing::warn!("Could not persist known host key: {}", e);
            }
            HostKeyStatus::NewlyTrusted
        }
    }
}

/// Remove a stored host key so the next connection trusts the new one.
pub fn forget(host: &str, port: u16) -> std::io::Result<bool> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut map = load();
    let removed = map.remove(&host_id(host, port)).is_some();
    if removed {
        save(&map)?;
    }
    Ok(removed)
}

/// List all trusted hosts (for a settings screen).
pub fn list() -> BTreeMap<String, KnownHost> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load()
}
