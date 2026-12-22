use async_trait::async_trait;
use russh::client;
use ssh_key::public::PublicKey;
use russh_sftp::client::SftpSession;
use std::sync::Arc;
use tokio::sync::Mutex;
use tracing::{debug, info, instrument, warn};

use super::{
    ConnectionConfig, EntryType, ExecOutput, Protocol, ProviderCapabilities, ProviderError, ReadStream,
    RemoteEntry, TransferProvider, WriteStream,
};

/// SFTP provider using russh (pure-Rust async SSH/SFTP).
pub struct SftpProvider {
    session: Option<Arc<Mutex<client::Handle<SshHandler>>>>,
    bastion_session: Option<Arc<Mutex<client::Handle<SshHandler>>>>,
    sftp: Option<Arc<SftpSession>>,
    tunnel_shutdown: Option<tokio::sync::oneshot::Sender<()>>,
    /// Sizes of the files looked at last: a transfer looks at a file just
    /// before reading it, so reading need not ask again (a round trip each).
    recent_sizes: std::sync::Mutex<std::collections::VecDeque<(String, u64, std::time::Instant)>>,
    /// Permissions for what this connection makes (its settings).
    new_modes: super::NewItemModes,
}

impl SftpProvider {
    pub fn new() -> Self {
        Self {
            session: None,
            bastion_session: None,
            sftp: None,
            tunnel_shutdown: None,
            recent_sizes: Default::default(),
            new_modes: Default::default(),
        }
    }

    fn remember_size(&self, path: &str, size: u64) {
        let mut recent = self.recent_sizes.lock().unwrap_or_else(|e| e.into_inner());
        recent.retain(|(p, _, _)| p != path);
        recent.push_back((path.to_string(), size, std::time::Instant::now()));
        while recent.len() > 64 {
            recent.pop_front();
        }
    }

    fn recent_size(&self, path: &str) -> Option<u64> {
        let recent = self.recent_sizes.lock().unwrap_or_else(|e| e.into_inner());
        // Only just looked at; reading goes on past it anyway if the file grew.
        recent
            .iter()
            .rev()
            .find(|(p, _, at)| p == path && at.elapsed() < std::time::Duration::from_secs(30))
            .map(|(_, s, _)| *s)
    }

    fn sftp(&self) -> Result<&Arc<SftpSession>, ProviderError> {
        self.sftp.as_ref().ok_or(ProviderError::NotConnected)
    }

    /// A TCP connection from the server to `host`:`port` (SSH port forwarding),
    /// e.g. to a database only the server can reach. Servers with forwarding
    /// turned off (AllowTcpForwarding no) refuse it.
    pub async fn open_direct_tcpip(&self, host: &str, port: u16) -> Result<russh::ChannelStream<client::Msg>, ProviderError> {
        let session = self.session.as_ref().ok_or(ProviderError::NotConnected)?.clone();
        let handle = session.lock().await;
        let channel = handle
            .channel_open_direct_tcpip(host, port as u32, "127.0.0.1", 0u32)
            .await
            .map_err(|e| ProviderError::ConnectionFailed(format!("the server did not open a connection to {}:{} ({})", host, port, e)))?;
        Ok(channel.into_stream())
    }

    /// An interactive shell with a terminal of `cols` × `rows` (xterm-256color).
    pub async fn open_shell(&self, cols: u32, rows: u32) -> Result<russh::Channel<client::Msg>, ProviderError> {
        let session = self.session.as_ref().ok_or(ProviderError::NotConnected)?.clone();
        let channel = {
            let handle = session.lock().await;
            handle
                .channel_open_session()
                .await
                .map_err(|e| ProviderError::Protocol(format!("open a terminal channel: {}", e)))?
        };
        channel
            .request_pty(true, "xterm-256color", cols, rows, 0, 0, &[])
            .await
            .map_err(|e| ProviderError::Protocol(format!("request a terminal: {}", e)))?;
        channel
            .request_shell(true)
            .await
            .map_err(|e| ProviderError::Protocol(format!("start a shell: {}", e)))?;
        Ok(channel)
    }

