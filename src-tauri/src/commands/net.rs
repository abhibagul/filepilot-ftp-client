//! Network connections for plugins ("sockets" permission): a plain TCP
//! connection to any service, any protocol, in TLS when asked (done here,
//! with the system's certificates), directly or through a saved SSH
//! connection (port forwarding: a service only the server can reach). The
//! plugin speaks the service's protocol itself (Redis, MQTT, its own app's).
//!
//! Rules kept here, not by the plugin: an address on this computer or the
//! local network only when the person allowed it (the frontend asks, then
//! passes allow_local), the name looked up once and that very address used
//! (a second lookup can't lead elsewhere); at most 32 connections a plugin;
//! a connection used by the plugin that opened it only. The frontend checks
//! the permission and the consent for an SSH server, and passes the plugin's
//! id as `owner`.

use crate::commands::ssh::{connect_ssh, SshCredentials};
use crate::commands::web::is_private;
use crate::AppState;
use base64::Engine as _;
use filepilot_core::provider::sftp::SftpProvider;
use filepilot_core::provider::TransferProvider;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tauri::State;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadHalf, WriteHalf};
use tokio::sync::Mutex;
use tracing::info;

/// A stream of any kind: TCP, TLS on it, an SSH channel, TLS in that.
pub trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}
type Stream = Box<dyn Io>;

/// A plugin may hold this many connections at once.
pub const MAX_PER_PLUGIN: usize = 32;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const DEFAULT_READ: usize = 64 * 1024;
const MAX_READ: usize = 1024 * 1024;
const MAX_WRITE: usize = 16 * 1024 * 1024;

/// What a plugin asks to connect to.
#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetSpec {
    pub host: String,
    pub port: u16,
    /// TLS, done here with the system's certificates.
    #[serde(default)]
    pub tls: bool,
    /// TLS without checking the certificate (a self-signed one).
    #[serde(default)]
    pub insecure_tls: bool,
    /// The name the certificate is checked against (default: host).
    pub server_name: Option<String>,
    /// The person allowed this address on this computer or the local network.
    #[serde(default)]
    pub allow_local: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetInfo {
    pub id: String,
    /// "redis.example.com:6380 (203.0.113.7)", or "127.0.0.1:6379 through the SSH server".
    pub remote: String,
    pub tls: bool,
    pub tunnel: bool,
}

/// What a read gives: the bytes (base64), and whether the other side closed.
#[derive(Serialize, Debug)]
pub struct NetRead {
    pub data: String,
    pub closed: bool,
}

struct Sock {
    owner: String,
    remote: String,
    reader: Mutex<ReadHalf<Stream>>,
    writer: Mutex<WriteHalf<Stream>>,
    /// The SSH connection a forwarded one goes through: closed with it.
    ssh: Mutex<Option<SftpProvider>>,
    closed: AtomicBool,
    sent: AtomicU64,
    received: AtomicU64,
}

fn open() -> &'static std::sync::Mutex<HashMap<String, Arc<Sock>>> {
    static OPEN: OnceLock<std::sync::Mutex<HashMap<String, Arc<Sock>>>> = OnceLock::new();
    OPEN.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

fn get(owner: &str, id: &str) -> Result<Arc<Sock>, String> {
    let map = open().lock().map_err(|_| "busy".to_string())?;
    match map.get(id) {
        Some(s) if s.owner == owner => Ok(s.clone()),
        _ => Err("That connection is closed (connect again)".into()),
    }
}

/// The words the frontend reads to ask the person about an address on this computer or the local network.
pub const LOCAL_ADDRESS: &str = "LOCAL_ADDRESS";

/// A host and port a plugin may name: a name or an address, no spaces or controls.
pub fn check_target(host: &str, port: u16) -> Result<(), String> {
    if host.is_empty() || host.len() > 253 || host.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '/' | '@' | '?' | '#')) {
        return Err(format!("Not a host name or address: {:?}", host));
    }
    if port == 0 {
        return Err("Give the port (1–65535)".into());
    }
    Ok(())
}

/// The addresses of `host`, and the one to use: refused (asked for) when any is on this computer or the local network.
pub async fn resolve(host: &str, port: u16, allow_local: bool) -> Result<std::net::SocketAddr, String> {
    let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host, port)).await.map_err(|e| format!("Could not find {}: {}", host, e))?.collect();
    let first = *addrs.first().ok_or_else(|| format!("Could not find {}", host))?;
    if let Some(private) = addrs.iter().find(|a| is_private(a.ip())) {
        if !allow_local {
            return Err(format!("{} {}:{} {}", LOCAL_ADDRESS, host, port, private.ip()));
        }
        return Ok(*private);
    }
    Ok(first)
}

