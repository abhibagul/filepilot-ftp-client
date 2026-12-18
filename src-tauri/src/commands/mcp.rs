//! Settings → AI agents: connecting agent apps to FilePilot's MCP server and
//! showing what agents did. The server itself is `filepilot_core::mcp`; it
//! runs as `FilePilot mcp` (this program, started by the agent).

use filepilot_core::mcp::policy::{self, Activity};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::PathBuf;

/// How agents start the server.
#[derive(Serialize)]
pub struct McpCommand {
    pub program: String,
    pub args: Vec<String>,
}

/// The program agents start. On Windows a copy of FilePilot (see
/// [`server_copy`]); elsewhere FilePilot itself.
fn server_program() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        Ok(server_copy::path())
    }
    #[cfg(not(windows))]
    {
        // An AppImage runs from a temporary mount; agents must start the file itself.
        std::env::var_os("APPIMAGE")
            .map(PathBuf::from)
            .or_else(|| std::env::current_exe().ok())
            .ok_or_else(|| "Could not find FilePilot's own program file".to_string())
    }
}

fn display_path(path: &std::path::Path) -> String {
    let text = path.to_string_lossy().to_string();
    text.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(text)
}

fn server_command() -> Result<McpCommand, String> {
    #[cfg(windows)]
    server_copy::ensure()?;
    Ok(McpCommand {
        program: display_path(&server_program()?),
        args: vec!["mcp".into()],
    })
}

/// Agents run a copy of FilePilot on Windows, kept in FilePilot's data folder.
///
/// Windows cannot replace a program file while it runs, and agent apps keep
/// their MCP servers running for as long as they are open. Started from
/// FilePilot's own file, they would make updates (and rebuilds) fail with
/// "Access is denied". The copy is refreshed when FilePilot starts; a copy in
/// use is renamed out of the way (Windows allows that) and removed later.
#[cfg(windows)]
pub mod server_copy {
    use std::path::{Path, PathBuf};

    const NAME: &str = "FilePilot-mcp.exe";
    const OLD: &str = "FilePilot-mcp.old-";

    fn dir() -> PathBuf {
        filepilot_core::mcp::policy::data_dir().join("mcp-server")
    }

    pub fn path() -> PathBuf {
        dir().join(NAME)
    }

    /// Same size and time: copying keeps the file's modified time.
    fn same(a: &Path, b: &Path) -> bool {
        match (std::fs::metadata(a), std::fs::metadata(b)) {
            (Ok(a), Ok(b)) => a.len() == b.len() && a.modified().ok() == b.modified().ok(),
            _ => false,
        }
    }

    /// Copies that were in use earlier, and half-written ones.
    fn clean_up(dir: &Path) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with(OLD) || name.ends_with(".tmp") {
                // Still running: try again next time.
                let _ = std::fs::remove_file(e.path());
            }
        }
    }

    /// Make the copy match this FilePilot.
    pub fn ensure() -> Result<PathBuf, String> {
        let exe = std::env::current_exe().map_err(|e| format!("Finding FilePilot's program file: {}", e))?;
        let dir = dir();
        let target = dir.join(NAME);
        clean_up(&dir);
        if same(&exe, &target) {
            return Ok(target);
        }
        std::fs::create_dir_all(&dir).map_err(|e| format!("Creating {}: {}", dir.display(), e))?;
        let tmp = dir.join(format!("{}.tmp", uuid::Uuid::new_v4()));
        std::fs::copy(&exe, &tmp).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            format!("Copying FilePilot for agents to {}: {}", dir.display(), e)
        })?;
        if std::fs::rename(&tmp, &target).is_err() {
            // An agent is running the old copy: move it aside, it keeps running.
            let old = dir.join(format!("{}{}.exe", OLD, uuid::Uuid::new_v4()));
            let moved = std::fs::rename(&target, &old).and_then(|_| std::fs::rename(&tmp, &target));
            if let Err(e) = moved {
                let _ = std::fs::remove_file(&tmp);
                return Err(format!("Updating FilePilot's copy for agents: {}", e));
            }
        }
        tracing::info!("Updated FilePilot's copy for agents at {}", target.display());
        Ok(target)
    }

    /// At startup: refresh the copy if agents use one (it's not made until
    /// FilePilot is added to an agent app).
    pub fn refresh() {
        if path().exists() {
            if let Err(e) = ensure() {
                tracing::warn!("{}", e);
            }
        }
    }
}

