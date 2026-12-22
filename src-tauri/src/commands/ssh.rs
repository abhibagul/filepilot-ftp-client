//! Commands on a server over SSH (the SSH tab's command mode, remote search,
//! workflows and plugins), on the same SSH library (russh) and connection
//! settings as the file browser: same key formats, algorithms, host-key
//! checks, jump hosts and proxies. One connection per server (user@host:port)
//! is kept for them. (They used libssh2, which failed on some servers.)

use crate::AppState;
use filepilot_core::provider::sftp::SftpProvider;
use filepilot_core::provider::{ConnectionConfig, ExecOutput, Protocol, TransferProvider};
use serde::Deserialize;
use std::sync::Arc;
use tauri::State;
use tokio::sync::Mutex;

#[derive(Deserialize, Clone)]
pub struct SshCredentials {
    pub host: String,
    pub port: Option<u16>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub options: Option<std::collections::HashMap<String, String>>,
    #[serde(default, alias = "profileId")]
    pub profile_id: Option<String>,
}

/// Never the password or option values (passphrases) in a log.
impl std::fmt::Debug for SshCredentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SshCredentials")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "…"))
            .field("options", &self.options.as_ref().map(|o| o.keys().collect::<Vec<_>>()))
            .field("profile_id", &self.profile_id)
            .finish()
    }
}

impl SshCredentials {
    fn username(&self) -> &str {
        self.username.as_deref().filter(|u| !u.is_empty()).unwrap_or("root")
    }

    fn port(&self) -> u16 {
        self.port.filter(|p| *p != 0).unwrap_or(22)
    }

    /// Cache key for the shared command connection.
    fn session_key(&self) -> String {
        session_key(self.username(), self.host.trim(), self.port())
    }
}

fn session_key(username: &str, host: &str, port: u16) -> String {
    format!("{}@{}:{}", username, host, port)
}

#[derive(Debug, serde::Serialize)]
pub struct SshTerminalResult {
    pub output: String,
    pub new_dir: String,
}

/// The connection settings of `creds` with every secret resolved (password,
/// keys from the vault or keychain), for an SSH-only connection.
async fn config_for(state: &AppState, creds: &SshCredentials) -> Result<ConnectionConfig, String> {
    let mut options = creds.options.clone().unwrap_or_default();
    let password = match state.get_db().await {
        Ok(pool) => {
            crate::secrets::hydrate_options(state, &pool, creds.profile_id.as_deref(), creds.password.as_deref(), &mut options).await?;
            // Through a plugin's route (Tor) when it carries this connection.
            filepilot_core::routes::apply_saved(&pool, creds.profile_id.as_deref(), Protocol::Sftp, &mut options).await?;
            crate::secrets::resolve_request_secret(state, &pool, creds.password.as_deref()).await?
        }
        Err(_) => creds.password.clone(),
    };
    options.insert("ssh_only".into(), "true".into());
    Ok(ConnectionConfig {
        protocol: Protocol::Sftp,
        host: creds.host.trim().to_string(),
        port: creds.port,
        username: creds.username.clone(),
        credential_id: password.filter(|p| !p.is_empty()),
        options,
    })
}

/// The saved password of a connection (for sudo), resolved from its secret.
pub(crate) async fn saved_password(state: &AppState, creds: &SshCredentials) -> Result<Option<String>, String> {
    Ok(config_for(state, creds).await?.credential_id)
}

/// A new SSH connection (no SFTP) with the connection's settings.
pub(crate) async fn connect_ssh(state: &AppState, creds: &SshCredentials) -> Result<SftpProvider, String> {
    let config = config_for(state, creds).await?;
    let mut provider = SftpProvider::new();
    provider.connect(&config).await.map_err(|e| e.to_string())?;
    Ok(provider)
}

/// The kept command connection for `creds`, made if needed.
pub(crate) async fn get_or_create_ssh_session(
    state: &AppState,
    credentials: &SshCredentials,
) -> Result<Arc<Mutex<crate::state::SshSessionState>>, String> {
    let key = credentials.session_key();
    if let Some(s) = state.ssh_sessions.read().await.get(&key).cloned() {
        return Ok(s);
    }
    let provider = connect_ssh(state, credentials).await?;
    let session = Arc::new(Mutex::new(crate::state::SshSessionState { provider, history: Vec::new() }));
    state.ssh_sessions.write().await.insert(key, session.clone());
    Ok(session)
}

/// Run `command` on the kept connection for `credentials`; a connection that
/// went away (network, server restart) is replaced once.
pub(crate) async fn run_on_session(
    state: &AppState,
    credentials: &SshCredentials,
    command: String,
) -> Result<(Arc<Mutex<crate::state::SshSessionState>>, ExecOutput), String> {
    let mut last_err = String::new();
    for _ in 0..2 {
        let session = get_or_create_ssh_session(state, credentials).await?;
        let result = {
            let lock = session.lock().await;
            lock.provider.exec(&command, None).await
        };
        match result {
            Ok(Some(out)) => return Ok((session, out)),
            Ok(None) => return Err("This server does not run commands".into()),
            Err(e) => {
                last_err = e.to_string();
                state.ssh_sessions.write().await.remove(&credentials.session_key());
            }
        }
    }
    Err(format!("Could not run the command: {}", last_err))
}