async fn tls(stream: Stream, name: &str, insecure: bool) -> Result<Stream, String> {
    let connector = native_tls::TlsConnector::builder()
        .danger_accept_invalid_certs(insecure)
        .danger_accept_invalid_hostnames(insecure)
        .build()
        .map_err(|e| format!("TLS: {}", e))?;
    let connector = tokio_native_tls::TlsConnector::from(connector);
    let s = tokio::time::timeout(CONNECT_TIMEOUT, connector.connect(name, stream))
        .await
        .map_err(|_| "TLS: the server did not answer in time".to_string())?
        .map_err(|e| format!("TLS with {} failed: {} (a self-signed certificate needs insecureTls)", name, e))?;
    Ok(Box::new(s))
}

/// Connect: directly (the name looked up once, a local address only when allowed) or through `ssh`.
#[tauri::command]
pub async fn net_connect(state: State<'_, AppState>, owner: String, spec: NetSpec, ssh: Option<SshCredentials>) -> Result<NetInfo, String> {
    check_target(&spec.host, spec.port)?;
    {
        let map = open().lock().map_err(|_| "busy".to_string())?;
        if map.values().filter(|s| s.owner == owner).count() >= MAX_PER_PLUGIN {
            return Err(format!("A plugin may hold {} connections at once: close some first", MAX_PER_PLUGIN));
        }
    }
    let (stream, provider, remote): (Stream, Option<SftpProvider>, String) = match &ssh {
        Some(creds) => {
            let provider = connect_ssh(&state, creds).await?;
            let ch = match provider.open_direct_tcpip(&spec.host, spec.port).await {
                Ok(c) => c,
                Err(e) => {
                    let mut p = provider;
                    let _ = p.disconnect().await;
                    return Err(crate::commands::database::forwarding_reason(&e.to_string(), &spec.host, spec.port));
                }
            };
            (Box::new(ch), Some(provider), format!("{}:{} through the SSH server", spec.host, spec.port))
        }
        None => {
            let addr = resolve(&spec.host, spec.port, spec.allow_local).await?;
            let tcp = tokio::time::timeout(CONNECT_TIMEOUT, tokio::net::TcpStream::connect(addr))
                .await
                .map_err(|_| format!("{}:{} did not answer in time", spec.host, spec.port))?
                .map_err(|e| format!("Could not connect to {}:{}: {}", spec.host, spec.port, e))?;
            let _ = tcp.set_nodelay(true);
            let shown = if addr.ip().to_string() == spec.host { format!("{}:{}", spec.host, spec.port) } else { format!("{}:{} ({})", spec.host, spec.port, addr.ip()) };
            (Box::new(tcp), None, shown)
        }
    };
    let stream = if spec.tls || spec.insecure_tls { tls(stream, spec.server_name.as_deref().unwrap_or(&spec.host), spec.insecure_tls).await? } else { stream };
    let (r, w) = tokio::io::split(stream);
    let id = format!("net-{}", uuid::Uuid::new_v4().simple());
    info!("Plugin {} connected to {}{}", owner, remote, if spec.tls || spec.insecure_tls { " (TLS)" } else { "" });
    let info = NetInfo { id: id.clone(), remote: remote.clone(), tls: spec.tls || spec.insecure_tls, tunnel: ssh.is_some() };
    let sock = Sock { owner, remote, reader: Mutex::new(r), writer: Mutex::new(w), ssh: Mutex::new(provider), closed: AtomicBool::new(false), sent: AtomicU64::new(0), received: AtomicU64::new(0) };
    open().lock().map_err(|_| "busy".to_string())?.insert(id, Arc::new(sock));
    Ok(info)
}

/// Read what has come (up to `max` bytes), waiting up to `wait_ms` for something: empty when nothing came.
#[tauri::command]
pub async fn net_read(owner: String, id: String, max: Option<usize>, wait_ms: Option<u64>) -> Result<NetRead, String> {
    let s = get(&owner, &id)?;
    if s.closed.load(Ordering::Relaxed) {
        return Ok(NetRead { data: String::new(), closed: true });
    }
    let mut buf = vec![0u8; max.unwrap_or(DEFAULT_READ).clamp(1, MAX_READ)];
    let wait = Duration::from_millis(wait_ms.unwrap_or(10_000).min(120_000));
    let mut r = s.reader.lock().await;
    match tokio::time::timeout(wait, r.read(&mut buf)).await {
        Err(_) => Ok(NetRead { data: String::new(), closed: false }),
        Ok(Ok(0)) => {
            s.closed.store(true, Ordering::Relaxed);
            Ok(NetRead { data: String::new(), closed: true })
        }
        Ok(Ok(n)) => {
            s.received.fetch_add(n as u64, Ordering::Relaxed);
            Ok(NetRead { data: base64::engine::general_purpose::STANDARD.encode(&buf[..n]), closed: false })
        }
        Ok(Err(e)) => {
            s.closed.store(true, Ordering::Relaxed);
            Err(format!("The connection to {} broke: {}", s.remote, e))
        }
    }
}

