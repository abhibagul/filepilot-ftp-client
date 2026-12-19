use crate::AppState;
use serde::Deserialize;
use ssh2::Session;
use std::net::TcpStream;
use std::sync::Arc;
use tauri::State;
use tokio::sync::Mutex;

#[derive(Debug, Deserialize, Clone)]
pub struct SshCredentials {
    pub host: String,
    pub port: Option<u16>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub options: Option<std::collections::HashMap<String, String>>,
    #[serde(default, alias = "profileId")]
    pub profile_id: Option<String>,
}

impl SshCredentials {
    fn username(&self) -> &str {
        self.username.as_deref().filter(|u| !u.is_empty()).unwrap_or("root")
    }

    fn port(&self) -> u16 {
        self.port.filter(|p| *p != 0).unwrap_or(22)
    }

    /// Cache key for the shared exec session.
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

/// Connection details with every secret resolved, ready for the blocking
/// ssh2 connect.
struct ResolvedSsh {
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    private_key: Option<String>,
    private_key_path: Option<String>,
    passphrase: Option<String>,
    accept_any_host_key: bool,
}

/// The saved password of a connection (for sudo), resolved from its secret.
pub(crate) async fn saved_password(state: &AppState, creds: &SshCredentials) -> Result<Option<String>, String> {
    Ok(resolve_credentials(state, creds).await?.password)
}

async fn resolve_credentials(state: &AppState, creds: &SshCredentials) -> Result<ResolvedSsh, String> {
    let mut options = creds.options.clone().unwrap_or_default();
    let password = match state.get_db().await {
        Ok(pool) => {
            crate::secrets::hydrate_options(state, &pool, creds.profile_id.as_deref(), creds.password.as_deref(), &mut options)
                .await?;
            crate::secrets::resolve_request_secret(state, &pool, creds.password.as_deref()).await?
        }
        Err(_) => creds.password.clone(),
    };
    let non_empty = |k: &str| options.get(k).filter(|v| !v.trim().is_empty()).cloned();
    Ok(ResolvedSsh {
        host: creds.host.trim().to_string(),
        port: creds.port(),
        username: creds.username().to_string(),
        password: password.filter(|p| !p.is_empty()),
        private_key: non_empty("private_key"),
        private_key_path: non_empty("private_key_path"),
        passphrase: non_empty("private_key_passphrase"),
        accept_any_host_key: options.get("host_key_policy").map(|s| s.as_str()) == Some("accept_any"),
    })
}

/// Check the server's host key against the trusted-hosts store (shared with
/// the SFTP provider), trusting it on first use.
fn verify_host_key(sess: &Session, r: &ResolvedSsh) -> Result<(), String> {
    use base64::Engine;
    let Some(hash) = sess.host_key_hash(ssh2::HashType::Sha256) else {
        return Err("The server did not present a host key".to_string());
    };
    let fingerprint = format!("SHA256:{}", base64::engine::general_purpose::STANDARD_NO_PAD.encode(hash));
    if r.accept_any_host_key {
        tracing::warn!("Host key verification disabled for {}:{} ({})", r.host, r.port, fingerprint);
        return Ok(());
    }
    let algorithm = match sess.host_key().map(|(_, t)| t) {
        Some(ssh2::HostKeyType::Rsa) => "ssh-rsa",
        Some(ssh2::HostKeyType::Dss) => "ssh-dss",
        Some(ssh2::HostKeyType::Ecdsa256) => "ecdsa-sha2-nistp256",
        Some(ssh2::HostKeyType::Ecdsa384) => "ecdsa-sha2-nistp384",
        Some(ssh2::HostKeyType::Ecdsa521) => "ecdsa-sha2-nistp521",
        Some(ssh2::HostKeyType::Ed25519) => "ssh-ed25519",
        _ => "unknown",
    };
    use filepilot_core::known_hosts::{verify_or_trust, HostKeyStatus, HOST_KEY_CHANGED_MARKER};
    match verify_or_trust(&r.host, r.port, algorithm, &fingerprint) {
        HostKeyStatus::Trusted | HostKeyStatus::NewlyTrusted => Ok(()),
        HostKeyStatus::Mismatch { expected } => Err(format!(
            "{}! The host key for {}:{} is now {} but {} was trusted before. \
             This can mean someone is intercepting the connection, or the server was reinstalled. \
             Only trust the new key if you have verified it with the server administrator.",
            HOST_KEY_CHANGED_MARKER, r.host, r.port, fingerprint, expected
        )),
    }
}

/// Blocking: connect, verify the host key and authenticate.
fn connect_blocking(r: &ResolvedSsh) -> Result<(Session, TcpStream), String> {
    use std::net::ToSocketAddrs;
    let host_addr = if r.host.contains(':') && !r.host.starts_with('[') {
        format!("[{}]:{}", r.host, r.port) // IPv6 literal
    } else {
        format!("{}:{}", r.host, r.port)
    };
    let addrs: Vec<_> = host_addr
        .to_socket_addrs()
        .map_err(|e| format!("Failed to resolve host address {}: {}", host_addr, e))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("Could not resolve host {}", host_addr));
    }
    let mut last_err = None;
    let mut tcp = None;
    for addr in &addrs {
        match TcpStream::connect_timeout(addr, std::time::Duration::from_secs(10)) {
            Ok(s) => {
                tcp = Some(s);
                break;
            }
            Err(e) => last_err = Some(e),
        }
    }
    let tcp = tcp.ok_or_else(|| {
        format!(
            "Failed to connect to host {}: {}",
            host_addr,
            last_err.map(|e| e.to_string()).unwrap_or_default()
        )
    })?;
    let _ = tcp.set_nodelay(true);

    let mut sess = Session::new().map_err(|e| format!("Failed to create SSH session: {}", e))?;
    sess.set_timeout(30_000);
    sess.set_tcp_stream(tcp.try_clone().map_err(|e| e.to_string())?);
    sess.handshake().map_err(|e| format!("SSH Handshake failed: {}", e))?;
    verify_host_key(&sess, r)?;

    let username = r.username.as_str();
    if let Some(ref key_content) = r.private_key {
        let key_path = std::env::temp_dir().join(format!("filepilot_ssh_key_{}.pem", uuid::Uuid::new_v4()));
        crate::commands::settings::write_private_file(&key_path, key_content.as_bytes())
            .map_err(|e| format!("Failed to prepare private key for authentication: {}", e))?;
        let res = sess.userauth_pubkey_file(username, None, &key_path, r.passphrase.as_deref());
        let _ = std::fs::remove_file(&key_path);
        res.map_err(|e| format!("SSH private key authentication failed: {}", e))?;
    } else if let Some(ref key_path) = r.private_key_path {
        sess.userauth_pubkey_file(username, None, std::path::Path::new(key_path), r.passphrase.as_deref())
            .map_err(|e| format!("SSH private key file authentication failed: {}", e))?;
    } else if let Some(ref pass) = r.password {
        sess.userauth_password(username, pass)
            .map_err(|e| format!("SSH password authentication failed: {}", e))?;
    } else {
        sess.userauth_agent(username).map_err(|e| {
            format!(
                "No password or key was given and SSH agent authentication failed: {}",
                e
            )
        })?;
    }

    if !sess.authenticated() {
        return Err(format!("SSH authentication failed for {}@{}", username, r.host));
    }
    sess.set_keepalive(true, 30);
    // No overall timeout for long-running commands once connected.
    sess.set_timeout(0);
    Ok((sess, tcp))
}