#[tauri::command]
pub async fn mcp_server_command() -> Result<McpCommand, String> {
    // Copying FilePilot for agents takes a moment.
    tokio::task::spawn_blocking(server_command).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn mcp_activity(limit: Option<usize>) -> Vec<Activity> {
    policy::recent(limit.unwrap_or(200).min(2000))
}

#[tauri::command]
pub fn mcp_clear_activity() -> Result<(), String> {
    policy::clear_activity().map_err(|e| e.to_string())
}

// ── Agent apps ──────────────────────────────────────────────────────────

/// Claude Desktop's settings file. The Microsoft Store version keeps it in
/// its package folder.
fn claude_desktop_config() -> Option<PathBuf> {
    #[cfg(windows)]
    if let Some(local) = dirs::data_local_dir() {
        if let Ok(entries) = std::fs::read_dir(local.join("Packages")) {
            for e in entries.flatten() {
                if e.file_name().to_string_lossy().starts_with("Claude_") {
                    let dir = e.path().join("LocalCache").join("Roaming").join("Claude");
                    if dir.is_dir() {
                        return Some(dir.join("claude_desktop_config.json"));
                    }
                }
            }
        }
    }
    dirs::config_dir().map(|d| d.join("Claude").join("claude_desktop_config.json"))
}

fn cursor_config() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".cursor").join("mcp.json"))
}

fn config_file(client: &str) -> Result<PathBuf, String> {
    match client {
        "claude_desktop" => claude_desktop_config(),
        "cursor" => cursor_config(),
        _ => None,
    }
    .ok_or_else(|| "Unknown app".to_string())
}