/// Send bytes (base64), all of them.
#[tauri::command]
pub async fn net_write(owner: String, id: String, data: String) -> Result<usize, String> {
    let s = get(&owner, &id)?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).map_err(|_| "Not base64".to_string())?;
    if bytes.len() > MAX_WRITE {
        return Err("At most 16 MB at a time".into());
    }
    let mut w = s.writer.lock().await;
    w.write_all(&bytes).await.map_err(|e| format!("Could not send to {}: {}", s.remote, e))?;
    w.flush().await.map_err(|e| format!("Could not send to {}: {}", s.remote, e))?;
    s.sent.fetch_add(bytes.len() as u64, Ordering::Relaxed);
    Ok(bytes.len())
}

async fn close_sock(s: Arc<Sock>) {
    s.closed.store(true, Ordering::Relaxed);
    let _ = s.writer.lock().await.shutdown().await;
    if let Some(mut p) = s.ssh.lock().await.take() {
        let _ = p.disconnect().await;
    }
    info!("Plugin {} closed {} ({} bytes sent, {} received)", s.owner, s.remote, s.sent.load(Ordering::Relaxed), s.received.load(Ordering::Relaxed));
}

#[tauri::command]
pub async fn net_close(owner: String, id: String) -> Result<(), String> {
    let s = {
        let mut map = open().lock().map_err(|_| "busy".to_string())?;
        match map.get(&id) {
            Some(s) if s.owner == owner => map.remove(&id),
            _ => None,
        }
    };
    if let Some(s) = s {
        close_sock(s).await;
    }
    Ok(())
}

/// A plugin turned off or removed: its connections close.
#[tauri::command]
pub async fn net_close_owner(owner: String) -> Result<(), String> {
    let mine: Vec<Arc<Sock>> = {
        let mut map = open().lock().map_err(|_| "busy".to_string())?;
        let keys: Vec<String> = map.iter().filter(|(_, s)| s.owner == owner).map(|(k, _)| k.clone()).collect();
        keys.into_iter().filter_map(|k| map.remove(&k)).collect()
    };
    for s in mine {
        close_sock(s).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets_a_plugin_may_name() {
        assert!(check_target("redis.example.com", 6380).is_ok());
        assert!(check_target("10.0.0.5", 6379).is_ok());
        assert!(check_target("", 1).is_err());
        assert!(check_target("a b", 1).is_err());
        assert!(check_target("user@host", 22).is_err());
        assert!(check_target("host", 0).is_err());
    }

    #[tokio::test]
    async fn local_addresses_only_when_allowed() {
        let e = resolve("127.0.0.1", 6379, false).await.unwrap_err();
        assert!(e.starts_with("LOCAL_ADDRESS 127.0.0.1:6379 127.0.0.1"), "{}", e);
        assert!(resolve("localhost", 6379, false).await.unwrap_err().starts_with(LOCAL_ADDRESS));
        assert_eq!(resolve("127.0.0.1", 6379, true).await.unwrap().to_string(), "127.0.0.1:6379");
    }

    /// A connection to a server here (an echo server), allowed as a local address: write, read, close.
    #[tokio::test]
    async fn write_read_close_with_an_echo_server() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 64];
            let n = s.read(&mut buf).await.unwrap();
            s.write_all(&buf[..n].to_ascii_uppercase()).await.unwrap();
        });
        let addr = resolve("127.0.0.1", port, true).await.unwrap();
        let tcp = tokio::net::TcpStream::connect(addr).await.unwrap();
        let (r, w) = tokio::io::split(Box::new(tcp) as Stream);
        let sock = Sock { owner: "p".into(), remote: "echo".into(), reader: Mutex::new(r), writer: Mutex::new(w), ssh: Mutex::new(None), closed: AtomicBool::new(false), sent: AtomicU64::new(0), received: AtomicU64::new(0) };
        open().lock().unwrap().insert("s1".into(), Arc::new(sock));
        assert!(get("other", "s1").is_err(), "another plugin's connection");
        assert_eq!(net_write("p".into(), "s1".into(), base64::engine::general_purpose::STANDARD.encode(b"ping")).await.unwrap(), 4);
        let r = net_read("p".into(), "s1".into(), None, Some(5000)).await.unwrap();
        assert_eq!(base64::engine::general_purpose::STANDARD.decode(r.data).unwrap(), b"PING");
        let end = net_read("p".into(), "s1".into(), None, Some(5000)).await.unwrap();
        assert!(end.closed, "the server closed it");
        net_close_owner("p".into()).await.unwrap();
        assert!(get("p", "s1").is_err());
    }

    /// TLS with a public server (FP_NET_TLS=1, needs the internet): an HTTP request over it.
    #[tokio::test]
    async fn tls_to_a_public_server() {
        if std::env::var("FP_NET_TLS").is_err() {
            return;
        }
        let addr = resolve("example.com", 443, false).await.unwrap();
        let tcp = tokio::net::TcpStream::connect(addr).await.unwrap();
        let mut s = tls(Box::new(tcp), "example.com", false).await.unwrap();
        s.write_all(b"HEAD / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n").await.unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        assert!(out.starts_with("HTTP/1.1 "), "{}", out);
        assert!(tls(Box::new(tokio::net::TcpStream::connect(addr).await.unwrap()), "not-example.org", false).await.is_err(), "the name is checked");
    }
}