#[tauri::command]
pub async fn execute_ssh_command(
    state: State<'_, AppState>,
    credentials: SshCredentials,
    command: String,
) -> Result<String, String> {
    let (sess_arc, out) = run_on_session(&state, &credentials, command.clone()).await?;

    if out.exit_status != 0 {
        // For grep, exit status 1 means "no matches", which is not a failure.
        if out.exit_status == 1 && command.trim_start().starts_with("grep ") {
            return Ok(String::new());
        }
        let msg = if !out.stderr.trim().is_empty() {
            out.stderr.trim().to_string()
        } else if !out.stdout.trim().is_empty() {
            out.stdout.trim().to_string()
        } else {
            format!("Command exited with status {}", out.exit_status)
        };
        return Err(format!("Command failed: {}", msg));
    }

    let combined = if out.stderr.is_empty() {
        out.stdout
    } else {
        format!("{}{}\n", out.stdout, out.stderr)
    };

    let mut lock = sess_arc.lock().await;
    lock.history.push(format!(
        "ssh:{}@{}:{}$ {}",
        credentials.username(),
        credentials.host,
        credentials.port(),
        command
    ));
    lock.history.push(combined.clone());
    trim_history(&mut lock.history);
    Ok(combined)
}

const DIR_MARKER: &str = "===FP_DIR===";

#[tauri::command]
pub async fn execute_ssh_terminal_command(
    state: State<'_, AppState>,
    credentials: SshCredentials,
    command: String,
    current_dir: String,
) -> Result<SshTerminalResult, String> {
    // Track the working directory between commands: run in the last known
    // directory, then print the new one after a marker.
    let full_command = if current_dir.trim().is_empty() || current_dir == "~" {
        format!("{}\necho; echo '{}'; pwd", command, DIR_MARKER)
    } else {
        format!(
            "cd {} && {}\necho; echo '{}'; pwd",
            crate::shell::quote(&current_dir),
            command,
            DIR_MARKER
        )
    };

    let (sess_arc, out) = run_on_session(&state, &credentials, full_command).await?;

    let (user_stdout, new_dir) = match out.stdout.rfind(DIR_MARKER) {
        Some(pos) => {
            let before = out.stdout[..pos].strip_suffix('\n').unwrap_or(&out.stdout[..pos]);
            let dir = out.stdout[pos + DIR_MARKER.len()..].trim().to_string();
            (before.to_string(), dir)
        }
        None => (out.stdout.clone(), String::new()),
    };
    let new_dir = if new_dir.is_empty() { current_dir.clone() } else { new_dir };
    let output = if out.stderr.is_empty() {
        user_stdout
    } else {
        format!("{}{}", user_stdout, out.stderr)
    };

    let mut lock = sess_arc.lock().await;
    lock.history.push(format!(
        "ssh:{}@{}:{}$ {}",
        credentials.username(),
        credentials.host,
        credentials.port(),
        command
    ));
    lock.history.push(output.clone());
    trim_history(&mut lock.history);

    Ok(SshTerminalResult { output, new_dir })
}

/// Keep the in-memory history bounded.
fn trim_history(history: &mut Vec<String>) {
    const MAX: usize = 2000;
    if history.len() > MAX {
        let excess = history.len() - MAX;
        history.drain(..excess);
    }
}

#[tauri::command]
pub async fn get_ssh_history(
    state: State<'_, AppState>,
    host: String,
    username: Option<String>,
    port: Option<u16>,
) -> Result<Vec<String>, String> {
    let key = session_key(
        username.as_deref().filter(|u| !u.is_empty()).unwrap_or("root"),
        host.trim(),
        port.filter(|p| *p != 0).unwrap_or(22),
    );
    let sess = state.ssh_sessions.read().await.get(&key).cloned();
    match sess {
        Some(s) => Ok(s.lock().await.history.clone()),
        None => Ok(Vec::new()),
    }
}

#[tauri::command]
pub async fn clear_ssh_history(
    state: State<'_, AppState>,
    host: String,
    username: Option<String>,
    port: Option<u16>,
) -> Result<(), String> {
    let key = session_key(
        username.as_deref().filter(|u| !u.is_empty()).unwrap_or("root"),
        host.trim(),
        port.filter(|p| *p != 0).unwrap_or(22),
    );
    let sess = state.ssh_sessions.read().await.get(&key).cloned();
    if let Some(s) = sess {
        s.lock().await.history.clear();
    }
    Ok(())
}
