//! The tools agents can call, and what each one checks first.

use super::policy::{self, Access, Activity, Policy, RunAccess};
use super::undo::{self, UndoPlan};
use super::{broker, workflows, Server};
use crate::db::connection_profiles::ConnectionProfile;
use crate::glob::ExcludeSet;
use crate::provider::local::LocalProvider;
use crate::provider::{EntryType, RemoteEntry, TransferProvider};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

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
(read only, ask me, or read & write), the folder you are limited to on each, and the local folders you may \
download into and upload from. Never shows passwords.",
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
        description: "Upload a local file or folder to a connection. Only on connections that allow changes; on \"ask me\" connections the user approves it first. \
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
        description: "Create a text file on a connection, or replace its content. Only on connections that allow changes; on \"ask me\" connections the user approves it first. \
The folder must exist (see create_folder).",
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
        description: "Create a folder, and any missing parent folders, on a connection. Only on connections that allow changes; on \"ask me\" connections the user approves it first.",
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
        description: "Rename or move a file or folder within one connection. Only on connections that allow changes; on \"ask me\" connections the user approves it first.",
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
        description: "Delete a file, or a folder (a folder with content only with recursive: true). Only on connections that allow changes; on \"ask me\" connections the user approves it first. \
FilePilot keeps an undo copy, but ask the user before deleting anything they did not ask you to.",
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
    Tool {
        name: "list_workflows",
        title: "List workflows",
        description: "List the workflows saved in FilePilot that you may run: what starts each one, its steps, the \
inputs it takes, whether runs need the user's approval, and how its last run went.",
        writes: false,
        destructive: false,
        schema: || json!({ "type": "object", "properties": {}, "additionalProperties": false }),
    },
    Tool {
        name: "run_workflow",
        title: "Run a workflow",
        description: "Run one of the user's workflows in the FilePilot app (it must be open). Unless the user lets agents \
run this workflow without asking, the run starts only once the user allows it in FilePilot. Use test_run: true to \
see what it would do without changing anything. Waits up to wait_seconds (at most 45) for the run to finish, then \
returns its run_id and how it went so far: \"waiting\" (for the user), \"running\", or its result. Follow an \
unfinished run with get_workflow_run; never start the same workflow again to wait for it.",
        writes: true,
        destructive: true,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "workflow": { "type": "string", "description": "Workflow name or id, from list_workflows" },
                    "inputs": {
                        "type": "object",
                        "description": "Answers to the workflow's inputs, by name (see list_workflows). Missing ones use their default.",
                        "additionalProperties": { "type": "string" }
                    },
                    "test_run": { "type": "boolean", "description": "Say what it would do, change nothing. Default false." },
                    "wait_seconds": { "type": "integer", "minimum": 0, "maximum": super::workflows::WAIT_MAX, "description": "Default 30" }
                },
                "required": ["workflow"],
                "additionalProperties": false
            })
        },
    },
    Tool {
        name: "stop_workflow_run",
        title: "Stop a workflow run",
        description: "Stop a workflow run you started with run_workflow, or withdraw it while it waits for the user's \
approval. Steps already done are not undone.",
        writes: true,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": { "run_id": { "type": "string" } },
                "required": ["run_id"],
                "additionalProperties": false
            })
        },
    },
    Tool {
        name: "get_workflow_run",
        title: "How a workflow run went",
        description: "The status, steps and log of a workflow run: by run_id (from run_workflow), or the latest run of \
a workflow. With wait_seconds, waits for a run that is still going on to finish.",
        writes: false,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "run_id": { "type": "string" },
                    "workflow": { "type": "string", "description": "Workflow name or id: its latest run" },
                    "wait_seconds": { "type": "integer", "minimum": 0, "maximum": super::workflows::WAIT_MAX, "description": "Default 0" }
                },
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

/// What a change needs to ask the user and keep an undo copy, taken before
/// the connection is borrowed.
struct Ctx {
    data_dir: std::path::PathBuf,
    client: String,
    session: String,
    profile: ConnectionProfile,
    access: Access,
    root: Option<String>,
}