/// Open a new, authenticated ssh2 session without blocking the async runtime.
pub(crate) async fn open_ssh2_session(
    state: &AppState,
    credentials: &SshCredentials,
) -> Result<(Session, TcpStream), String> {
    let resolved = resolve_credentials(state, credentials).await?;
    tokio::task::spawn_blocking(move || connect_blocking(&resolved))
        .await
        .map_err(|e| format!("SSH connect task failed: {}", e))?
}

pub(crate) async fn get_or_create_ssh_session(
    state: &AppState,
    credentials: &SshCredentials,
) -> Result<Arc<Mutex<crate::state::SshSessionState>>, String> {
    let key = credentials.session_key();

    let existing = state.ssh_sessions.read().await.get(&key).cloned();
    if let Some(s) = existing {
        let alive = {
            let lock = s.lock().await;
            lock.session.authenticated() && lock.session.keepalive_send().is_ok()
        };
        if alive {
            return Ok(s);
        }
        state.ssh_sessions.write().await.remove(&key);
    }

    let (session, tcp) = open_ssh2_session(state, credentials).await?;
    let new_sess = Arc::new(Mutex::new(crate::state::SshSessionState {
        session,
        tcp,
        history: Vec::new(),
    }));
    state.ssh_sessions.write().await.insert(key, new_sess.clone());
    Ok(new_sess)
}

/// Output of one remote command.
struct ExecOutput {
    stdout: String,
    stderr: String,
    exit_status: i32,
}

fn exec_blocking(session: &Session, command: &str) -> Result<ExecOutput, String> {
    use std::io::Read;
    session.set_blocking(true);
    let mut channel = session
        .channel_session()
        .map_err(|e| format!("Failed to open SSH channel: {}", e))?;
    channel
        .exec(command)
        .map_err(|e| format!("Failed to execute command: {}", e))?;

    let mut stdout = Vec::new();
    let _ = channel.read_to_end(&mut stdout);
    let mut stderr = Vec::new();
    let _ = channel.stderr().read_to_end(&mut stderr);
    let _ = channel.wait_close();
    Ok(ExecOutput {
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
        exit_status: channel.exit_status().unwrap_or(-1),
    })
}

/// Run `command` on the cached session for `credentials` in a blocking task.
async fn run_on_session(
    state: &AppState,
    credentials: &SshCredentials,
    command: String,
) -> Result<(Arc<Mutex<crate::state::SshSessionState>>, ExecOutput), String> {
    let sess_arc = get_or_create_ssh_session(state, credentials).await?;
    let worker = sess_arc.clone();
    let result = tokio::task::spawn_blocking(move || {
        let lock = worker.blocking_lock();
        exec_blocking(&lock.session, &command)
    })
    .await
    .map_err(|e| format!("SSH task failed: {}", e))?;

    match result {
        Ok(out) => Ok((sess_arc, out)),
        Err(err) => {
            // The channel could not be opened: the session is most likely dead.
            state.ssh_sessions.write().await.remove(&credentials.session_key());
            Err(err)
        }
    }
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
