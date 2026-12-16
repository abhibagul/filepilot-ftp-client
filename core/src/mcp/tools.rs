//! The tools agents can call, and what each one checks first.

use super::policy::{self, Access, Activity, Policy};
use super::Server;
use crate::db::connection_profiles::ConnectionProfile;
use crate::glob::ExcludeSet;
use crate::provider::local::LocalProvider;
use crate::provider::{EntryType, RemoteEntry, TransferProvider};
use crate::transfer::{TransferEngine, TransferProgress, TransferStatus};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

const READ_DEFAULT: u64 = 200_000;
const READ_MAX: u64 = 2_000_000;
const WRITE_MAX: usize = 5_000_000;
const LIST_MAX: usize = 1000;
const FIND_RESULTS_MAX: usize = 200;
const FIND_FOLDERS_MAX: usize = 300;

struct Tool {
    name: &'static str,
    title: &'static str,
    description: &'static str,
    writes: bool,
    destructive: bool,
    schema: fn() -> Value,
}

fn conn_prop() -> Value {
    json!({ "type": "string", "description": "Connection name or id, from list_connections" })
}

const TOOLS: &[Tool] = &[
    Tool {
        name: "list_connections",
        title: "List connections",
        description: "List the servers and cloud storage saved in FilePilot that you may use, with what you may do on each \
(read only, or read & write), and the local folders you may download into and upload from. Never shows passwords.",
        writes: false,
        destructive: false,
        schema: || json!({ "type": "object", "properties": {}, "additionalProperties": false }),
    },
    Tool {
        name: "list_directory",
        title: "List a folder",
        description: "List the files and folders in a folder on a connection, with size and modification time.",
        writes: false,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "connection": conn_prop(),
                    "path": { "type": "string", "description": "Folder to list. Default: the login folder." }
                },
                "required": ["connection"],
                "additionalProperties": false
            })
        },
    },
    Tool {
        name: "get_info",
        title: "File or folder details",
        description: "Size, type, modification time, permissions and owner of one file or folder.",
        writes: false,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": { "connection": conn_prop(), "path": { "type": "string" } },
                "required": ["connection", "path"],
                "additionalProperties": false
            })
        },
    },
    Tool {
        name: "read_text_file",
        title: "Read a text file",
        description: "Read a text file on a connection (code, configuration, logs, …). Long files are cut at max_bytes. \
For binary files use download instead.",
        writes: false,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "connection": conn_prop(),
                    "path": { "type": "string" },
                    "max_bytes": { "type": "integer", "minimum": 1, "maximum": READ_MAX, "description": "Default 200000" }
                },
                "required": ["connection", "path"],
                "additionalProperties": false
            })
        },
    },
    Tool {
        name: "find_files",
        title: "Find files",
        description: "Find files and folders whose name matches a pattern (* and ? wildcards, case-insensitive), \
searching a folder and its sub-folders. Stops after 200 matches or 300 folders.",
        writes: false,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "connection": conn_prop(),
                    "pattern": { "type": "string", "description": "For example *.php or config.*" },
                    "path": { "type": "string", "description": "Folder to search. Default: the login folder." },
                    "max_depth": { "type": "integer", "minimum": 1, "maximum": 10, "description": "Default 5" }
                },
                "required": ["connection", "pattern"],
                "additionalProperties": false
            })
        },
    },
    Tool {
        name: "download",
        title: "Download",
        description: "Download a file or a whole folder from a connection to this computer. local_path must be a full \
path inside one of the local folders you may use (see list_connections); when it is an existing folder, the item \
is put inside it.",
        writes: false,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "connection": conn_prop(),
                    "remote_path": { "type": "string" },
                    "local_path": { "type": "string" }
                },
                "required": ["connection", "remote_path", "local_path"],
                "additionalProperties": false
            })
        },
    },
    Tool {
        name: "upload",
        title: "Upload",
        description: "Upload a local file or folder to a connection. Only on connections set to read & write. \
local_path must be inside one of the local folders you may use. When remote_path is an existing folder (or ends \
with /), the item is put inside it. Existing files are replaced.",
        writes: true,
        destructive: true,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "connection": conn_prop(),
                    "local_path": { "type": "string" },
                    "remote_path": { "type": "string" }
                },
                "required": ["connection", "local_path", "remote_path"],
                "additionalProperties": false
            })
        },
    },
    Tool {
        name: "write_text_file",
        title: "Write a text file",
        description: "Create a text file on a connection, or replace its content. Only on connections set to read & \
write. The folder must exist (see create_folder).",
        writes: true,
        destructive: true,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "connection": conn_prop(),
                    "path": { "type": "string" },
                    "content": { "type": "string" }
                },
                "required": ["connection", "path", "content"],
                "additionalProperties": false
            })
        },
    },
    Tool {
        name: "create_folder",
        title: "Create a folder",
        description: "Create a folder, and any missing parent folders, on a connection. Only on connections set to read & write.",
        writes: true,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": { "connection": conn_prop(), "path": { "type": "string" } },
                "required": ["connection", "path"],
                "additionalProperties": false
            })
        },
    },
    Tool {
        name: "rename",
        title: "Rename or move",
        description: "Rename or move a file or folder within one connection. Only on connections set to read & write.",
        writes: true,
        destructive: true,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "connection": conn_prop(),
                    "from": { "type": "string" },
                    "to": { "type": "string" }
                },
                "required": ["connection", "from", "to"],
                "additionalProperties": false
            })
        },
    },
    Tool {
        name: "delete",
        title: "Delete",
        description: "Delete a file, or a folder (a folder with content only with recursive: true). Only on connections \
set to read & write. Deleted files cannot be recovered; ask the user before deleting anything they did not ask you to.",
        writes: true,
        destructive: true,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "connection": conn_prop(),
                    "path": { "type": "string" },
                    "recursive": { "type": "boolean", "description": "Delete a folder and everything in it" }
                },
                "required": ["connection", "path"],
                "additionalProperties": false
            })
        },
    },
];