impl Ctx {
    /// A remote path the agent gave, kept inside the connection's folder.
    fn path(&self, given: &str) -> Result<String, String> {
        match &self.root {
            Some(root) => policy::scoped_path(root, Some(given)),
            None => Ok(given.to_string()),
        }
    }

    /// Where to start when the agent gave no path.
    async fn start(&self, given: Option<&str>, remote: &dyn TransferProvider) -> Result<String, String> {
        match (given, &self.root) {
            (Some(p), _) => self.path(p),
            (None, Some(root)) => Ok(root.clone()),
            (None, None) => remote.resolve_path(".").await.map_err(|e| e.to_string()),
        }
    }

    /// On "ask me" connections, wait for the user to allow the change.
    async fn approve(&self, tool: &str, target: &str) -> Result<(), String> {
        if self.access != Access::Ask {
            return Ok(());
        }
        let request = broker::Request::Approve {
            client: self.client.clone(),
            session: self.session.clone(),
            connection_id: self.profile.id.clone(),
            connection: self.profile.name.clone(),
            tool: tool.to_string(),
            target: target.to_string(),
        };
        match broker::ask(&self.data_dir, request).await {
            Ok(r) if r.ok => Ok(()),
            Ok(r) => Err(r.error.unwrap_or_else(|| "The user did not allow this change".into())),
            Err(e) => Err(format!("Changes on '{}' need the user's approval in FilePilot. {}", self.profile.name, e)),
        }
    }

    /// The root folder itself, the login folder and "/" are never deleted
    /// or renamed by agents.
    async fn guard_top(&self, path: &str, remote: &dyn TransferProvider) -> Result<(), String> {
        let p = policy::normalize_remote(path);
        let home = remote.resolve_path(".").await.map(|h| policy::normalize_remote(&h)).unwrap_or_default();
        let top = p == "/" || p == "." || path.trim() == "~" || p == home || self.root.as_deref() == Some(p.as_str());
        if top {
            Err("Deleting, moving or renaming the root, login or connection folder is not allowed".into())
        } else {
            Ok(())
        }
    }
}

impl Server {
    /// Run a tool; the text for the agent, or an error to show it.
    pub(super) async fn run_tool(&mut self, name: &str, args: &Value) -> Result<String, String> {
        let policy = Policy::load(&self.pool).await;
        let mut log = Activity {
            time: chrono::Utc::now().to_rfc3339(),
            client: self.client_name(),
            tool: name.to_string(),
            connection: None,
            target: None,
            ok: false,
            detail: None,
            id: None,
            connection_id: None,
            undo: None,
            undone: false,
        };
        let result = if !policy.enabled {
            Err("AI agent access is turned off in FilePilot. The user can turn it on in FilePilot under Settings → AI agents.".to_string())
        } else {
            self.dispatch(name, args, &policy, &mut log).await
        };
        log.ok = result.is_ok();
        if let Err(e) = &result {
            log.detail = Some(e.chars().take(300).collect());
            log.undo = None;
        }
        policy::record(&policy::activity_file_in(&self.data_dir), &log);
        result
    }

