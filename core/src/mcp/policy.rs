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
/// Per connection: the remote folder agents are kept inside.
pub const KEY_ROOTS: &str = "mcp_roots";
/// Per workflow: whether agents may run it ([`RunAccess`]).
pub const KEY_WORKFLOWS: &str = "mcp_workflows";
/// For workflows without their own choice: "ask" (default) or "none".
pub const KEY_WORKFLOWS_DEFAULT: &str = "mcp_workflows_default";

/// What an agent may do with one workflow.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunAccess {
    /// Hidden from agents.
    None,
    /// Listed; each run waits until the user allows it in the app.
    Ask,
    /// Listed and run without asking.
    Run,
}

impl RunAccess {
    fn parse(s: &str) -> Option<Self> {
        match s.trim() {
            "none" => Some(Self::None),
            "ask" => Some(Self::Ask),
            "run" => Some(Self::Run),
            _ => None,
        }
    }
}

/// What an agent may do on one connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    None,
    Read,
    /// Read, and change files after the user allows each change in the app.
    Ask,
    Write,
}

impl Access {
    fn parse(s: &str) -> Option<Self> {
        match s.trim() {
            "none" => Some(Self::None),
            "read" => Some(Self::Read),
            "ask" => Some(Self::Ask),
            "write" => Some(Self::Write),
            _ => None,
        }
    }

    pub fn can_change(self) -> bool {
        matches!(self, Self::Ask | Self::Write)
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
    /// Per connection id: the remote folder agents are kept inside.
    pub roots: HashMap<String, String>,
    /// For workflows without their own choice. Never `Run`.
    pub workflow_default: RunAccess,
    pub workflows: HashMap<String, RunAccess>,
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
        let roots = setting(pool, KEY_ROOTS)
            .await
            .and_then(|v| serde_json::from_str::<HashMap<String, String>>(&v).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|(_, r)| !r.trim().is_empty())
            .collect();
        let workflow_default = match setting(pool, KEY_WORKFLOWS_DEFAULT).await.as_deref().and_then(RunAccess::parse) {
            Some(RunAccess::None) => RunAccess::None,
            // Running without asking is only ever given per workflow.
            _ => RunAccess::Ask,
        };
        let workflows = setting(pool, KEY_WORKFLOWS)
            .await
            .and_then(|v| serde_json::from_str::<HashMap<String, String>>(&v).ok())
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(id, a)| RunAccess::parse(&a).map(|a| (id, a)))
            .collect();
        Self {
            enabled,
            default_access,
            access,
            folders,
            roots,
            workflow_default,
            workflows,
        }
    }

    /// What agents may do with a workflow. One that may change production
    /// servers is never run without asking.
    pub fn workflow_access(&self, id: &str, may_change_production: bool) -> RunAccess {
        let chosen = self.workflows.get(id).copied().unwrap_or(self.workflow_default);
        if chosen == RunAccess::Run && may_change_production {
            RunAccess::Ask
        } else {
            chosen
        }
    }

    /// The remote folder agents are kept inside on `profile`, if any.
    pub fn root_for(&self, profile: &ConnectionProfile) -> Option<String> {
        self.roots.get(&profile.id).map(|r| normalize_remote(r.trim()))
    }

    /// The access an agent has to `profile`. Production connections are
    /// never writable.
    pub fn access_for(&self, profile: &ConnectionProfile) -> Access {
        let chosen = self.access.get(&profile.id).copied().unwrap_or(self.default_access);
        if chosen.can_change() && is_production(profile) {
            Access::Read
        } else {
            chosen
        }
    }
}

pub fn is_production(profile: &ConnectionProfile) -> bool {
    profile.options.get("ui_production").map(|v| v == "true").unwrap_or(false)
}

// ── Remote folder limit ─────────────────────────────────────────────────

/// A remote path with `.` and `..` worked out, `/` separators and no
/// trailing slash. Never climbs above the start of the path.
pub fn normalize_remote(path: &str) -> String {
    let unified = path.replace('\\', "/");
    let absolute = unified.starts_with('/');
    // Keep a Windows drive ("C:") as the first part for "this computer".
    let mut parts: Vec<&str> = Vec::new();
    for part in unified.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            p => parts.push(p),
        }
    }
    let joined = parts.join("/");
    if absolute {
        format!("/{}", joined)
    } else if joined.is_empty() {
        ".".to_string()
    } else {
        joined
    }
}

/// `path` checked to stay inside `root`. A relative path starts at `root`.
/// `None` for `path` means `root` itself.
pub fn scoped_path(root: &str, path: Option<&str>) -> Result<String, String> {
    let root = normalize_remote(root);
    let Some(path) = path.map(str::trim).filter(|p| !p.is_empty()) else {
        return Ok(root);
    };
    let unified = path.replace('\\', "/");
    let is_absolute = unified.starts_with('/') || unified.get(1..2) == Some(":");
    let joined = if is_absolute { unified } else { format!("{}/{}", root, unified) };
    let full = normalize_remote(&joined);
    let inside = |p: &str, r: &str| {
        let (p, r) = (p.to_lowercase(), r.to_lowercase());
        let r = r.trim_end_matches('/');
        p == r || r.is_empty() || p.starts_with(&format!("{}/", r))
    };
    // Paths on Windows ("this computer") are not case-sensitive.
    let ok = if root.get(1..2) == Some(":") {
        inside(&full, &root)
    } else {
        full == root || root == "/" || full.starts_with(&format!("{}/", root.trim_end_matches('/')))
    };
    if ok {
        Ok(full)
    } else {
        Err(format!(
            "'{}' is outside the folder agents may use on this connection ({})",
            path, root
        ))
    }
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
    /// Set for changes, to find them again (undo).
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub connection_id: Option<String>,
    /// How to reverse the change, when it can be.
    #[serde(default)]
    pub undo: Option<super::undo::UndoPlan>,
    /// Filled in when reading the log: the change was reversed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub undone: bool,
}