pub fn exists(name: &str) -> bool {
    TOOLS.iter().any(|t| t.name == name)
}

pub fn definitions() -> Vec<Value> {
    TOOLS
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "title": t.title,
                "description": t.description,
                "inputSchema": (t.schema)(),
                "annotations": {
                    "title": t.title,
                    "readOnlyHint": !t.writes,
                    "destructiveHint": t.destructive,
                    "idempotentHint": !t.writes || t.name == "create_folder",
                    "openWorldHint": true,
                }
            })
        })
        .collect()
}

// ── Arguments ───────────────────────────────────────────────────────────

fn arg<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("'{}' is required", key))
}

fn opt_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

fn opt_u64(args: &Value, key: &str) -> Option<u64> {
    args.get(key).and_then(Value::as_u64)
}

// ── Formatting ──────────────────────────────────────────────────────────

fn human_size(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut v = bytes as f64;
    let mut i = 0;
    while v >= 1024.0 && i < UNITS.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 {
        format!("{} B", bytes)
    } else {
        format!("{:.1} {}", v, UNITS[i])
    }
}

fn entry_line(e: &RemoteEntry) -> String {
    let is_dir = e.entry_type == EntryType::Directory;
    let kind = match e.entry_type {
        EntryType::Directory => "dir ",
        EntryType::Symlink => "link",
        _ => "file",
    };
    let size = if is_dir { "-".to_string() } else { e.size.map(human_size).unwrap_or_else(|| "?".into()) };
    let date = e.modified.map(|d| d.format("%Y-%m-%d %H:%M").to_string()).unwrap_or_else(|| "-".into());
    format!("{}  {:<16}  {:>9}  {}{}", kind, date, size, e.name, if is_dir { "/" } else { "" })
}