    /// Run `command` on a new channel of the connection, `input` on its stdin.
    async fn run(&self, command: &str, input: Option<&[u8]>) -> Result<ExecOutput, ProviderError> {
        use russh::ChannelMsg;
        let session = self.session.as_ref().ok_or(ProviderError::NotConnected)?.clone();
        let mut channel = {
            let handle = session.lock().await;
            handle
                .channel_open_session()
                .await
                .map_err(|e| ProviderError::Protocol(format!("open a command channel: {}", e)))?
        };
        channel
            .exec(true, command)
            .await
            .map_err(|e| ProviderError::Protocol(format!("run a command: {}", e)))?;
        if let Some(input) = input {
            channel
                .data(input)
                .await
                .map_err(|e| ProviderError::Protocol(format!("send to the command: {}", e)))?;
        }
        let _ = channel.eof().await;
        let mut out = ExecOutput { exit_status: -1, ..Default::default() };
        let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => stdout.extend_from_slice(&data),
                ChannelMsg::ExtendedData { data, ext: 1 } => stderr.extend_from_slice(&data),
                ChannelMsg::ExitStatus { exit_status } => out.exit_status = exit_status as i32,
                _ => {}
            }
        }
        out.stdout = String::from_utf8_lossy(&stdout).into_owned();
        out.stderr = String::from_utf8_lossy(&stderr).into_owned();
        Ok(out)
    }
}

impl Default for SftpProvider {
    fn default() -> Self {
        Self::new()
    }
}

/// Handler for SSH client events (host key verification, etc.)
///
/// Host keys are verified trust-on-first-use against FilePilot's known-hosts
/// store: unknown hosts are remembered, changed keys are rejected.
struct SshHandler {
    host: String,
    port: u16,
    /// `options.host_key_policy = "accept_any"` disables verification.
    accept_any: bool,
    /// Set when verification fails so `connect` can report a clear message.
    rejection: Arc<std::sync::Mutex<Option<String>>>,
}

impl SshHandler {
    fn new(host: &str, port: u16, accept_any: bool) -> (Self, Arc<std::sync::Mutex<Option<String>>>) {
        let rejection = Arc::new(std::sync::Mutex::new(None));
        (
            Self {
                host: host.to_string(),
                port,
                accept_any,
                rejection: rejection.clone(),
            },
            rejection,
        )
    }
}

#[async_trait]
impl client::Handler for SshHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKey,
    ) -> Result<bool, Self::Error> {
        let fingerprint = server_public_key
            .fingerprint(ssh_key::HashAlg::Sha256)
            .to_string();
        if self.accept_any {
            warn!(
                "Host key verification disabled for {}:{} (fingerprint {})",
                self.host, self.port, fingerprint
            );
            return Ok(true);
        }
        let algorithm = server_public_key.algorithm().as_str().to_string();
        match crate::known_hosts::verify_or_trust(&self.host, self.port, &algorithm, &fingerprint) {
            crate::known_hosts::HostKeyStatus::Trusted => Ok(true),
            crate::known_hosts::HostKeyStatus::NewlyTrusted => {
                info!(
                    "Trusting new host key for {}:{} ({} {})",
                    self.host, self.port, algorithm, fingerprint
                );
                Ok(true)
            }
            crate::known_hosts::HostKeyStatus::Mismatch { expected } => {
                let msg = format!(
                    "{}! The host key for {}:{} is now {} but {} was trusted before. This can mean someone is intercepting the connection, or the server was reinstalled. Only trust the new key if you have verified it with the server administrator.",
                    crate::known_hosts::HOST_KEY_CHANGED_MARKER,
                    self.host,
                    self.port,
                    fingerprint,
                    expected
                );
                warn!("{}", msg);
                *self.rejection.lock().unwrap_or_else(|e| e.into_inner()) = Some(msg);
                Ok(false)
            }
        }
    }
}

fn host_key_error(
    rejection: &Arc<std::sync::Mutex<Option<String>>>,
    fallback: String,
) -> ProviderError {
    match rejection.lock().unwrap_or_else(|e| e.into_inner()).take() {
        Some(msg) => ProviderError::ConnectionFailed(msg),
        None => ProviderError::ConnectionFailed(fallback),
    }
}

