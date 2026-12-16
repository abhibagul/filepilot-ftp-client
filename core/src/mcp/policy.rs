//! What AI agents may do, as set in the app (Settings → AI agents), and the
//! record of what they did.
//!
//! Settings are read again for every tool call, so a change in the app
//! applies to agents that are already running.

use crate::db::connection_profiles::ConnectionProfile;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::io::Write;
use std::path::{Component, PathBuf};

pub const KEY_ENABLED: &str = "mcp_enabled";
pub const KEY_DEFAULT_ACCESS: &str = "mcp_default_access";
pub const KEY_ACCESS: &str = "mcp_access";
pub const KEY_FOLDERS: &str = "mcp_folders";

/// What an agent may do on one connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    None,
    Read,
    Write,
}

impl Access {
    fn parse(s: &str) -> Option<Self> {
        match s.trim() {
            "none" => Some(Self::None),
            "read" => Some(Self::Read),
            "write" => Some(Self::Write),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Policy {
    pub enabled: bool,
    /// For connections without their own choice. Never `Write`.
    pub default_access: Access,
    pub access: HashMap<String, Access>,
    /// Local folders agents may download into and upload from.
    pub folders: Vec<PathBuf>,
}

async fn setting(pool: &SqlitePool, key: &str) -> Option<String> {
    sqlx::query_as::<_, (String,)>("SELECT value FROM app_settings WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .map(|r| r.0)
}

impl Policy {
    pub async fn load(pool: &SqlitePool) -> Self {
        let enabled = setting(pool, KEY_ENABLED).await.as_deref() == Some("true");
        let default_access = match setting(pool, KEY_DEFAULT_ACCESS).await.as_deref().and_then(Access::parse) {
            Some(Access::None) => Access::None,
            // Write access is only ever given per connection.
            _ => Access::Read,
        };
        let access = setting(pool, KEY_ACCESS)
            .await
            .and_then(|v| serde_json::from_str::<HashMap<String, String>>(&v).ok())
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(id, a)| Access::parse(&a).map(|a| (id, a)))
            .collect();
        let folders = setting(pool, KEY_FOLDERS)
            .await
            .and_then(|v| serde_json::from_str::<Vec<String>>(&v).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|f| !f.trim().is_empty())
            .map(PathBuf::from)
            .collect();
        Self {
            enabled,
            default_access,
            access,
            folders,
        }
    }

    /// The access an agent has to `profile`. Production connections are
    /// never writable.
    pub fn access_for(&self, profile: &ConnectionProfile) -> Access {
        let chosen = self.access.get(&profile.id).copied().unwrap_or(self.default_access);
        if chosen == Access::Write && is_production(profile) {
            Access::Read
        } else {
            chosen
        }
    }
}

pub fn is_production(profile: &ConnectionProfile) -> bool {
    profile.options.get("ui_production").map(|v| v == "true").unwrap_or(false)
}

// ── Local folders ───────────────────────────────────────────────────────

/// `path` made absolute without touching the disk, refusing `..`.
fn clean_absolute(path: &str) -> Result<PathBuf, String> {
    let expanded = match path.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            dirs::home_dir().ok_or("No home folder")?.join(rest.trim_start_matches(['/', '\\']))
        }
        _ => PathBuf::from(path),
    };
    if !expanded.is_absolute() {
        return Err(format!("'{}' is not a full path; give the whole local path", path));
    }
    if expanded.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(format!("'{}' contains '..'", path));
    }
    Ok(expanded)
}

fn canonical_folders(folders: &[PathBuf]) -> Vec<PathBuf> {
    folders.iter().filter_map(|f| std::fs::canonicalize(f).ok()).collect()
}

fn not_allowed(path: &str, folders: &[PathBuf]) -> String {
    if folders.is_empty() {
        format!(
            "'{}' is outside the folders agents may use. No local folders are allowed yet: add one in FilePilot under Settings → AI agents",
            path
        )
    } else {
        let list: Vec<String> = folders.iter().map(|f| f.display().to_string()).collect();
        format!("'{}' is outside the folders agents may use: {}", path, list.join(", "))
    }
}

/// A local path to write to (it may not exist yet), checked to be inside one
/// of the allowed folders. Links are followed for the part that exists.
pub fn local_target(path: &str, folders: &[PathBuf]) -> Result<PathBuf, String> {
    let wanted = clean_absolute(path)?;
    let allowed = canonical_folders(folders);
    // The nearest part that exists decides where the path really goes.
    let mut existing = wanted.as_path();
    let mut rest: Vec<std::ffi::OsString> = Vec::new();
    while std::fs::symlink_metadata(existing).is_err() {
        let Some(name) = existing.file_name() else { break };
        rest.push(name.to_os_string());
        let Some(parent) = existing.parent() else { break };
        existing = parent;
    }
    let mut real = std::fs::canonicalize(existing).map_err(|_| not_allowed(path, folders))?;
    for part in rest.iter().rev() {
        real.push(part);
    }
    if allowed.iter().any(|a| real.starts_with(a)) {
        Ok(real)
    } else {
        Err(not_allowed(path, folders))
    }
}