/// A local path for messages, without Windows' `\\?\` prefix.
fn shown(p: &Path) -> String {
    let s = p.display().to_string();
    s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s)
}

/// A path the local provider can use (no `\\?\` prefix for drive paths,
/// whose components it may join with `/`).
fn plain(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => p,
    }
}

fn base_name(path: &str) -> Option<String> {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .map(str::to_string)
}

fn join_remote(dir: &str, name: &str) -> String {
    format!("{}/{}", dir.trim_end_matches('/'), name)
}

// ── Running a tool ──────────────────────────────────────────────────────

impl Server {
    /// Run a tool; the text for the agent, or an error to show it.
    pub(super) async fn run_tool(&mut self, name: &str, args: &Value) -> Result<String, String> {
        let policy = Policy::load(&self.pool).await;
        let mut log = Activity {
            time: chrono::Utc::now().to_rfc3339(),
            client: self.client.clone(),
            tool: name.to_string(),
            connection: None,
            target: None,
            ok: false,
            detail: None,
        };
        let result = if !policy.enabled {
            Err("AI agent access is turned off in FilePilot. The user can turn it on in FilePilot under Settings → AI agents.".to_string())
        } else {
            self.dispatch(name, args, &policy, &mut log).await
        };
        log.ok = result.is_ok();
        if let Err(e) = &result {
            log.detail = Some(e.chars().take(300).collect());
        }
        policy::record(&self.activity_log, &log);
        result
    }