/// Sign in with a private key. RSA keys try SHA-512 and SHA-256 signatures
/// first: servers since OpenSSH 8.8 refuse the old SHA-1 one ("ssh-rsa"), which
/// is tried last, for old servers.
async fn authenticate_with_key(
    session: &mut client::Handle<SshHandler>,
    username: &str,
    key: ssh_key::PrivateKey,
) -> Result<bool, String> {
    let key = Arc::new(key);
    let hashes: &[Option<ssh_key::HashAlg>] = if key.algorithm().is_rsa() {
        &[Some(ssh_key::HashAlg::Sha512), Some(ssh_key::HashAlg::Sha256), None]
    } else {
        &[None]
    };
    for hash in hashes {
        let with_alg = russh::keys::key::PrivateKeyWithHashAlg::new(key.clone(), *hash).map_err(|e| e.to_string())?;
        if session.authenticate_publickey(username, with_alg).await.map_err(|e| e.to_string())? {
            return Ok(true);
        }
    }
    Ok(false)
}

#[async_trait]
impl TransferProvider for SftpProvider {
    fn name(&self) -> &str {
        "SFTP"
    }

    fn protocol(&self) -> Protocol {
        Protocol::Sftp
    }

    fn new_item_modes(&self) -> super::NewItemModes {
        self.new_modes.clone()
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            can_resume: true,
            can_append: true,
            can_random_write: true,
            atomic_upload: false,
            can_presign: false,
            can_rename: true,
            can_chmod: true,
            can_symlink: true,
            can_set_modified: true,
            can_server_side_copy: false,
            max_parallel: Some(10),
        }
    }

    #[instrument(skip(self, config), fields(host = %config.host, port = config.effective_port()))]
    async fn connect(&mut self, config: &ConnectionConfig) -> Result<(), ProviderError> {
        self.new_modes = super::NewItemModes::from_options(&config.options);
        let port = config.effective_port();
        let host = &config.host;

        info!("Connecting to {}:{} via SFTP", host, port);

        // Check proxy config in options
        let mut target_host = host.clone();
        let mut target_port = port;
        let mut tunnel_shutdown = None;

        // Through a proxy, the first hop goes through it: the jump host when
        // there is one (it reaches the server), else the server itself.
        let jump_hop = config.options.get("jump_host").map(|h| {
            (h.clone(), config.options.get("jump_port").and_then(|p| p.parse::<u16>().ok()).unwrap_or(22))
        });
        let mut jump_via: Option<(String, u16)> = None;
        if let Some(p_config) = super::proxy::ProxyConfig::from_options(&config.options) {
            let (hop_host, hop_port) = jump_hop.clone().unwrap_or((host.clone(), port));
            let (local_addr, shutdown_tx) = super::proxy::start_proxy_tunnel(p_config, hop_host.clone(), hop_port)
                .await
                .map_err(|e| ProviderError::ConnectionFailed(e.to_string()))?;
            info!("Proxy tunnel started. Forwarding local {} -> remote {}:{}", local_addr, hop_host, hop_port);
            if jump_hop.is_some() {
                jump_via = Some((local_addr.ip().to_string(), local_addr.port()));
            } else {
                target_host = local_addr.ip().to_string();
                target_port = local_addr.port();
            }
            tunnel_shutdown = Some(shutdown_tx);
        }

        // Build SSH client config
        let ssh_config = client::Config {
            inactivity_timeout: None,
            keepalive_interval: Some(std::time::Duration::from_secs(30)),
            keepalive_max: 4,
            ..Default::default()
        };

        let accept_any_host_key = config
            .options
            .get("host_key_policy")
            .map(|p| p == "accept_any")
            .unwrap_or(false);

        let mut bastion_session_handle = None;
        let mut target_stream = None;

        if let Some(jump_host) = config.options.get("jump_host") {
            let jump_port: u16 = config.options.get("jump_port")
                .and_then(|p| p.parse().ok())
                .unwrap_or(22);
            let jump_username = config.options.get("jump_username")
                .map(|u| u.as_str())
                .unwrap_or("root");
            let jump_auth_mode = config.options.get("jump_auth_mode")
                .map(|m| m.as_str())
                .unwrap_or("password");

            info!("Connecting to Bastion Jump Host {}:{} as user {}", jump_host, jump_port, jump_username);

            let bastion_ssh_config = client::Config {
                ..Default::default()
            };

            let (bastion_handler, bastion_rejection) =
                SshHandler::new(jump_host, jump_port, accept_any_host_key);
            // The host key is checked for the jump host's own name, also through a proxy.
            let (dial_host, dial_port) = jump_via.clone().unwrap_or((jump_host.clone(), jump_port));
            let mut bastion_session = client::connect(
                Arc::new(bastion_ssh_config),
                (dial_host.as_str(), dial_port),
                bastion_handler,
            )
            .await
            .map_err(|e| host_key_error(&bastion_rejection, format!("Bastion Host connect: {}", e)))?;

            // Authenticate Bastion Session
            let mut bastion_authenticated = false;
            
            if jump_auth_mode == "keypair" {
                if let Some(jump_key_data) = config.options.get("jump_private_key") {
                    let passphrase = config.options.get("jump_private_key_passphrase").map(|s| s.as_str());
                    let private_key = crate::keyfile::parse_private_key(jump_key_data, passphrase)
                        .map_err(|e| ProviderError::AuthenticationFailed(format!("Bastion key: {}", e)))?;
                    bastion_authenticated = authenticate_with_key(&mut bastion_session, jump_username, private_key)
                        .await
                        .map_err(|e| ProviderError::AuthenticationFailed(format!("Bastion key auth: {}", e)))?;
                }
            } else {
                if let Some(jump_password) = config.options.get("jump_password") {
                    bastion_authenticated = bastion_session
                        .authenticate_password(jump_username, jump_password)
                        .await
                        .map_err(|e| ProviderError::AuthenticationFailed(format!("Bastion password auth: {}", e)))?;
                }
            }

            if !bastion_authenticated {
                return Err(ProviderError::AuthenticationFailed(
                    "Bastion Host authentication rejected by gateway".into()
                ));
            }

            info!("Bastion Host authenticated. Tunneling TCP stream to target destination {}:{}", target_host, target_port);

            // Open direct-tcpip channel
            let channel = bastion_session
                .channel_open_direct_tcpip(&target_host, target_port as u32, "127.0.0.1", 0u32)
                .await
                .map_err(|e| ProviderError::ConnectionFailed(format!("Failed to open Bastion direct-tcpip channel: {}", e)))?;

            target_stream = Some(channel.into_stream());
            bastion_session_handle = Some(Arc::new(Mutex::new(bastion_session)));
        }

        // Connect to the SSH server (either over target_stream tunnel or directly)
        // Host keys are always pinned to the logical server address, even when
        // the TCP connection goes through a local proxy tunnel or a bastion.
        let (target_handler, target_rejection) = SshHandler::new(host, port, accept_any_host_key);
        let mut session = if let Some(stream) = target_stream {
            client::connect_stream(Arc::new(ssh_config), stream, target_handler)
                .await
                .map_err(|e| host_key_error(&target_rejection, format!("SSH target connect via Bastion: {}", e)))?
        } else {
            client::connect(Arc::new(ssh_config), (target_host.as_str(), target_port), target_handler)
                .await
                .map_err(|e| host_key_error(&target_rejection, format!("SSH connect: {}", e)))?
        };

        // Authenticate
        let username = config
            .username
            .as_deref()
            .unwrap_or("root");

        let mut authenticated = false;

        let mut key_data_opt = None;

        // Try key-based authentication
        if let Some(key_content) = config.options.get("private_key") {
            key_data_opt = Some(key_content.clone());
        } else if let Some(key_path) = config.options.get("private_key_path") {
            let key_data = std::fs::read_to_string(key_path)
                .map_err(|e| ProviderError::AuthenticationFailed(format!("Read key file ({}): {}", key_path, e)))?;
            key_data_opt = Some(key_data);
        }

        if let Some(key_data) = key_data_opt {
            let passphrase = config.options.get("private_key_passphrase").map(|s| s.as_str());
            // OpenSSH, PEM (e.g. AWS .pem) or PuTTY .ppk, protected or not.
            let private_key = crate::keyfile::parse_private_key(&key_data, passphrase)
                .map_err(ProviderError::AuthenticationFailed)?;
            authenticated = authenticate_with_key(&mut session, username, private_key)
                .await
                .map_err(|e| ProviderError::AuthenticationFailed(format!("Key auth: {}", e)))?;
            
            if !authenticated {
                return Err(ProviderError::AuthenticationFailed(
                    "Key authentication rejected by server".into(),
                ));
            }
        }

        // If not authenticated via key, try password auth
        if !authenticated {
            if let Some(credential_id) = &config.credential_id {
                let auth_res = session
                    .authenticate_password(username, credential_id)
                    .await
                    .map_err(|e| {
                        ProviderError::AuthenticationFailed(format!("Password auth: {}", e))
                    })?;
                if !auth_res {
                    return Err(ProviderError::AuthenticationFailed(
                        "Password authentication rejected".into(),
                    ));
                }
                authenticated = true;
            }
        }

        if !authenticated {
            // Try none auth (some servers allow it, or we need a key)
            let auth_res = session
                .authenticate_password(username, "")
                .await
                .map_err(|e| {
                    ProviderError::AuthenticationFailed(format!("Auth failed: {}", e))
                })?;

            if !auth_res {
                return Err(ProviderError::AuthenticationFailed(
                    "No credentials provided and none-auth rejected".into(),
                ));
            }
        }

        // A terminal needs only the SSH connection (option ssh_only): no SFTP.
        if config.options.get("ssh_only").map(|v| v == "true").unwrap_or(false) {
            self.session = Some(Arc::new(Mutex::new(session)));
            self.bastion_session = bastion_session_handle;
            self.tunnel_shutdown = tunnel_shutdown;
            return Ok(());
        }

        // Open SFTP subsystem
        let channel = session
            .channel_open_session()
            .await
            .map_err(|e| ProviderError::ConnectionFailed(format!("Open channel: {}", e)))?;

        channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(|e| ProviderError::ConnectionFailed(format!("Request SFTP subsystem: {}", e)))?;

        let sftp = SftpSession::new(channel.into_stream())
            .await
            .map_err(|e| ProviderError::ConnectionFailed(format!("SFTP session: {}", e)))?;
        let sftp_arc = Arc::new(sftp);

        self.session = Some(Arc::new(Mutex::new(session)));
        self.bastion_session = bastion_session_handle;
        self.sftp = Some(sftp_arc.clone());
        self.tunnel_shutdown = tunnel_shutdown;

        // Spawn keepalive background loop (every 30 seconds)
        let sftp_clone = sftp_arc.clone();
        tokio::spawn(async move {
            debug!("Starting SFTP keep-alive loop...");
            loop {
                tokio::time::sleep(tokio::time::Duration::from_secs(30)).await;
                // Perform a lightweight SFTP operation to prevent idle timeout
                if let Err(e) = sftp_clone.canonicalize(".").await {
                    debug!("SFTP keep-alive loop terminated (connection closed): {}", e);
                    break;
                }
                debug!("SFTP keep-alive packet sent successfully");
            }
        });

        info!("SFTP connection established");
        Ok(())
    }

    async fn disconnect(&mut self) -> Result<(), ProviderError> {
        self.sftp = None;
        if let Some(session) = self.session.take() {
            let session = session.lock().await;
            let _ = session
                .disconnect(russh::Disconnect::ByApplication, "bye", "en")
                .await;
        }
        if let Some(bastion) = self.bastion_session.take() {
            let bastion = bastion.lock().await;
            let _ = bastion
                .disconnect(russh::Disconnect::ByApplication, "bye", "en")
                .await;
        }
        if let Some(shutdown) = self.tunnel_shutdown.take() {
            let _ = shutdown.send(());
        }
        info!("SFTP connection closed");
        Ok(())
    }

    async fn is_connected(&self) -> bool {
        self.sftp.is_some()
    }

    async fn exec(&self, command: &str, input: Option<&[u8]>) -> Result<Option<ExecOutput>, ProviderError> {
        self.run(command, input).await.map(Some)
    }

    async fn resolve_path(&self, path: &str) -> Result<String, ProviderError> {
        let sftp = self.sftp()?;
        let target = if path.is_empty() { "." } else { path };
        sftp.canonicalize(target)
            .await
            .map_err(|e| ProviderError::Protocol(format!("canonicalize: {}", e)))
    }

    #[instrument(skip(self), level = "debug")]
    async fn list_dir(&self, path: &str) -> Result<Vec<RemoteEntry>, ProviderError> {
        let sftp = self.sftp()?;

        let resolved_path = if path.is_empty() || path == "." {
            let canon = sftp.canonicalize(".").await
                .map_err(|e| ProviderError::Protocol(format!("canonicalize: {}", e)))?;
            canon
        } else {
            path.to_string()
        };

        let dir_entries = sftp
            .read_dir(&resolved_path)
            .await
            .map_err(|e| ProviderError::Protocol(format!("read_dir: {}", e)))?;

        let mut entries = Vec::new();

        for item in dir_entries {
            let name = item.file_name();

            // Skip . and ..
            if name == "." || name == ".." {
                continue;
            }

            let full_path = if resolved_path.ends_with('/') {
                format!("{}{}", resolved_path, name)
            } else {
                format!("{}/{}", resolved_path, name)
            };

            let attrs = &item.metadata();

            let entry_type = if attrs.is_dir() {
                EntryType::Directory
            } else if attrs.is_symlink() {
                EntryType::Symlink
            } else {
                EntryType::File
            };

            let size = attrs.size;

            let modified = attrs.modified().ok().map(|sys_time| {
                chrono::DateTime::<chrono::Utc>::from(sys_time)
            });

            entries.push(RemoteEntry {
                name,
                path: full_path,
                entry_type,
                size,
                modified,
                permissions: match attrs.permissions {
                    Some(p) => Some(format_unix_permissions(p, attrs.is_dir(), attrs.is_symlink())),
                    None => Some(if attrs.is_dir() {
                        "drwxr-xr-x".to_string()
                    } else if attrs.is_symlink() {
                        "lrwxrwxrwx".to_string()
                    } else {
                        "-rw-r--r--".to_string()
                    }),
                },
                owner: attrs.uid.map(|u| u.to_string()),
                group: attrs.gid.map(|g| g.to_string()),
            });
        }

        // Sort: directories first, then alphabetically
        entries.sort_by(|a, b| {
            let type_order = |e: &RemoteEntry| match e.entry_type {
                EntryType::Directory => 0,
                _ => 1,
            };
            type_order(a)
                .cmp(&type_order(b))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        debug!("Listed {} entries in {}", entries.len(), path);
        Ok(entries)
    }

    async fn mkdir(&self, path: &str, recursive: bool) -> Result<(), ProviderError> {
        let sftp = self.sftp()?;

        if recursive {
            let starts_with_slash = path.starts_with('/');
            let mut current = if starts_with_slash { "/" } else { "" }.to_string();
            
            let mut first = true;
            let components: Vec<&str> = path.split('/').filter(|c| !c.is_empty()).collect();
            let total = components.len();
            
            for (idx, component) in components.into_iter().enumerate() {
                if !first || !starts_with_slash {
                    if !current.is_empty() && !current.ends_with('/') {
                        current.push('/');
                    }
                }
                current.push_str(component);
                first = false;
                
                let res = sftp.create_dir(&current).await;
                if idx == total - 1 {
                    if let Err(e) = res {
                        if sftp.metadata(&current).await.is_err() {
                            return Err(ProviderError::Protocol(format!("mkdir: {}", e)));
                        }
                    }
                }
            }
        } else {
            sftp.create_dir(path)
                .await
                .map_err(|e| ProviderError::Protocol(format!("mkdir: {}", e)))?;
        }
        Ok(())
    }

    async fn rmdir(&self, path: &str, recursive: bool) -> Result<(), ProviderError> {
        let sftp = self.sftp()?;

        if recursive {
            // List contents, delete files, recurse into subdirs
            let entries = self.list_dir(path).await?;
            for entry in entries {
                match entry.entry_type {
                    EntryType::Directory => {
                        Box::pin(self.rmdir(&entry.path, true)).await?;
                    }
                    _ => {
                        self.delete_file(&entry.path).await?;
                    }
                }
            }
        }

        sftp.remove_dir(path)
            .await
            .map_err(|e| ProviderError::Protocol(format!("rmdir: {}", e)))?;
        Ok(())
    }

    async fn stat(&self, path: &str) -> Result<RemoteEntry, ProviderError> {
        let sftp = self.sftp()?;

        let attrs = sftp
            .metadata(path)
            .await
            .map_err(|e| ProviderError::NotFound(format!("{}: {}", path, e)))?;

        let name = path
            .rsplit('/')
            .next()
            .unwrap_or(path)
            .to_string();

        let entry_type = if attrs.is_dir() {
            EntryType::Directory
        } else {
            EntryType::File
        };

        let modified = attrs.modified().ok().map(|sys_time| {
            chrono::DateTime::<chrono::Utc>::from(sys_time)
        });

        if let (Some(size), false) = (attrs.size, attrs.is_dir()) {
            self.remember_size(path, size);
        }
        Ok(RemoteEntry {
            name,
            path: path.to_string(),
            entry_type,
            size: attrs.size,
            modified,
            permissions: match attrs.permissions {
                Some(p) => Some(format_unix_permissions(p, attrs.is_dir(), attrs.is_symlink())),
                None => Some(if attrs.is_dir() {
                    "drwxr-xr-x".to_string()
                } else if attrs.is_symlink() {
                    "lrwxrwxrwx".to_string()
                } else {
                    "-rw-r--r--".to_string()
                }),
            },
            owner: attrs.uid.map(|u| u.to_string()),
            group: attrs.gid.map(|g| g.to_string()),
        })
    }

    async fn read_file(
        &self,
        path: &str,
        offset: u64,
    ) -> Result<ReadStream, ProviderError> {
        let sftp = self.sftp()?;

        let mut file = sftp
            .open(path)
            .await
            .map_err(|e| ProviderError::NotFound(format!("{}: {}", path, e)))?;

        // A file worth it: read ahead with several requests in flight. Its
        // size as just looked at by the transfer, else asked for.
        let size = match self.recent_size(path) {
            Some(s) => Some(s),
            None => file.metadata().await.ok().and_then(|m| m.size),
        };
        if let Some(size) = size.filter(|s| s.saturating_sub(offset) > READ_CHUNK * READ_AHEAD as u64) {
            let more = futures::future::join_all((1..READ_AHEAD).map(|_| sftp.open(path))).await;
            let mut handles = vec![file];
            handles.extend(more.into_iter().filter_map(Result::ok));
            if handles.len() > 1 {
                return Ok(read_ahead(handles, offset, size));
            }
            file = handles.pop().expect("the first handle");
        }

        if offset > 0 {
            use tokio::io::AsyncSeekExt;
            file.seek(std::io::SeekFrom::Start(offset))
                .await
                .map_err(|e| ProviderError::Io(e))?;
        }

        Ok(Box::pin(file))
    }

    async fn write_file(
        &self,
        path: &str,
        offset: u64,
        _total_size: Option<u64>,
    ) -> Result<WriteStream, ProviderError> {
        let sftp = self.sftp()?;

        // offset == 0 means "replace": truncate so a shorter upload (e.g. an
        // edited file saved from the editor) never keeps the old file's tail.
        let flags = if offset == 0 {
            russh_sftp::protocol::OpenFlags::CREATE
                | russh_sftp::protocol::OpenFlags::WRITE
                | russh_sftp::protocol::OpenFlags::TRUNCATE
        } else {
            russh_sftp::protocol::OpenFlags::CREATE | russh_sftp::protocol::OpenFlags::WRITE
        };
        let mut file = sftp
            .open_with_flags(path, flags)
            .await
            .map_err(|e| ProviderError::Protocol(format!("open/create file: {}", e)))?;

        if offset > 0 {
            use tokio::io::AsyncSeekExt;
            file.seek(std::io::SeekFrom::Start(offset))
                .await
                .map_err(|e| ProviderError::Io(e))?;
        }

        Ok(Box::pin(file))
    }

    async fn delete_file(&self, path: &str) -> Result<(), ProviderError> {
        let sftp = self.sftp()?;

        sftp.remove_file(path)
            .await
            .map_err(|e| ProviderError::Protocol(format!("delete: {}", e)))?;
        Ok(())
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), ProviderError> {
        let sftp = self.sftp()?;

        sftp.rename(from, to)
            .await
            .map_err(|e| ProviderError::Protocol(format!("rename: {}", e)))?;
        Ok(())
    }

    async fn set_permissions(&self, path: &str, permissions: &str) -> Result<(), ProviderError> {
        let sftp = self.sftp()?;
        
        let mode = u32::from_str_radix(permissions, 8)
            .map_err(|e| ProviderError::Protocol(format!("invalid permissions octal: {}", e)))?;
            
        // Only the permissions: FileAttributes::default() also carries size 0,
        // owner root and times 0, and SETSTAT would apply them (emptying the file).
        let mut attrs = russh_sftp::protocol::FileAttributes::empty();
        attrs.permissions = Some(mode);
        
        sftp.set_metadata(path, attrs)
            .await
            .map_err(|e| ProviderError::Protocol(format!("set_metadata: {}", e)))?;
            
        Ok(())
    }

    async fn set_modified(
        &self,
        path: &str,
        modified: chrono::DateTime<chrono::Utc>,
    ) -> Result<(), ProviderError> {
        let sftp = self.sftp()?;
        // SFTP v3 sets access and modification time together. Only the times:
        // FileAttributes::default() also carries size 0 (see set_permissions).
        let secs = modified.timestamp().clamp(0, u32::MAX as i64) as u32;
        let mut attrs = russh_sftp::protocol::FileAttributes::empty();
        attrs.atime = Some(secs);
        attrs.mtime = Some(secs);
        sftp.set_metadata(path, attrs)
            .await
            .map_err(|e| ProviderError::Protocol(format!("set mtime: {}", e)))
    }
}


/// Reads kept in flight on a big file. One at a time, a distant server's
/// round trip, not the line, sets the download speed (the SFTP library waits
/// for each answer before asking again).
const READ_AHEAD: usize = 4;
/// Bytes asked for per read (one or two SFTP requests).
const READ_CHUNK: u64 = 256 * 1024;

/// `handles` (the same file opened several times) read the chunks from
/// `start` to `size` in turn, `handles.len()` at once, and hand them on in order.
fn read_ahead(handles: Vec<russh_sftp::client::fs::File>, start: u64, size: u64) -> ReadStream {
    use futures::StreamExt;
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let handles: Vec<Arc<tokio::sync::Mutex<russh_sftp::client::fs::File>>> =
        handles.into_iter().map(|h| Arc::new(tokio::sync::Mutex::new(h))).collect();
    let n = handles.len();
    let handles_for_tail = handles[0].clone();
    let chunks = futures::stream::iter((start..size).step_by(READ_CHUNK as usize).enumerate()).map(move |(i, at)| {
        let handle = handles[i % n].clone();
        async move {
            let mut f = handle.lock().await;
            f.seek(std::io::SeekFrom::Start(at)).await?;
            let want = READ_CHUNK.min(size - at) as usize;
            let mut buf = vec![0u8; want];
            let mut got = 0;
            while got < want {
                let k = f.read(&mut buf[got..]).await?;
                if k == 0 {
                    break; // the file got shorter meanwhile
                }
                got += k;
            }
            buf.truncate(got);
            Ok::<bytes::Bytes, std::io::Error>(bytes::Bytes::from(buf))
        }
    });
    // Grown since its size was looked at: the rest, one chunk at a time, to the end.
    let tail_handle = handles_for_tail;
    let tail = futures::stream::unfold(Some(size), move |at| {
        let handle = tail_handle.clone();
        async move {
            let at = at?;
            let read = async {
                let mut f = handle.lock().await;
                f.seek(std::io::SeekFrom::Start(at)).await?;
                let mut buf = vec![0u8; READ_CHUNK as usize];
                let k = f.read(&mut buf).await?;
                buf.truncate(k);
                Ok::<bytes::Bytes, std::io::Error>(bytes::Bytes::from(buf))
            }
            .await;
            match read {
                Ok(b) if b.is_empty() => None,
                Ok(b) => {
                    let next = at + b.len() as u64;
                    Some((Ok(b), Some(next)))
                }
                Err(e) => Some((Err(e), None)),
            }
        }
    });
    Box::pin(tokio_util::io::StreamReader::new(Box::pin(chunks.buffered(n).chain(tail))))
}

fn format_unix_permissions(mode: u32, is_dir: bool, is_symlink: bool) -> String {
    let mut s = String::with_capacity(10);
    if is_dir {
        s.push('d');
    } else if is_symlink {
        s.push('l');
    } else {
        s.push('-');
    }
    
    s.push(if mode & 0o400 != 0 { 'r' } else { '-' });
    s.push(if mode & 0o200 != 0 { 'w' } else { '-' });
    s.push(if mode & 0o100 != 0 { 'x' } else { '-' });
    
    s.push(if mode & 0o040 != 0 { 'r' } else { '-' });
    s.push(if mode & 0o020 != 0 { 'w' } else { '-' });
    s.push(if mode & 0o010 != 0 { 'x' } else { '-' });
    
    s.push(if mode & 0o004 != 0 { 'r' } else { '-' });
    s.push(if mode & 0o002 != 0 { 'w' } else { '-' });
    s.push(if mode & 0o001 != 0 { 'x' } else { '-' });
    
    s
}