/// An existing local path to read from, checked to be inside one of the
/// allowed folders.
pub fn local_source(path: &str, folders: &[PathBuf]) -> Result<PathBuf, String> {
    let wanted = clean_absolute(path)?;
    let real = std::fs::canonicalize(&wanted).map_err(|_| format!("'{}' does not exist", path))?;
    if canonical_folders(folders).iter().any(|a| real.starts_with(a)) {
        Ok(real)
    } else {
        Err(not_allowed(path, folders))
    }
}

// ── Activity log ────────────────────────────────────────────────────────

/// One line of the activity log, shown in the app.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Activity {
    /// RFC 3339 time.
    pub time: String,
    /// The agent program, as it introduced itself.
    pub client: String,
    pub tool: String,
    #[serde(default)]
    pub connection: Option<String>,
    #[serde(default)]
    pub target: Option<String>,
    pub ok: bool,
    #[serde(default)]
    pub detail: Option<String>,
}

pub fn activity_file() -> PathBuf {
    crate::paths::app_data_dir().join("mcp-activity.jsonl")
}

const KEEP_LINES: usize = 2000;
const TRIM_AT_BYTES: u64 = 1024 * 1024;

/// Append to the log at `path` (normally [`activity_file`]).
pub fn record(path: &std::path::Path, entry: &Activity) {
    let Ok(line) = serde_json::to_string(entry) else { return };
    if std::fs::metadata(path).map(|m| m.len() > TRIM_AT_BYTES).unwrap_or(false) {
        if let Ok(text) = std::fs::read_to_string(path) {
            let lines: Vec<&str> = text.lines().collect();
            let keep = lines[lines.len().saturating_sub(KEEP_LINES)..].join("\n");
            let _ = std::fs::write(path, keep + "\n");
        }
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{}", line);
    }
}

/// The latest entries, newest first.
pub fn recent(limit: usize) -> Vec<Activity> {
    let Ok(text) = std::fs::read_to_string(activity_file()) else { return Vec::new() };
    text.lines()
        .rev()
        .filter_map(|l| serde_json::from_str(l).ok())
        .take(limit)
        .collect()
}

pub fn clear_activity() -> std::io::Result<()> {
    match std::fs::remove_file(activity_file()) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn local_paths_stay_in_allowed_folders() {
        let base = std::env::temp_dir().join(format!("fp-mcp-{}", uuid::Uuid::new_v4()));
        let allowed = base.join("allowed");
        let other = base.join("other");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(allowed.join("a.txt"), "x").unwrap();
        std::fs::write(other.join("b.txt"), "x").unwrap();
        let folders = vec![allowed.clone()];
        let s = |p: &Path| p.to_string_lossy().to_string();

        // Reading: inside yes, outside no, ".." refused.
        assert!(local_source(&s(&allowed.join("a.txt")), &folders).is_ok());
        assert!(local_source(&s(&other.join("b.txt")), &folders).is_err());
        assert!(local_source(&format!("{}/../other/b.txt", s(&allowed)), &folders).is_err());
        assert!(local_source("relative.txt", &folders).is_err());

        // Writing: a new file, or new sub-folders, inside is fine.
        let t = local_target(&s(&allowed.join("new").join("deep").join("c.txt")), &folders).unwrap();
        assert!(t.ends_with("c.txt"));
        assert!(local_target(&s(&other.join("c.txt")), &folders).is_err());
        // Nothing allowed: everything refused, with a hint.
        let err = local_target(&s(&allowed.join("c.txt")), &[]).unwrap_err();
        assert!(err.contains("Settings"));

        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn production_is_never_writable() {
        let mut p = ConnectionProfile {
            id: "p1".into(),
            name: "Shop".into(),
            protocol: crate::provider::Protocol::Sftp,
            host: "h".into(),
            port: None,
            username: None,
            credential_id: None,
            options: HashMap::new(),
            folder: None,
            tags: vec![],
            created_at: None,
            updated_at: None,
        };
        let mut policy = Policy {
            enabled: true,
            default_access: Access::Read,
            access: HashMap::new(),
            folders: vec![],
        };
        assert_eq!(policy.access_for(&p), Access::Read);
        policy.access.insert("p1".into(), Access::Write);
        assert_eq!(policy.access_for(&p), Access::Write);
        p.options.insert("ui_production".into(), "true".into());
        assert_eq!(policy.access_for(&p), Access::Read);
        policy.access.insert("p1".into(), Access::None);
        assert_eq!(policy.access_for(&p), Access::None);
    }
}