fn read_json(path: &PathBuf) -> Result<Value, String> {
    match std::fs::read_to_string(path) {
        Ok(text) if text.trim().is_empty() => Ok(json!({})),
        Ok(text) => serde_json::from_str(&text)
            .map_err(|e| format!("{} is not valid JSON ({}); fix or remove it first", path.display(), e)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(format!("Reading {}: {}", path.display(), e)),
    }
}

#[derive(Serialize)]
pub struct AgentApp {
    pub id: String,
    /// Whether the app looks installed.
    pub installed: bool,
    /// Whether FilePilot is already in its settings (`None`: unknown).
    pub added: Option<bool>,
    /// Added, but starting another FilePilot program than this one would.
    pub outdated: bool,
    pub config_path: Option<String>,
}

/// The command an agent app's settings give for FilePilot.
fn registered_program(config: &Value) -> Option<String> {
    config.get("mcpServers")?.get("filepilot")?.get("command")?.as_str().map(str::to_string)
}

fn is_outdated(registered: Option<&str>) -> bool {
    let (Some(registered), Ok(expected)) = (registered, server_program()) else { return false };
    let expected = display_path(&expected);
    if cfg!(windows) {
        !registered.eq_ignore_ascii_case(&expected)
    } else {
        registered != expected
    }
}

/// Claude Code's `claude` command. Its installers put it in folders that are
/// often not on PATH (and apps started from the Dock on macOS get a minimal
/// PATH), so the usual places are checked too.
fn find_claude() -> Option<PathBuf> {
    if let Some(p) = which("claude") {
        return Some(p);
    }
    let home = dirs::home_dir()?;
    let mut candidates = vec![];
    if cfg!(windows) {
        candidates.push(home.join(".local").join("bin").join("claude.exe"));
        candidates.push(home.join(".claude").join("local").join("claude.exe"));
        candidates.push(home.join(".claude").join("local").join("claude.cmd"));
        if let Some(roaming) = dirs::config_dir() {
            candidates.push(roaming.join("npm").join("claude.cmd"));
        }
    } else {
        candidates.push(home.join(".local").join("bin").join("claude"));
        candidates.push(home.join(".claude").join("local").join("claude"));
        candidates.push(home.join(".npm-global").join("bin").join("claude"));
        candidates.push(PathBuf::from("/opt/homebrew/bin/claude"));
        candidates.push(PathBuf::from("/usr/local/bin/claude"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// A program on PATH (with Windows' executable extensions).
fn which(name: &str) -> Option<PathBuf> {
    let exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".EXE;.CMD;.BAT".into())
            .split(';')
            .map(|e| e.to_ascii_lowercase())
            .collect()
    } else {
        vec![String::new()]
    };
    std::env::split_paths(&std::env::var_os("PATH")?).find_map(|dir| {
        exts.iter().map(|ext| dir.join(format!("{}{}", name, ext))).find(|p| p.is_file())
    })
}

#[tauri::command]
pub fn mcp_agent_apps() -> Vec<AgentApp> {
    let claude_code = dirs::home_dir().and_then(|h| read_json(&h.join(".claude.json")).ok());
    let mut apps = vec![AgentApp {
        id: "claude_code".into(),
        installed: find_claude().is_some(),
        added: claude_code.as_ref().map(|v| v.get("mcpServers").and_then(|s| s.get("filepilot")).is_some()),
        outdated: is_outdated(claude_code.as_ref().and_then(registered_program).as_deref()),
        config_path: None,
    }];
    for (id, path) in [("claude_desktop", claude_desktop_config()), ("cursor", cursor_config())] {
        let installed = path.as_ref().and_then(|p| p.parent()).map(|d| d.is_dir()).unwrap_or(false);
        let config = path.as_ref().and_then(|p| read_json(p).ok());
        let added = config.as_ref().map(|v| v.get("mcpServers").and_then(|s| s.get("filepilot")).is_some());
        apps.push(AgentApp {
            id: id.into(),
            installed,
            added,
            outdated: is_outdated(config.as_ref().and_then(registered_program).as_deref()),
            config_path: path.map(|p| p.to_string_lossy().to_string()),
        });
    }
    apps
}

/// Add FilePilot to an agent app's MCP servers. Returns what was done.
#[tauri::command]
pub async fn mcp_add_to_app(client: String) -> Result<String, String> {
    let cmd = tokio::task::spawn_blocking(server_command).await.map_err(|e| e.to_string())??;
    if client == "claude_code" {
        return tokio::task::spawn_blocking(move || add_to_claude_code(&cmd))
            .await
            .map_err(|e| e.to_string())?;
    }
    let path = config_file(&client)?;
    let mut config = read_json(&path)?;
    if !config.is_object() {
        return Err(format!("{} does not hold a JSON object", path.display()));
    }
    if path.exists() {
        let backup = path.with_extension("json.filepilot-backup");
        std::fs::copy(&path, &backup).map_err(|e| format!("Backing up {}: {}", path.display(), e))?;
    } else if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let servers = config
        .as_object_mut()
        .unwrap()
        .entry("mcpServers")
        .or_insert_with(|| json!({}));
    if !servers.is_object() {
        *servers = json!({});
    }
    servers["filepilot"] = json!({ "command": cmd.program, "args": cmd.args });
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    std::fs::write(&path, text + "\n").map_err(|e| format!("Writing {}: {}", path.display(), e))?;
    let restart = if client == "claude_desktop" { "Quit and reopen Claude Desktop" } else { "Reload Cursor" };
    Ok(format!("Added to {}. {} to use it.", path.display(), restart))
}

#[tauri::command]
pub fn mcp_remove_from_app(client: String) -> Result<(), String> {
    if client == "claude_code" {
        let out = claude_command(&["mcp", "remove", "--scope", "user", "filepilot"])?;
        return if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        };
    }
    let path = config_file(&client)?;
    let mut config = read_json(&path)?;
    if let Some(servers) = config.get_mut("mcpServers").and_then(Value::as_object_mut) {
        if servers.remove("filepilot").is_some() {
            let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
            std::fs::write(&path, text + "\n").map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn claude_command(args: &[&str]) -> Result<std::process::Output, String> {
    use std::process::Stdio;
    let program = find_claude().ok_or(
        "Claude Code's `claude` command was not found. Install Claude Code, or add FilePilot yourself with the command under Other apps.",
    )?;
    let mut command = std::process::Command::new(&program);
    command
        .args(args)
        // Nothing to answer: never wait for input.
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|e| format!("Running {}: {}", program.display(), e))?;
    // Its output is a line or two, so the pipes cannot fill up while waiting.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(100)),
            Ok(None) => {
                let _ = child.kill();
                return Err("Claude Code did not answer within a minute".into());
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    child.wait_with_output().map_err(|e| e.to_string())
}

fn add_to_claude_code(cmd: &McpCommand) -> Result<String, String> {
    // Replace an earlier entry (for example one pointing at an older copy).
    let _ = claude_command(&["mcp", "remove", "--scope", "user", "filepilot"]);
    let mut args = vec!["mcp", "add", "--scope", "user", "filepilot", "--", cmd.program.as_str()];
    args.extend(cmd.args.iter().map(String::as_str));
    let out = claude_command(&args)?;
    if out.status.success() {
        Ok("Added to Claude Code for all your projects. Start a new Claude Code session to use it.".into())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        let msg = if err.trim().is_empty() { String::from_utf8_lossy(&out.stdout).to_string() } else { err.to_string() };
        Err(format!("Claude Code said: {}", msg.trim()))
    }
}

/// Choose a local folder agents may use.
#[tauri::command]
pub async fn mcp_pick_folder() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_title("Choose a folder AI agents may use")
        .pick_folder()
        .await
        .map(|f| f.path().to_string_lossy().to_string())
}

/// The user's answer to an agent's question ("once", "session" or "deny").
#[tauri::command]
pub async fn mcp_answer(
    broker: tauri::State<'_, std::sync::Arc<crate::mcp_broker::Broker>>,
    id: String,
    answer: String,
) -> Result<bool, String> {
    use crate::mcp_broker::Answer;
    let answer = match answer.as_str() {
        "once" => Answer::Once,
        "session" => Answer::Session,
        _ => Answer::Deny,
    };
    Ok(broker.answer(&id, answer).await)
}

/// The window's answer to a workflow request from an agent (see
/// src/lib/workflows/agentBridge.ts).
#[tauri::command]
pub async fn mcp_workflow_reply(
    broker: tauri::State<'_, std::sync::Arc<crate::mcp_broker::Broker>>,
    id: String,
    reply: Value,
) -> Result<bool, String> {
    Ok(broker.window_reply(&id, reply).await)
}

/// Reverse a change an agent made.
#[tauri::command]
pub async fn mcp_undo(state: tauri::State<'_, crate::state::AppState>, id: String) -> Result<String, String> {
    use filepilot_core::mcp::undo;
    use filepilot_core::saved::{self, Secrets};
    let dir = policy::data_dir();
    let entry = policy::find_in(&dir, &id).ok_or("This change is no longer in the activity list")?;
    let plan = entry.undo.clone().ok_or("This change cannot be undone")?;
    let profile_id = entry.connection_id.clone().ok_or("This change cannot be undone")?;
    let pool = state.db.read().await.clone().ok_or("FilePilot is still starting")?;
    let profile = saved::find_profile(&pool, &profile_id)
        .await
        .map_err(|_| "The connection of this change was deleted".to_string())?;

    // Passwords protected by the master password: use the unlocked one.
    let master = state.master_password.read().await.clone();
    let ask: saved::AskMaster = Box::new(move || {
        master
            .clone()
            .ok_or_else(|| anyhow::anyhow!("FilePilot is locked: unlock it, then undo again"))
    });
    let secrets = Secrets::new(pool.clone(), Some(ask));
    let mut remote = saved::connect_with(&pool, &secrets, &profile, false)
        .await
        .map_err(|e| format!("{:#}", e))?;
    let result = undo::run(remote.as_ref(), &plan, &dir, &id).await;
    let _ = remote.disconnect().await;
    result?;

    policy::record(
        &policy::activity_file(),
        &Activity {
            time: chrono::Utc::now().to_rfc3339(),
            client: "You, in FilePilot".into(),
            tool: "undo".into(),
            connection: Some(profile.name.clone()),
            target: Some(plan.describe()),
            ok: true,
            detail: None,
            id: None,
            connection_id: Some(profile.id.clone()),
            undo: None,
            undone: false,
        },
    );
    Ok(plan.describe())
}