    async fn dispatch(&mut self, name: &str, args: &Value, policy: &Policy, log: &mut Activity) -> Result<String, String> {
        if name == "list_connections" {
            return self.list_connections(policy).await;
        }
        let tool = TOOLS.iter().find(|t| t.name == name).ok_or("Unknown tool")?;
        let profile = crate::saved::find_profile(&self.pool, arg(args, "connection")?)
            .await
            .map_err(|e| e.to_string())?;
        log.connection = Some(profile.name.clone());
        check_access(&profile, policy, tool.writes)?;
        let folders = policy.folders.clone();
        let remote = self.provider(&profile).await?;
        let err = |e: crate::provider::ProviderError| e.to_string();

        match name {
            "list_directory" => {
                let path = match opt_arg(args, "path") {
                    Some(p) => p.to_string(),
                    None => remote.resolve_path(".").await.map_err(err)?,
                };
                log.target = Some(path.clone());
                let mut entries = remote.list_dir(&path).await.map_err(err)?;
                entries.sort_by(|a, b| {
                    (b.entry_type == EntryType::Directory)
                        .cmp(&(a.entry_type == EntryType::Directory))
                        .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                });
                let total = entries.len();
                let mut out = format!("{} ({} item{})\n", path, total, if total == 1 { "" } else { "s" });
                for e in entries.iter().take(LIST_MAX) {
                    out.push_str(&entry_line(e));
                    out.push('\n');
                }
                if total > LIST_MAX {
                    out.push_str(&format!("… and {} more not shown\n", total - LIST_MAX));
                }
                log.detail = Some(format!("{} items", total));
                Ok(out)
            }
            "get_info" => {
                let path = arg(args, "path")?;
                log.target = Some(path.to_string());
                let e = remote.stat(path).await.map_err(err)?;
                Ok(serde_json::to_string_pretty(&json!({
                    "path": if e.path.is_empty() { path.to_string() } else { e.path.clone() },
                    "type": match e.entry_type { EntryType::Directory => "folder", EntryType::Symlink => "link", _ => "file" },
                    "size_bytes": e.size,
                    "modified": e.modified.map(|d| d.to_rfc3339()),
                    "permissions": e.permissions,
                    "owner": e.owner,
                }))
                .unwrap_or_default())
            }
            "read_text_file" => {
                let path = arg(args, "path")?;
                log.target = Some(path.to_string());
                let limit = opt_u64(args, "max_bytes").unwrap_or(READ_DEFAULT).clamp(1, READ_MAX);
                let size = remote.stat(path).await.ok().and_then(|e| {
                    (e.entry_type != EntryType::Directory).then_some(e.size).flatten()
                });
                let stream = remote.read_file(path, 0).await.map_err(err)?;
                let mut buf = Vec::new();
                stream.take(limit + 1).read_to_end(&mut buf).await.map_err(|e| e.to_string())?;
                let cut = buf.len() as u64 > limit;
                buf.truncate(limit as usize);
                if buf.iter().take(8000).any(|b| *b == 0) {
                    return Err(format!("{} is a binary file; use download to copy it to this computer", path));
                }
                let text = match String::from_utf8(buf) {
                    Ok(t) => t,
                    // Cut in the middle of a character: drop the partial one.
                    Err(e) if cut && e.utf8_error().error_len().is_none() => {
                        let valid = e.utf8_error().valid_up_to();
                        let mut b = e.into_bytes();
                        b.truncate(valid);
                        String::from_utf8(b).unwrap_or_default()
                    }
                    Err(e) => String::from_utf8_lossy(e.as_bytes()).into_owned(),
                };
                log.detail = Some(format!("{} read", human_size(text.len() as u64)));
                if cut {
                    let of = size.map(|s| format!(" of {}", human_size(s))).unwrap_or_default();
                    Ok(format!("{}\n\n[Only the first {}{} shown; ask for more with max_bytes]", text, human_size(limit), of))
                } else {
                    Ok(text)
                }
            }
            "find_files" => {
                let pattern = arg(args, "pattern")?;
                let start = match opt_arg(args, "path") {
                    Some(p) => p.to_string(),
                    None => remote.resolve_path(".").await.map_err(err)?,
                };
                log.target = Some(format!("{} in {}", pattern, start));
                let max_depth = opt_u64(args, "max_depth").unwrap_or(5).clamp(1, 10) as usize;
                let matcher = ExcludeSet::new(&[pattern]);
                let mut queue = VecDeque::from([(start.clone(), 1usize)]);
                let mut found = Vec::new();
                let mut folders = 0usize;
                let mut skipped = Vec::new();
                let mut stopped = false;
                while let Some((dir, depth)) = queue.pop_front() {
                    if folders >= FIND_FOLDERS_MAX || found.len() >= FIND_RESULTS_MAX {
                        stopped = true;
                        break;
                    }
                    folders += 1;
                    let entries = match remote.list_dir(&dir).await {
                        Ok(e) => e,
                        Err(e) if dir == start => return Err(e.to_string()),
                        Err(_) => {
                            skipped.push(dir);
                            continue;
                        }
                    };
                    for e in entries {
                        let full = if e.path.is_empty() { join_remote(&dir, &e.name) } else { e.path.clone() };
                        let is_dir = e.entry_type == EntryType::Directory;
                        if matcher.is_excluded(&e.name) {
                            found.push(format!("{}{}", full, if is_dir { "/" } else { "" }));
                        }
                        if is_dir && depth < max_depth {
                            queue.push_back((full, depth + 1));
                        }
                    }
                }
                found.truncate(FIND_RESULTS_MAX);
                log.detail = Some(format!("{} found", found.len()));
                let mut out = if found.is_empty() {
                    format!("Nothing named {} in {} ({} folders searched)", pattern, start, folders)
                } else {
                    format!("{} match{}:\n{}", found.len(), if found.len() == 1 { "" } else { "es" }, found.join("\n"))
                };
                if stopped || !queue.is_empty() {
                    out.push_str("\n[Search stopped early; search a smaller folder for the rest]");
                }
                if !skipped.is_empty() {
                    out.push_str(&format!("\n[{} folder(s) could not be opened]", skipped.len()));
                }
                Ok(out)
            }
            "download" => {
                let remote_path = arg(args, "remote_path")?;
                log.target = Some(remote_path.to_string());
                let entry = remote.stat(remote_path).await.map_err(err)?;
                let mut target = plain(policy::local_target(arg(args, "local_path")?, &folders)?);
                if target.is_dir() {
                    let name = base_name(remote_path).ok_or("Name a file or folder to download, not the root")?;
                    target = target.join(name);
                }
                let is_dir = entry.entry_type == EntryType::Directory;
                if let Some(parent) = target.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| format!("Creating {}: {}", shown(parent), e))?;
                }
                let target_s = target.to_string_lossy().to_string();
                transfer(remote, &LocalProvider::new(), remote_path, &target_s, is_dir).await?;
                log.detail = Some(format!("to {}", shown(&target)));
                Ok(format!("Downloaded {} to {}", remote_path, shown(&target)))
            }
            "upload" => {
                let source = plain(policy::local_source(arg(args, "local_path")?, &folders)?);
                let remote_path = arg(args, "remote_path")?;
                let name = source
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .ok_or("Name a file or folder to upload")?;
                let target = if remote_path.ends_with('/') {
                    join_remote(remote_path, &name)
                } else {
                    match remote.stat(remote_path).await {
                        Ok(e) if e.entry_type == EntryType::Directory => join_remote(remote_path, &name),
                        _ => remote_path.to_string(),
                    }
                };
                log.target = Some(target.clone());
                let source_s = source.to_string_lossy().to_string();
                transfer(&LocalProvider::new(), remote, &source_s, &target, source.is_dir()).await?;
                Ok(format!("Uploaded {} to {}", shown(&source), target))
            }
            "write_text_file" => {
                let path = arg(args, "path")?;
                log.target = Some(path.to_string());
                let content = args.get("content").and_then(Value::as_str).ok_or("'content' is required")?;
                if content.len() > WRITE_MAX {
                    return Err(format!("Content is larger than {}; upload a file instead", human_size(WRITE_MAX as u64)));
                }
                let bytes = content.as_bytes();
                let mut w = remote.write_file(path, 0, Some(bytes.len() as u64)).await.map_err(err)?;
                w.write_all(bytes).await.map_err(|e| e.to_string())?;
                w.shutdown().await.map_err(|e| e.to_string())?;
                log.detail = Some(human_size(bytes.len() as u64));
                Ok(format!("Wrote {} to {}", human_size(bytes.len() as u64), path))
            }
            "create_folder" => {
                let path = arg(args, "path")?;
                log.target = Some(path.to_string());
                remote.mkdir(path, true).await.map_err(err)?;
                Ok(format!("Created {}", path))
            }
            "rename" => {
                let (from, to) = (arg(args, "from")?, arg(args, "to")?);
                log.target = Some(format!("{} → {}", from, to));
                remote.rename(from, to).await.map_err(err)?;
                Ok(format!("Renamed {} to {}", from, to))
            }
            "delete" => {
                let path = arg(args, "path")?;
                log.target = Some(path.to_string());
                let trimmed = path.trim_end_matches('/');
                let home = remote.resolve_path(".").await.unwrap_or_default();
                if trimmed.is_empty() || trimmed == "." || trimmed == "~" || trimmed == home.trim_end_matches('/') {
                    return Err("Deleting the root or login folder is not allowed".into());
                }
                let entry = remote.stat(path).await.map_err(err)?;
                if entry.entry_type == EntryType::Directory {
                    let recursive = args.get("recursive").and_then(Value::as_bool).unwrap_or(false);
                    remote.rmdir(path, recursive).await.map_err(|e| {
                        if recursive {
                            e.to_string()
                        } else {
                            format!("{} (a folder with content needs recursive: true)", e)
                        }
                    })?;
                } else {
                    remote.delete_file(path).await.map_err(err)?;
                }
                Ok(format!("Deleted {}", path))
            }
            _ => Err("Unknown tool".into()),
        }
    }

    async fn list_connections(&self, policy: &Policy) -> Result<String, String> {
        let profiles = crate::saved::list_profiles(&self.pool).await.map_err(|e| e.to_string())?;
        let usable: Vec<Value> = profiles
            .iter()
            .filter_map(|p| {
                let access = policy.access_for(p);
                if access == Access::None {
                    return None;
                }
                let label = p.options.get("provider_label").cloned().unwrap_or_else(|| p.protocol.to_string());
                let mut c = json!({
                    "name": p.name,
                    "id": p.id,
                    "type": label,
                    "host": p.host,
                    "access": if access == Access::Write { "read & write" } else { "read only" },
                });
                if policy::is_production(p) {
                    c["production"] = json!(true);
                }
                if let Some(g) = p.folder.as_deref().filter(|g| !g.is_empty()) {
                    c["group"] = json!(g);
                }
                if let Some(f) = p.options.get("ui_start_remote").filter(|f| !f.is_empty()) {
                    c["start_folder"] = json!(f);
                }
                if let Some(u) = p.options.get("ui_web_url").filter(|u| !u.is_empty()) {
                    c["website"] = json!(u);
                }
                Some(c)
            })
            .collect();
        let folders: Vec<String> = policy.folders.iter().map(|f| f.display().to_string()).collect();
        if usable.is_empty() {
            return Ok(format!(
                "No connections are available to agents{}. The user can choose which ones in FilePilot under Settings → AI agents.",
                if profiles.is_empty() { " (none are saved in FilePilot yet)" } else { "" }
            ));
        }
        Ok(serde_json::to_string_pretty(&json!({
            "connections": usable,
            "local_folders": folders,
        }))
        .unwrap_or_default())
    }
}