    async fn dispatch(&mut self, name: &str, args: &Value, policy: &Policy, log: &mut Activity) -> Result<String, String> {
        match name {
            "list_connections" => return self.list_connections(policy).await,
            "list_workflows" => return self.list_workflows(policy).await,
            "run_workflow" => return self.run_workflow(args, policy, log).await,
            "get_workflow_run" => return self.get_workflow_run(args, policy, log).await,
            "stop_workflow_run" => return self.stop_workflow_run(args, log).await,
            _ => {}
        }
        let tool = TOOLS.iter().find(|t| t.name == name).ok_or("Unknown tool")?;
        let profile = crate::saved::find_profile(&self.pool, arg(args, "connection")?)
            .await
            .map_err(|e| e.to_string())?;
        log.connection = Some(profile.name.clone());
        log.connection_id = Some(profile.id.clone());
        let access = check_access(&profile, policy, tool.writes)?;
        let ctx = Ctx {
            data_dir: self.data_dir.clone(),
            client: self.client_name(),
            session: self.session.clone(),
            root: policy.root_for(&profile),
            profile: profile.clone(),
            access,
        };
        if tool.writes {
            log.id = Some(uuid::Uuid::new_v4().to_string());
        }
        let folders = policy.folders.clone();
        let remote = self.provider(&profile).await?;
        let result = run(name, args, &ctx, &folders, remote, log).await;
        if result.is_err() {
            // Nothing changed: drop the undo copy taken for it.
            if let Some(id) = &log.id {
                let _ = std::fs::remove_dir_all(undo::undo_root(&ctx.data_dir).join(id));
            }
        }
        result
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
                    "access": match access {
                        Access::Write => "read & write",
                        Access::Ask => "read; changes need the user's approval in FilePilot",
                        _ => "read only",
                    },
                });
                if let Some(root) = policy.root_for(p) {
                    c["folder"] = json!(root);
                    c["note"] = json!("Only paths inside this folder can be used; relative paths start here");
                }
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

    async fn list_workflows(&self, policy: &Policy) -> Result<String, String> {
        let all = workflows::load(&self.pool).await;
        let runs = workflows::load_runs(&self.pool).await;
        let usable: Vec<Value> = all
            .iter()
            .filter(|w| w.access(policy) != RunAccess::None)
            .map(|w| workflows::describe(w, policy, runs.get(&w.id).and_then(|l| l.first())))
            .collect();
        if usable.is_empty() {
            return Ok(format!(
                "No workflows are available to agents{}. The user can choose which ones in FilePilot under Settings → AI agents.",
                if all.is_empty() { " (none are saved in FilePilot yet)" } else { "" }
            ));
        }
        Ok(serde_json::to_string_pretty(&json!({ "workflows": usable })).unwrap_or_default())
    }

    async fn run_workflow(&self, args: &Value, policy: &Policy, log: &mut Activity) -> Result<String, String> {
        let all = workflows::load(&self.pool).await;
        let wf = workflows::find(&all, policy, arg(args, "workflow")?)?;
        let test_run = args.get("test_run").and_then(Value::as_bool).unwrap_or(false);
        log.target = Some(format!("{}{}", wf.name, if test_run { " (test run)" } else { "" }));
        let inputs = workflows::answers(wf, args.get("inputs"))?;
        let wait = opt_u64(args, "wait_seconds").unwrap_or(workflows::WAIT_DEFAULT).min(workflows::WAIT_MAX);
        let run_id = workflows::new_run_id();
        let request = broker::Request::RunWorkflow {
            client: self.client_name(),
            session: self.session.clone(),
            run_id,
            workflow_id: wf.id.clone(),
            workflow: wf.name.clone(),
            inputs,
            test_run,
            wait_seconds: wait,
        };
        // The app answers after `wait` even when the user has not.
        let within = std::time::Duration::from_secs(wait + 30);
        let reply = broker::ask_within(&self.data_dir, request, within)
            .await
            .map_err(|e| format!("Workflows run in the FilePilot app. {}", e))?;
        let text = reply_text(reply)?;
        if let Ok(run) = serde_json::from_str::<Value>(&text) {
            log.detail = run.get("message").and_then(Value::as_str).map(str::to_string);
            if matches!(run.get("status").and_then(Value::as_str), Some("failed")) {
                return Err(text);
            }
        }
        Ok(text)
    }

    async fn get_workflow_run(&self, args: &Value, policy: &Policy, log: &mut Activity) -> Result<String, String> {
        let run_id = opt_arg(args, "run_id").map(str::to_string);
        let workflow_id = match opt_arg(args, "workflow") {
            Some(w) => {
                let all = workflows::load(&self.pool).await;
                let wf = workflows::find(&all, policy, w)?;
                log.target = Some(wf.name.clone());
                Some(wf.id.clone())
            }
            None => None,
        };
        if run_id.is_none() && workflow_id.is_none() {
            return Err("Give run_id (from run_workflow) or workflow".into());
        }
        if let Some(id) = &run_id {
            log.target = Some(id.clone());
        }
        let wait = opt_u64(args, "wait_seconds").unwrap_or(0).min(workflows::WAIT_MAX);
        let request = broker::Request::WorkflowRun {
            client: self.client_name(),
            session: self.session.clone(),
            run_id: run_id.clone(),
            workflow_id: workflow_id.clone(),
            wait_seconds: wait,
        };
        // The app may wait for the user, then for the window: a little more.
        match broker::ask_within(&self.data_dir, request, std::time::Duration::from_secs(wait + 45)).await {
            Ok(reply) => reply_text(reply),
            // FilePilot is closed: finished runs are in its database.
            Err(e) if e == broker::NOT_RUNNING => {
                let runs = workflows::load_runs(&self.pool).await;
                let run = workflows::find_run(&runs, run_id.as_deref(), workflow_id.as_deref())
                    .ok_or_else(|| format!("No such run. {}", broker::NOT_RUNNING))?;
                let owner = run.get("workflowId").and_then(Value::as_str).unwrap_or_default();
                let all = workflows::load(&self.pool).await;
                if !all.iter().any(|w| w.id == owner && w.access(policy) != RunAccess::None) {
                    return Err("That run is of a workflow agents may not use".into());
                }
                Ok(serde_json::to_string_pretty(&workflows::describe_run(run)).unwrap_or_default())
            }
            Err(e) => Err(e),
        }
    }

    async fn stop_workflow_run(&self, args: &Value, log: &mut Activity) -> Result<String, String> {
        let run_id = arg(args, "run_id")?.to_string();
        log.target = Some(run_id.clone());
        let request = broker::Request::StopWorkflowRun {
            client: self.client_name(),
            session: self.session.clone(),
            run_id,
        };
        let reply = broker::ask_within(&self.data_dir, request, std::time::Duration::from_secs(60))
            .await
            .map_err(|e| format!("Workflows run in the FilePilot app. {}", e))?;
        let text = reply_text(reply)?;
        if let Ok(run) = serde_json::from_str::<Value>(&text) {
            log.detail = run.get("message").and_then(Value::as_str).map(str::to_string);
        }
        Ok(text)
    }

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