/// Where agent activity and undo copies are kept: the app's data folder.
pub fn data_dir() -> PathBuf {
    crate::paths::app_data_dir()
}

pub fn activity_file_in(dir: &std::path::Path) -> PathBuf {
    dir.join("mcp-activity.jsonl")
}

pub fn activity_file() -> PathBuf {
    activity_file_in(&data_dir())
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
pub fn recent_in(dir: &std::path::Path, limit: usize) -> Vec<Activity> {
    let Ok(text) = std::fs::read_to_string(activity_file_in(dir)) else { return Vec::new() };
    text.lines()
        .rev()
        .filter_map(|l| serde_json::from_str::<Activity>(l).ok())
        .take(limit)
        .map(|mut a| {
            if let Some(id) = &a.id {
                a.undone = super::undo::is_undone(dir, id);
                // Copies are cleared after a while; then there is nothing to undo.
                if a.undo.is_some() && !a.undone && !super::undo::is_available(dir, id) {
                    a.undo = None;
                }
            }
            a
        })
        .collect()
}

pub fn recent(limit: usize) -> Vec<Activity> {
    recent_in(&data_dir(), limit)
}

/// One entry by id.
pub fn find_in(dir: &std::path::Path, id: &str) -> Option<Activity> {
    let text = std::fs::read_to_string(activity_file_in(dir)).ok()?;
    text.lines()
        .rev()
        .filter_map(|l| serde_json::from_str::<Activity>(l).ok())
        .find(|a| a.id.as_deref() == Some(id))
}

pub fn clear_activity() -> std::io::Result<()> {
    let _ = std::fs::remove_dir_all(super::undo::undo_root(&data_dir()));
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
    fn remote_paths_stay_in_their_folder() {
        assert_eq!(normalize_remote("/var/www/./a/../b/"), "/var/www/b");
        assert_eq!(normalize_remote("/../.."), "/");
        let root = "/var/www/site";
        assert_eq!(scoped_path(root, None).unwrap(), "/var/www/site");
        assert_eq!(scoped_path(root, Some("css/app.css")).unwrap(), "/var/www/site/css/app.css");
        assert_eq!(scoped_path(root, Some("/var/www/site/a")).unwrap(), "/var/www/site/a");
        assert!(scoped_path(root, Some("/var/www/site2/a")).is_err());
        assert!(scoped_path(root, Some("../other")).is_err());
        assert!(scoped_path(root, Some("/var/www/site/../../etc/passwd")).is_err());
        assert!(scoped_path(root, Some("/etc")).is_err());
        assert_eq!(scoped_path("/", Some("/etc")).unwrap(), "/etc");
        // "This computer" on Windows: drive letters, either slash, any case.
        assert_eq!(scoped_path(r"C:\Work", Some(r"c:\work\a.txt")).unwrap(), "c:/work/a.txt");
        assert!(scoped_path(r"C:\Work", Some(r"C:\Other")).is_err());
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
            roots: HashMap::new(),
            workflow_default: RunAccess::Ask,
            workflows: HashMap::new(),
        };
        assert_eq!(policy.access_for(&p), Access::Read);
        policy.access.insert("p1".into(), Access::Write);
        assert_eq!(policy.access_for(&p), Access::Write);
        policy.access.insert("p1".into(), Access::Ask);
        assert_eq!(policy.access_for(&p), Access::Ask);
        p.options.insert("ui_production".into(), "true".into());
        assert_eq!(policy.access_for(&p), Access::Read);
        policy.access.insert("p1".into(), Access::Write);
        assert_eq!(policy.access_for(&p), Access::Read);
        policy.access.insert("p1".into(), Access::None);
        assert_eq!(policy.access_for(&p), Access::None);
    }

    #[test]
    fn production_workflows_always_ask() {
        let mut policy = Policy {
            enabled: true,
            default_access: Access::Read,
            access: HashMap::new(),
            folders: vec![],
            roots: HashMap::new(),
            workflow_default: RunAccess::Ask,
            workflows: HashMap::new(),
        };
        assert_eq!(policy.workflow_access("w1", false), RunAccess::Ask);
        policy.workflows.insert("w1".into(), RunAccess::Run);
        assert_eq!(policy.workflow_access("w1", false), RunAccess::Run);
        assert_eq!(policy.workflow_access("w1", true), RunAccess::Ask);
        policy.workflows.insert("w1".into(), RunAccess::None);
        assert_eq!(policy.workflow_access("w1", true), RunAccess::None);
        policy.workflow_default = RunAccess::None;
        assert_eq!(policy.workflow_access("w2", false), RunAccess::None);
    }
}