/// Whether an agent may use `profile` this way.
fn check_access(profile: &ConnectionProfile, policy: &Policy, writes: bool) -> Result<(), String> {
    match policy.access_for(profile) {
        Access::None => Err(format!(
            "Agents may not use '{}'. The user can allow it in FilePilot under Settings → AI agents.",
            profile.name
        )),
        Access::Read if writes => Err(if policy::is_production(profile) {
            format!("'{}' is marked as production in FilePilot, so agents can only read it.", profile.name)
        } else {
            format!(
                "Agents may only read '{}'. The user can set it to read & write in FilePilot under Settings → AI agents.",
                profile.name
            )
        }),
        _ => Ok(()),
    }
}

impl Server {
    /// An open connection to `profile`, reconnecting when it dropped.
    async fn provider(&mut self, profile: &ConnectionProfile) -> Result<&dyn TransferProvider, String> {
        let alive = match self.conns.get(&profile.id) {
            Some(c) => c.is_connected().await,
            None => false,
        };
        if !alive {
            if let Some(mut old) = self.conns.remove(&profile.id) {
                let _ = old.disconnect().await;
            }
            let fresh = crate::saved::connect(&self.pool, &self.secrets, profile)
                .await
                .map_err(|e| format!("{:#}", e))?;
            self.conns.insert(profile.id.clone(), fresh);
        }
        Ok(self.conns.get(&profile.id).map(|c| c.as_ref()).ok_or("Not connected")?)
    }
}

/// Copy one file or folder between two providers.
async fn transfer(source: &dyn TransferProvider, dest: &dyn TransferProvider, from: &str, to: &str, is_dir: bool) -> Result<(), String> {
    let (tx, mut rx) = mpsc::unbounded_channel::<TransferProgress>();
    let watcher = tokio::spawn(async move {
        let mut last_error = None;
        while let Some(p) = rx.recv().await {
            if p.status == TransferStatus::Failed {
                last_error = p.error.clone();
            }
        }
        last_error
    });
    let engine = TransferEngine::new();
    let result = if is_dir {
        engine.transfer_dir(source, dest, from, to, "mcp", tx, None).await
    } else {
        engine.transfer_file(source, dest, from, to, "mcp", tx, None).await
    };
    let reported = watcher.await.ok().flatten();
    result.map_err(|e| reported.unwrap_or_else(|| e.to_string()))
}