/// The app's answer about a workflow: the run (JSON), or why not.
fn reply_text(reply: broker::Reply) -> Result<String, String> {
    if !reply.ok {
        return Err(reply.error.unwrap_or_else(|| "FilePilot refused".into()));
    }
    let value = reply.value.unwrap_or_default();
    // Pretty, for people reading along in the agent app.
    Ok(serde_json::from_str::<Value>(&value)
        .ok()
        .and_then(|v| serde_json::to_string_pretty(&v).ok())
        .unwrap_or(value))
}

/// Whether an agent may use `profile` this way; its access when it may.
fn check_access(profile: &ConnectionProfile, policy: &Policy, writes: bool) -> Result<Access, String> {
    let access = policy.access_for(profile);
    match access {
        Access::None => Err(format!(
            "Agents may not use '{}'. The user can allow it in FilePilot under Settings → AI agents.",
            profile.name
        )),
        Access::Read if writes => Err(if policy::is_production(profile) {
            format!("'{}' is marked as production in FilePilot, so agents can only read it.", profile.name)
        } else {
            format!(
                "Agents may only read '{}'. The user can allow changes in FilePilot under Settings → AI agents.",
                profile.name
            )
        }),
        a => Ok(a),
    }
}

/// Keep an undo copy of `path` if it exists. `Some(is_dir)` when it existed.
async fn keep_copy(remote: &dyn TransferProvider, path: &str, ctx: &Ctx, id: &str) -> Result<Option<bool>, String> {
    match remote.stat(path).await {
        Ok(_) => undo::back_up(remote, path, &ctx.data_dir, id).await.map(Some),
        Err(_) => {
            undo::prepare(&ctx.data_dir, id)?;
            Ok(None)
        }
    }
}

async fn run(
    name: &str,
    args: &Value,
    ctx: &Ctx,
    folders: &[PathBuf],
    remote: &dyn TransferProvider,
    log: &mut Activity,
) -> Result<String, String> {
    let err = |e: crate::provider::ProviderError| e.to_string();
    let id = log.id.clone().unwrap_or_default();

    match name {
        "list_directory" => {
            let path = ctx.start(opt_arg(args, "path"), remote).await?;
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
            let path = ctx.path(arg(args, "path")?)?;
            log.target = Some(path.clone());
            let e = remote.stat(&path).await.map_err(err)?;
            Ok(serde_json::to_string_pretty(&json!({
                "path": if e.path.is_empty() { path.clone() } else { e.path.clone() },
                "type": match e.entry_type { EntryType::Directory => "folder", EntryType::Symlink => "link", _ => "file" },
                "size_bytes": e.size,
                "modified": e.modified.map(|d| d.to_rfc3339()),
                "permissions": e.permissions,
                "owner": e.owner,
            }))
            .unwrap_or_default())
        }
        "read_text_file" => {
            let path = ctx.path(arg(args, "path")?)?;
            log.target = Some(path.clone());
            let limit = opt_u64(args, "max_bytes").unwrap_or(READ_DEFAULT).clamp(1, READ_MAX);
            let size = remote
                .stat(&path)
                .await
                .ok()
                .and_then(|e| (e.entry_type != EntryType::Directory).then_some(e.size).flatten());
            let stream = remote.read_file(&path, 0).await.map_err(err)?;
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
            let start = ctx.start(opt_arg(args, "path"), remote).await?;
            log.target = Some(format!("{} in {}", pattern, start));
            let max_depth = opt_u64(args, "max_depth").unwrap_or(5).clamp(1, 10) as usize;
            let matcher = ExcludeSet::new(&[pattern]);
            let mut queue = VecDeque::from([(start.clone(), 1usize)]);
            let mut found = Vec::new();
            let mut visited = 0usize;
            let mut skipped = 0usize;
            let mut stopped = false;
            while let Some((dir, depth)) = queue.pop_front() {
                if visited >= FIND_FOLDERS_MAX || found.len() >= FIND_RESULTS_MAX {
                    stopped = true;
                    break;
                }
                visited += 1;
                let entries = match remote.list_dir(&dir).await {
                    Ok(e) => e,
                    Err(e) if dir == start => return Err(e.to_string()),
                    Err(_) => {
                        skipped += 1;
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
                format!("Nothing named {} in {} ({} folders searched)", pattern, start, visited)
            } else {
                format!("{} match{}:\n{}", found.len(), if found.len() == 1 { "" } else { "es" }, found.join("\n"))
            };
            if stopped || !queue.is_empty() {
                out.push_str("\n[Search stopped early; search a smaller folder for the rest]");
            }
            if skipped > 0 {
                out.push_str(&format!("\n[{} folder(s) could not be opened]", skipped));
            }
            Ok(out)
        }
        "download" => {
            let remote_path = ctx.path(arg(args, "remote_path")?)?;
            log.target = Some(remote_path.clone());
            let entry = remote.stat(&remote_path).await.map_err(err)?;
            let mut target = plain(policy::local_target(arg(args, "local_path")?, folders)?);
            if target.is_dir() {
                let name = base_name(&remote_path).ok_or("Name a file or folder to download, not the root")?;
                target = target.join(name);
            }
            let is_dir = entry.entry_type == EntryType::Directory;
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("Creating {}: {}", shown(parent), e))?;
            }
            let target_s = target.to_string_lossy().to_string();
            undo::transfer(remote, &LocalProvider::new(), &remote_path, &target_s, is_dir).await?;
            log.detail = Some(format!("to {}", shown(&target)));
            Ok(format!("Downloaded {} to {}", remote_path, shown(&target)))
        }
        "upload" => {
            let source = plain(policy::local_source(arg(args, "local_path")?, folders)?);
            let remote_path = ctx.path(arg(args, "remote_path")?)?;
            let name = source
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .ok_or("Name a file or folder to upload")?;
            let target = if arg(args, "remote_path")?.ends_with('/') {
                join_remote(&remote_path, &name)
            } else {
                match remote.stat(&remote_path).await {
                    Ok(e) if e.entry_type == EntryType::Directory => join_remote(&remote_path, &name),
                    _ => remote_path,
                }
            };
            let target = ctx.path(&target)?;
            log.target = Some(target.clone());
            ctx.approve("upload", &format!("{} → {}", shown(&source), target)).await?;
            let before = keep_copy(remote, &target, ctx, &id).await?;
            let source_s = source.to_string_lossy().to_string();
            undo::transfer(&LocalProvider::new(), remote, &source_s, &target, source.is_dir()).await?;
            log.undo = Some(match before {
                Some(is_dir) => UndoPlan::Restore { path: target.clone(), is_dir },
                None => UndoPlan::Remove { path: target.clone(), is_dir: source.is_dir() },
            });
            Ok(format!("Uploaded {} to {}", shown(&source), target))
        }
        "write_text_file" => {
            let path = ctx.path(arg(args, "path")?)?;
            log.target = Some(path.clone());
            let content = args.get("content").and_then(Value::as_str).ok_or("'content' is required")?;
            if content.len() > WRITE_MAX {
                return Err(format!("Content is larger than {}; upload a file instead", human_size(WRITE_MAX as u64)));
            }
            if let Ok(e) = remote.stat(&path).await {
                if e.entry_type == EntryType::Directory {
                    return Err(format!("{} is a folder", path));
                }
            }
            ctx.approve("write_text_file", &format!("{} ({})", path, human_size(content.len() as u64))).await?;
            let before = keep_copy(remote, &path, ctx, &id).await?;
            let bytes = content.as_bytes();
            let mut w = remote.write_file(&path, 0, Some(bytes.len() as u64)).await.map_err(err)?;
            w.write_all(bytes).await.map_err(|e| e.to_string())?;
            w.shutdown().await.map_err(|e| e.to_string())?;
            log.detail = Some(human_size(bytes.len() as u64));
            log.undo = Some(match before {
                Some(_) => UndoPlan::Restore { path: path.clone(), is_dir: false },
                None => UndoPlan::Remove { path: path.clone(), is_dir: false },
            });
            Ok(format!("Wrote {} to {}", human_size(bytes.len() as u64), path))
        }
        "create_folder" => {
            let path = ctx.path(arg(args, "path")?)?;
            log.target = Some(path.clone());
            if remote.stat(&path).await.is_ok() {
                return Ok(format!("{} already exists", path));
            }
            ctx.approve("create_folder", &path).await?;
            undo::prepare(&ctx.data_dir, &id)?;
            remote.mkdir(&path, true).await.map_err(err)?;
            log.undo = Some(UndoPlan::Remove { path: path.clone(), is_dir: true });
            Ok(format!("Created {}", path))
        }
        "rename" => {
            let from = ctx.path(arg(args, "from")?)?;
            let to = ctx.path(arg(args, "to")?)?;
            log.target = Some(format!("{} → {}", from, to));
            ctx.guard_top(&from, remote).await?;
            remote.stat(&from).await.map_err(err)?;
            ctx.approve("rename", &format!("{} → {}", from, to)).await?;
            let replaced = keep_copy(remote, &to, ctx, &id).await?.is_some();
            remote.rename(&from, &to).await.map_err(err)?;
            log.undo = Some(UndoPlan::RenameBack { current: to.clone(), original: from.clone(), replaced });
            Ok(format!("Renamed {} to {}", from, to))
        }
        "delete" => {
            let path = ctx.path(arg(args, "path")?)?;
            log.target = Some(path.clone());
            ctx.guard_top(&path, remote).await?;
            let entry = remote.stat(&path).await.map_err(err)?;
            let is_dir = entry.entry_type == EntryType::Directory;
            let recursive = args.get("recursive").and_then(Value::as_bool).unwrap_or(false);
            if is_dir && !recursive && !remote.list_dir(&path).await.map_err(err)?.is_empty() {
                return Err(format!("{} is a folder with content; delete it with recursive: true", path));
            }
            ctx.approve("delete", &path).await?;
            undo::back_up(remote, &path, &ctx.data_dir, &id).await?;
            if is_dir {
                remote.rmdir(&path, recursive).await.map_err(err)?;
            } else {
                remote.delete_file(&path).await.map_err(err)?;
            }
            log.undo = Some(UndoPlan::Restore { path: path.clone(), is_dir });
            Ok(format!("Deleted {}", path))
        }
        _ => Err("Unknown tool".into()),
    }
}
