//! FTP / FTPS provider built on suppaftp.
//!
//! Design notes:
//! * The *control* connection (kept in `stream`) is used for browsing and
//!   metadata. File transfers run on separate *transfer* connections taken
//!   from a small pool, like FileZilla and WinSCP do, so the file list stays
//!   responsive while uploads and downloads are running. If the server refuses
//!   extra connections we fall back to the control connection.
//! * Transfers are driven by a background task, but every error (failed
//!   RETR/STOR, `552 quota exceeded` on the final response, …) is reported to
//!   the caller: setup errors when the stream is opened, completion errors at
//!   EOF (reads) or on `shutdown()` (writes).
//! * FTPS supports explicit TLS (AUTH TLS, port 21, default) and implicit TLS
//!   (port 990 or `ftps_mode=implicit`).

use async_trait::async_trait;
use std::future::Future;
use std::pin::Pin;
use std::str::FromStr;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, DuplexStream, ReadBuf};
use tokio::sync::{oneshot, Mutex, OwnedMutexGuard};
use tracing::{debug, info, instrument, warn};

use suppaftp::async_native_tls::TlsConnector;
use suppaftp::list::File as FtpFile;
use suppaftp::types::FileType;
use suppaftp::AsyncFtpStream;
use suppaftp::AsyncNativeTlsConnector;
use suppaftp::AsyncNativeTlsFtpStream;
use suppaftp::Status;
use tokio_util::compat::FuturesAsyncReadCompatExt;
use tokio_util::compat::FuturesAsyncWriteCompatExt;

use super::{
    ConnectionConfig, EntryType, Protocol, ProviderCapabilities, ProviderError, ReadStream,
    RemoteEntry, TransferProvider, WriteStream,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
/// Idle transfer connections kept for reuse.
const MAX_POOLED_CONNECTIONS: usize = 4;
/// Idle transfer connections are closed after this long: many servers allow
/// only a few connections per user, and an idle one blocks other clients (and
/// FilePilot's own syncs) from connecting.
const POOL_IDLE_TTL: Duration = Duration::from_secs(10);
/// How often idle transfer connections are checked.
const POOL_CHECK_INTERVAL: Duration = Duration::from_secs(5);
/// NOOP on the control connection every this many checks (30 s).
const KEEPALIVE_EVERY_CHECKS: u32 = 6;
const PIPE_BUFFER: usize = 256 * 1024;

/// Enum wrapping the active FTP connection, which can be plain or secure (FTPS).
pub enum FtpActiveStream {
    Plain(AsyncFtpStream),
    Secure(AsyncNativeTlsFtpStream),
}

/// Run the same code against either stream variant.
macro_rules! with_ftp {
    ($stream:expr, $s:ident => $body:expr) => {
        match $stream {
            FtpActiveStream::Plain($s) => $body,
            FtpActiveStream::Secure($s) => $body,
        }
    };
}

impl FtpActiveStream {
    async fn pwd(&mut self) -> Result<String, suppaftp::FtpError> {
        with_ftp!(self, s => s.pwd().await)
    }
    async fn quit(&mut self) -> Result<(), suppaftp::FtpError> {
        with_ftp!(self, s => s.quit().await)
    }
    async fn noop(&mut self) -> Result<(), suppaftp::FtpError> {
        with_ftp!(self, s => s.noop().await)
    }
    async fn site(&mut self, command: &str) -> Result<(), suppaftp::FtpError> {
        with_ftp!(self, s => s.site(command).await.map(|_| ()))
    }
    async fn list(&mut self, pathname: Option<&str>) -> Result<Vec<String>, suppaftp::FtpError> {
        with_ftp!(self, s => s.list(pathname).await)
    }
    async fn mlsd(&mut self, pathname: Option<&str>) -> Result<Vec<String>, suppaftp::FtpError> {
        with_ftp!(self, s => s.mlsd(pathname).await)
    }
    async fn mkdir(&mut self, path: &str) -> Result<(), suppaftp::FtpError> {
        with_ftp!(self, s => s.mkdir(path).await)
    }
    async fn rmdir(&mut self, path: &str) -> Result<(), suppaftp::FtpError> {
        with_ftp!(self, s => s.rmdir(path).await)
    }
    async fn size(&mut self, path: &str) -> Result<usize, suppaftp::FtpError> {
        with_ftp!(self, s => s.size(path).await)
    }
    async fn mdtm(&mut self, path: &str) -> Result<chrono::NaiveDateTime, suppaftp::FtpError> {
        with_ftp!(self, s => s.mdtm(path).await)
    }
    async fn cwd(&mut self, path: &str) -> Result<(), suppaftp::FtpError> {
        with_ftp!(self, s => s.cwd(path).await)
    }
    async fn rm(&mut self, path: &str) -> Result<(), suppaftp::FtpError> {
        with_ftp!(self, s => s.rm(path).await)
    }
    async fn rename(&mut self, from: &str, to: &str) -> Result<(), suppaftp::FtpError> {
        with_ftp!(self, s => s.rename(from, to).await)
    }
    async fn binary(&mut self) -> Result<(), suppaftp::FtpError> {
        with_ftp!(self, s => s.transfer_type(FileType::Binary).await)
    }
}

/// Everything needed to open additional connections to the same server.
#[derive(Clone)]
struct FtpSessionConfig {
    /// Server name used for TLS verification (SNI).
    tls_domain: String,
    connect_host: String,
    connect_port: u16,
    username: String,
    password: String,
    secure: bool,
    implicit_tls: bool,
    accept_invalid_certs: bool,
    /// Connection goes through a proxy tunnel: no extra pooled connections.
    via_proxy: bool,
    /// Proxy and real server for data connections (passive mode). The
    /// control connection reaches the server through a local tunnel, so the
    /// address the server announces must be reached through the proxy too.
    proxy: Option<(super::proxy::ProxyConfig, String)>,
}

type PassiveFuture = Pin<Box<dyn Future<Output = suppaftp::FtpResult<async_std::net::TcpStream>> + Send + Sync>>;

/// Data-connection builder that goes through the proxy to the real server,
/// at the port the server announced (its IP may be a tunnel or NAT address).
fn proxied_data_connection(
    proxy: super::proxy::ProxyConfig,
    host: String,
) -> impl Fn(std::net::SocketAddr) -> PassiveFuture + Send + Sync + 'static {
    move |addr: std::net::SocketAddr| {
        let proxy = proxy.clone();
        let host = host.clone();
        // Run on a tokio task: the returned future must be Sync.
        let task = tokio::spawn(async move {
            let stream = super::proxy::connect_via_proxy(&proxy, &host, addr.port()).await?;
            stream.into_std()
        });
        Box::pin(async move {
            let std_stream = task
                .await
                .map_err(|e| suppaftp::FtpError::ConnectionError(std::io::Error::other(e.to_string())))?
                .map_err(suppaftp::FtpError::ConnectionError)?;
            Ok(async_std::net::TcpStream::from(std_stream))
        }) as PassiveFuture
    }
}

async fn open_session(cfg: &FtpSessionConfig) -> Result<FtpActiveStream, ProviderError> {
    let addr = (cfg.connect_host.as_str(), cfg.connect_port);
    let connect = async {
        if cfg.secure {
            let connector = AsyncNativeTlsConnector::from(
                TlsConnector::new().danger_accept_invalid_certs(cfg.accept_invalid_certs),
            );
            let ftp = if cfg.implicit_tls {
                let ftp = AsyncNativeTlsFtpStream::connect_secure_implicit(addr, connector, &cfg.tls_domain)
                    .await
                    .map_err(|e| ProviderError::ConnectionFailed(format!("FTPS (implicit TLS) connect: {}", e)))?;
                match &cfg.proxy {
                    Some((p, host)) => ftp.passive_stream_builder(proxied_data_connection(p.clone(), host.clone())),
                    None => ftp,
                }
            } else {
                let ftp = AsyncNativeTlsFtpStream::connect(addr)
                    .await
                    .map_err(|e| ProviderError::ConnectionFailed(format!("FTP connect: {}", e)))?;
                let ftp = match &cfg.proxy {
                    Some((p, host)) => ftp.passive_stream_builder(proxied_data_connection(p.clone(), host.clone())),
                    None => ftp,
                };
                ftp
                    .into_secure(connector, &cfg.tls_domain)
                    .await
                    .map_err(|e| {
                        let msg = e.to_string();
                        let hint = if msg.to_lowercase().contains("certificate") {
                            " — the server certificate is not trusted; enable \"Accept self-signed certificate\" only if you trust this server"
                        } else {
                            ""
                        };
                        ProviderError::ConnectionFailed(format!("FTPS TLS handshake: {}{}", msg, hint))
                    })?
            };
            Ok::<_, ProviderError>(FtpActiveStream::Secure(ftp))
        } else {
            let ftp = AsyncFtpStream::connect(addr)
                .await
                .map_err(|e| ProviderError::ConnectionFailed(format!("FTP connect: {}", e)))?;
            let ftp = match &cfg.proxy {
                Some((p, host)) => ftp.passive_stream_builder(proxied_data_connection(p.clone(), host.clone())),
                None => ftp,
            };
            Ok(FtpActiveStream::Plain(ftp))
        }
    };

    let mut stream = tokio::time::timeout(CONNECT_TIMEOUT, connect)
        .await
        .map_err(|_| ProviderError::ConnectionFailed(format!(
            "Timed out connecting to {}:{}",
            cfg.connect_host, cfg.connect_port
        )))??;

    with_ftp!(&mut stream, s => {
        // Servers behind NAT often announce a private address in their PASV
        // reply; connect to the control connection's address instead.
        s.set_passive_nat_workaround(true);
        s.login(cfg.username.as_str(), cfg.password.as_str())
            .await
            .map_err(|e| ProviderError::AuthenticationFailed(format!("FTP login: {}", e)))?;
        // Best effort: UTF-8 file names (RFC 2640). Ignored by servers that
        // always use UTF-8 or don't support it.
        let _ = s.custom_command("OPTS UTF8 ON", &[Status::CommandOk, Status::CommandNotImplemented]).await;
    });
    stream
        .binary()
        .await
        .map_err(|e| ProviderError::Protocol(format!("TYPE I: {}", e)))?;
    Ok(stream)
}

/// A connection borrowed for one transfer.
enum SessionHandle {
    /// Dedicated transfer connection (returned to the pool afterwards).
    Owned(FtpActiveStream),
    /// The shared control connection, locked for the whole transfer.
    Shared(OwnedMutexGuard<FtpActiveStream>),
}

impl SessionHandle {
    fn stream(&mut self) -> &mut FtpActiveStream {
        match self {
            SessionHandle::Owned(s) => s,
            SessionHandle::Shared(g) => g,
        }
    }
}

/// Idle transfer connections, with when each was last used.
type Pool = Arc<std::sync::Mutex<Vec<(FtpActiveStream, Instant)>>>;

fn release(pool: &Pool, handle: SessionHandle, healthy: bool) {
    if let SessionHandle::Owned(stream) = handle {
        if healthy {
            let mut idle = pool.lock().unwrap_or_else(|e| e.into_inner());
            if idle.len() < MAX_POOLED_CONNECTIONS {
                idle.push((stream, Instant::now()));
            }
        }
    }
}

/// The server refused a connection because it has too many (421, "too many
/// users", "the maximum").
fn too_many_connections(e: &ProviderError) -> bool {
    let m = e.to_string().to_lowercase();
    m.contains("421") || m.contains("too many") || m.contains("(the maximum)")
}

/// Open the main connection. A server at its connection limit is asked again
/// a few times (about 20 s), as connections close: FilePilot's own idle
/// transfer connections close after POOL_IDLE_TTL.
async fn open_session_patiently(cfg: &FtpSessionConfig) -> Result<FtpActiveStream, ProviderError> {
    let mut wait = Duration::from_secs(2);
    let mut attempt = 1;
    loop {
        match open_session(cfg).await {
            Err(e) if attempt < 5 && too_many_connections(&e) => {
                warn!("{}: the server has too many connections ({}); trying again in {:?}", cfg.connect_host, e, wait);
                tokio::time::sleep(wait).await;
                wait += Duration::from_secs(2);
                attempt += 1;
            }
            other => return other,
        }
    }
}

/// FTP/FTPS provider using suppaftp.
pub struct FtpProvider {
    protocol: Protocol,
    stream: Option<Arc<Mutex<FtpActiveStream>>>,
    tunnel_shutdown: Option<tokio::sync::oneshot::Sender<()>>,
    session_cfg: Option<FtpSessionConfig>,
    pool: Pool,
    /// Set once the server refused an extra connection, to stop retrying.
    pool_disabled: Arc<std::sync::atomic::AtomicBool>,
    /// Set once MLSD failed: list with LIST from then on.
    no_mlsd: Arc<std::sync::atomic::AtomicBool>,
    /// The folder the server put us in at login. FTP's working directory
    /// moves with every listing, so "." is resolved from here, not from it
    /// (the bin once landed in whatever folder was listed last).
    home: Option<String>,
    /// Permissions for what this connection makes (its settings).
    new_modes: super::NewItemModes,
    /// How far the server's clock is ahead of UTC, in minutes: LIST shows
    /// times in the server's time zone (MLSD and MDTM give UTC). Set in the
    /// connection's settings, else found out from one file (see `detect_offset`).
    time_offset: Arc<std::sync::Mutex<Option<i64>>>,
    /// The offset was set by hand, or finding it out was already tried.
    offset_settled: Arc<std::sync::atomic::AtomicBool>,
}

/// The time zone setting: minutes ahead of UTC ("330", "-480"), or nothing for "find out".
fn offset_option(options: &std::collections::HashMap<String, String>) -> Option<i64> {
    options.get("ftp_time_offset").and_then(|v| v.trim().parse::<i64>().ok()).filter(|m| m.abs() <= 14 * 60)
}

/// The server's offset from a file's LIST time (its local clock, to the
/// minute) and its MDTM time (UTC): whole quarter hours, within ±14 h.
fn detect_offset(listed: chrono::DateTime<chrono::Utc>, utc: chrono::DateTime<chrono::Utc>) -> Option<i64> {
    let minutes = (listed - utc).num_seconds() as f64 / 60.0;
    let quarters = (minutes / 15.0).round() as i64;
    let offset = quarters * 15;
    // LIST drops the seconds: what is left over must be under a couple of minutes.
    ((minutes - offset as f64).abs() <= 2.0 && offset.abs() <= 14 * 60).then_some(offset)
}

impl FtpProvider {
    pub fn new(protocol: Protocol) -> Self {
        Self {
            protocol,
            stream: None,
            tunnel_shutdown: None,
            session_cfg: None,
            pool: Arc::new(std::sync::Mutex::new(Vec::new())),
            pool_disabled: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            no_mlsd: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            home: None,
            new_modes: Default::default(),
            time_offset: Arc::new(std::sync::Mutex::new(None)),
            offset_settled: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        }
    }

    fn stream(&self) -> Result<&Arc<Mutex<FtpActiveStream>>, ProviderError> {
        self.stream.as_ref().ok_or(ProviderError::NotConnected)
    }

    /// Borrow a connection for a data transfer.
    async fn acquire(&self) -> Result<SessionHandle, ProviderError> {
        let cfg = self.session_cfg.as_ref().ok_or(ProviderError::NotConnected)?;
        let use_pool = !cfg.via_proxy && !self.pool_disabled.load(std::sync::atomic::Ordering::Relaxed);

        if use_pool {
            loop {
                let candidate = self.pool.lock().unwrap_or_else(|e| e.into_inner()).pop();
                match candidate {
                    Some((mut s, _)) => {
                        if s.noop().await.is_ok() {
                            return Ok(SessionHandle::Owned(s));
                        }
                    }
                    None => break,
                }
            }
            match open_session(cfg).await {
                Ok(s) => return Ok(SessionHandle::Owned(s)),
                Err(e) => {
                    warn!("Could not open a separate FTP transfer connection ({}); using the control connection", e);
                    self.pool_disabled.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            }
        }
        Ok(SessionHandle::Shared(self.stream()?.clone().lock_owned().await))
    }

    async fn stat_inner(ftp: &mut FtpActiveStream, path: &str) -> Result<RemoteEntry, ProviderError> {
        let trimmed = if path.len() > 1 { path.trim_end_matches('/') } else { path };
        let name = trimmed.rsplit('/').next().unwrap_or(trimmed).to_string();

        // SIZE only works in binary mode on many servers (vsftpd, ProFTPD).
        let _ = ftp.binary().await;
        if let Ok(size) = ftp.size(trimmed).await {
            let modified = ftp
                .mdtm(trimmed)
                .await
                .ok()
                .map(|ndt| chrono::DateTime::<chrono::Utc>::from_naive_utc_and_offset(ndt, chrono::Utc));
            return Ok(RemoteEntry {
                name,
                path: trimmed.to_string(),
                entry_type: EntryType::File,
                size: Some(size as u64),
                modified,
                permissions: Some("-rw-r--r--".to_string()),
                owner: None,
                group: None,
            });
        }

        // A directory if we can change into it.
        let current = ftp.pwd().await.unwrap_or_else(|_| "/".to_string());
        if ftp.cwd(trimmed).await.is_ok() {
            let _ = ftp.cwd(&current).await;
            return Ok(RemoteEntry {
                name,
                path: trimmed.to_string(),
                entry_type: EntryType::Directory,
                size: None,
                modified: None,
                permissions: Some("drwxr-xr-x".to_string()),
                owner: None,
                group: None,
            });
        }

        // Last resort for servers without SIZE: look the name up in the parent listing.
        let parent = match trimmed.rfind('/') {
            Some(0) => "/".to_string(),
            Some(idx) => trimmed[..idx].to_string(),
            None => current.clone(),
        };
        if let Ok(lines) = ftp.list(Some(&parent)).await {
            for line in lines {
                if let Ok(file) = FtpFile::from_str(&line) {
                    if file.name() == name {
                        return Ok(entry_from_listing(&file, &line, trimmed));
                    }
                }
            }
        }

        Err(ProviderError::NotFound(path.to_string()))
    }
}

fn join_remote(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{}{}", dir, name)
    } else {
        format!("{}/{}", dir, name)
    }
}

fn entry_from_listing(file: &FtpFile, line: &str, full_path: &str) -> RemoteEntry {
    let is_dir = file.is_directory();
    // "lrwxrwxrwx … current -> releases/42": a link (opened like a folder
    // when it leads to one; a folder upload leaves links to folders out).
    let is_link = file.is_symlink() || line.trim_start().starts_with('l');
    RemoteEntry {
        name: file.name().to_string(),
        path: full_path.to_string(),
        entry_type: if is_link { EntryType::Symlink } else if is_dir { EntryType::Directory } else { EntryType::File },
        size: if is_dir || is_link { None } else { Some(file.size() as u64) },
        modified: Some(listed_time(chrono::DateTime::<chrono::Utc>::from(file.modified()), line, chrono::Utc::now())),
        permissions: parse_ftp_permissions(line).or_else(|| {
            Some(if is_dir { "drwxr-xr-x".to_string() } else { "-rw-r--r--".to_string() })
        }),
        owner: list_owner(line).map(|(o, _)| o),
        group: list_owner(line).map(|(_, g)| g),
    }
}

/// A LIST line with a time of day ("Dec 18 01:52"), not only a year.
fn line_has_time(line: &str) -> bool {
    line.split_whitespace().any(|w| w.len() == 5 && w.as_bytes()[2] == b':' && w.chars().filter(|c| c.is_ascii_digit()).count() == 4)
}

/// LIST gives recent files a date without a year ("Dec 18 01:52"), which the
/// parser puts in the current year: in January that is in the future. Like
/// `ls`, such a date more than a day ahead is last year's.
fn listed_time(t: chrono::DateTime<chrono::Utc>, line: &str, now: chrono::DateTime<chrono::Utc>) -> chrono::DateTime<chrono::Utc> {
    use chrono::Datelike;
    let yearless = line.split_whitespace().any(|w| w.len() == 5 && w.as_bytes()[2] == b':' && w.chars().filter(|c| c.is_ascii_digit()).count() == 4);
    if yearless && t > now + chrono::Duration::days(1) {
        if let Some(earlier) = t.with_year(t.year() - 1) {
            return earlier;
        }
    }
    t
}

/// Owner and group from a Unix-style LIST line:
/// `-rw-r--r--   1 www-data www-data  1234 Dec 18 01:52 index.php`.
fn list_owner(line: &str) -> Option<(String, String)> {
    let mut fields = line.split_whitespace();
    let mode = fields.next()?;
    if mode.len() < 10 || !"-dlcbps".contains(&mode[..1]) {
        return None;
    }
    let _links = fields.next()?.parse::<u64>().ok()?;
    let owner = fields.next()?.to_string();
    let group = fields.next()?.to_string();
    Some((owner, group))
}

/// One line of an MLSD reply (RFC 3659), e.g.
/// `type=file;size=12;modify=20241218015200;unix.mode=0644; a b.txt`:
/// facts separated by `;`, then a space and the name (which may contain
/// spaces and `;`). None for the folder itself, its parent and odd lines.
fn parse_mlsd_line(line: &str, dir: &str) -> Option<RemoteEntry> {
    let line = line.trim_end_matches(['\r', '\n']);
    let (facts, name) = line.split_once(' ')?;
    if name.is_empty() || name == "." || name == ".." {
        return None;
    }
    let (mut kind, mut size, mut modified, mut mode) = (None, None, None, None);
    let (mut owner, mut group) = (None::<String>, None::<String>);
    for fact in facts.split(';') {
        let Some((key, value)) = fact.split_once('=') else { continue };
        match key.to_ascii_lowercase().as_str() {
            "type" => kind = Some(value.to_ascii_lowercase()),
            "size" | "sizd" => size = value.parse::<u64>().ok(),
            "modify" => {
                modified = value
                    .get(..14)
                    .and_then(|t| chrono::NaiveDateTime::parse_from_str(t, "%Y%m%d%H%M%S").ok())
                    .map(|t| chrono::DateTime::<chrono::Utc>::from_naive_utc_and_offset(t, chrono::Utc))
            }
            "unix.mode" => mode = u32::from_str_radix(value, 8).ok(),
            // Names win over ids (ProFTPD sends both).
            "unix.ownername" => owner = Some(value.to_string()),
            "unix.owner" | "unix.uid" if owner.is_none() => owner = Some(value.to_string()),
            "unix.groupname" => group = Some(value.to_string()),
            "unix.group" | "unix.gid" if group.is_none() => group = Some(value.to_string()),
            _ => {}
        }
    }
    let entry_type = match kind?.as_str() {
        "cdir" | "pdir" => return None,
        "dir" => EntryType::Directory,
        "file" => EntryType::File,
        k if k == "link" || k.starts_with("os.unix=slink") => EntryType::Symlink,
        _ => EntryType::Other,
    };
    let is_dir = entry_type == EntryType::Directory;
    Some(RemoteEntry {
        name: name.to_string(),
        path: join_remote(dir, name),
        entry_type,
        size: if is_dir { None } else { size },
        modified,
        permissions: Some(match mode {
            Some(m) => mode_string(m, is_dir),
            None if is_dir => "drwxr-xr-x".to_string(),
            None => "-rw-r--r--".to_string(),
        }),
        owner,
        group,
    })
}

/// "drwxr-x---" from a Unix mode.
fn mode_string(mode: u32, is_dir: bool) -> String {
    let mut s = String::with_capacity(10);
    s.push(if is_dir { 'd' } else { '-' });
    for shift in [6, 3, 0] {
        let bits = (mode >> shift) & 0o7;
        s.push(if bits & 4 != 0 { 'r' } else { '-' });
        s.push(if bits & 2 != 0 { 'w' } else { '-' });
        s.push(if bits & 1 != 0 { 'x' } else { '-' });
    }
    s
}

/// Reader that surfaces the background transfer's final status at EOF.
struct CompletionReader {
    inner: DuplexStream,
    done: Option<oneshot::Receiver<Result<(), String>>>,
}

impl AsyncRead for CompletionReader {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        if buf.remaining() == 0 {
            return Poll::Ready(Ok(()));
        }
        let before = buf.filled().len();
        match Pin::new(&mut self.inner).poll_read(cx, buf) {
            Poll::Pending => return Poll::Pending,
            Poll::Ready(Err(e)) => return Poll::Ready(Err(e)),
            Poll::Ready(Ok(())) => {}
        }
        if buf.filled().len() > before {
            return Poll::Ready(Ok(()));
        }
        // EOF on the pipe: report how the server-side transfer ended.
        if let Some(rx) = self.done.as_mut() {
            let res = match Pin::new(rx).poll(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(r) => r,
            };
            self.done = None;
            match res {
                Ok(Ok(())) => {}
                Ok(Err(msg)) => return Poll::Ready(Err(std::io::Error::other(msg))),
                Err(_) => {
                    return Poll::Ready(Err(std::io::Error::other("FTP download task ended unexpectedly")))
                }
            }
        }
        Poll::Ready(Ok(()))
    }
}

use super::completion::CompletionWriter;

#[async_trait]
impl TransferProvider for FtpProvider {
    fn name(&self) -> &str {
        match self.protocol {
            Protocol::Ftp => "FTP",
            Protocol::Ftps => "FTPS",
            _ => "FTP/FTPS",
        }
    }

    fn protocol(&self) -> Protocol {
        self.protocol
    }

    fn new_item_modes(&self) -> super::NewItemModes {
        self.new_modes.clone()
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            can_resume: true,
            // REST + STOR continues a partial upload.
            can_append: true,
            can_random_write: false,
            atomic_upload: false,
            can_presign: false,
            can_rename: true,
            can_chmod: true,
            can_symlink: false,
            can_set_modified: false,
            can_server_side_copy: false,
            max_parallel: Some(MAX_POOLED_CONNECTIONS as u32),
        }
    }

    #[instrument(skip(self, config), fields(host = %config.host, port = config.effective_port()))]
    async fn connect(&mut self, config: &ConnectionConfig) -> Result<(), ProviderError> {
        self.new_modes = super::NewItemModes::from_options(&config.options);
        let fixed = offset_option(&config.options);
        *self.time_offset.lock().unwrap_or_else(|e| e.into_inner()) = fixed;
        self.offset_settled.store(fixed.is_some(), std::sync::atomic::Ordering::Relaxed);
        let port = config.effective_port();
        let host = config.host.trim().to_string();

        info!("Connecting to {}:{} via {}", host, port, self.name());

        // Check proxy config in options
        let mut target_host = host.clone();
        let mut target_port = port;
        let mut tunnel_shutdown = None;
        let mut data_proxy = None;

        if let (Some(proxy_type_str), Some(proxy_host), Some(proxy_port)) = (
            config.options.get("proxy_type"),
            config.options.get("proxy_host"),
            config.options.get("proxy_port").and_then(|p| p.parse::<u16>().ok()),
        ) {
            let proxy_type = match proxy_type_str.to_lowercase().as_str() {
                "socks5" => Some(super::proxy::ProxyType::Socks5),
                "http" => Some(super::proxy::ProxyType::Http),
                _ => None,
            };
            if let Some(p_type) = proxy_type {
                let p_config = super::proxy::ProxyConfig {
                    proxy_type: p_type,
                    proxy_host: proxy_host.clone(),
                    proxy_port,
                };
                data_proxy = Some((p_config.clone(), host.clone()));
                let (local_addr, shutdown_tx) =
                    super::proxy::start_proxy_tunnel(p_config, host.clone(), port)
                        .await
                        .map_err(|e| ProviderError::ConnectionFailed(format!("Start proxy tunnel: {}", e)))?;

                info!("Proxy tunnel started. Forwarding local {} -> remote {}:{}", local_addr, host, port);
                target_host = local_addr.ip().to_string();
                target_port = local_addr.port();
                tunnel_shutdown = Some(shutdown_tx);
            }
        }

        let secure = self.protocol == Protocol::Ftps;
        let implicit_tls = secure
            && (config.options.get("ftps_mode").map(|m| m == "implicit").unwrap_or(false)
                || (port == 990 && config.options.get("ftps_mode").map(|m| m != "explicit").unwrap_or(true)));

        let cfg = FtpSessionConfig {
            tls_domain: host.clone(),
            connect_host: target_host,
            connect_port: target_port,
            username: config
                .username
                .clone()
                .filter(|u| !u.trim().is_empty())
                .unwrap_or_else(|| "anonymous".to_string()),
            password: config
                .credential_id
                .clone()
                .unwrap_or_else(|| "anonymous@".to_string()),
            secure,
            implicit_tls,
            accept_invalid_certs: config
                .options
                .get("ftps_accept_invalid_certs")
                .map(|v| v == "true")
                .unwrap_or(false),
            via_proxy: tunnel_shutdown.is_some(),
            proxy: data_proxy,
        };

        let active_stream = open_session_patiently(&cfg).await?;

        let stream_arc = Arc::new(Mutex::new(active_stream));
        self.home = stream_arc.lock().await.pwd().await.ok();
        self.stream = Some(stream_arc.clone());
        self.tunnel_shutdown = tunnel_shutdown;
        self.session_cfg = Some(cfg);
        self.pool_disabled.store(false, std::sync::atomic::Ordering::Relaxed);
        self.no_mlsd.store(false, std::sync::atomic::Ordering::Relaxed);

        // Keep the control connection alive, and close transfer connections
        // that have been idle for POOL_IDLE_TTL. Ends when the provider is
        // dropped or disconnected.
        let weak = Arc::downgrade(&stream_arc);
        let pool = self.pool.clone();
        tokio::spawn(async move {
            debug!("Starting FTP keep-alive loop...");
            let mut checks = 0u32;
            loop {
                tokio::time::sleep(POOL_CHECK_INTERVAL).await;
                let Some(stream_arc) = weak.upgrade() else { break };
                checks += 1;
                if checks % KEEPALIVE_EVERY_CHECKS == 0 {
                    if let Ok(mut ftp) = stream_arc.try_lock() {
                        if let Err(e) = ftp.noop().await {
                            debug!("FTP keep-alive NOOP terminated (connection closed): {}", e);
                            break;
                        }
                    }
                }
                drop(stream_arc);
                let stale: Vec<FtpActiveStream> = {
                    let mut idle = pool.lock().unwrap_or_else(|e| e.into_inner());
                    let (keep, stale): (Vec<_>, Vec<_>) =
                        std::mem::take(&mut *idle).into_iter().partition(|(_, since)| since.elapsed() < POOL_IDLE_TTL);
                    *idle = keep;
                    stale.into_iter().map(|(s, _)| s).collect()
                };
                for mut s in stale {
                    let _ = s.quit().await;
                }
            }
            // Gone or disconnected: close what is left.
            let left: Vec<FtpActiveStream> =
                std::mem::take(&mut *pool.lock().unwrap_or_else(|e| e.into_inner())).into_iter().map(|(s, _)| s).collect();
            for mut s in left {
                let _ = s.quit().await;
            }
        });

        info!("FTP/FTPS connection established");
        Ok(())
    }

    async fn disconnect(&mut self) -> Result<(), ProviderError> {
        let idle: Vec<FtpActiveStream> =
            std::mem::take(&mut *self.pool.lock().unwrap_or_else(|e| e.into_inner())).into_iter().map(|(s, _)| s).collect();
        for mut s in idle {
            let _ = s.quit().await;
        }
        if let Some(stream_arc) = self.stream.take() {
            let mut ftp = stream_arc.lock().await;
            let _ = ftp.quit().await;
        }
        if let Some(shutdown) = self.tunnel_shutdown.take() {
            let _ = shutdown.send(());
        }
        self.session_cfg = None;
        self.home = None;
        info!("FTP/FTPS connection closed");
        Ok(())
    }

    async fn is_connected(&self) -> bool {
        match &self.stream {
            // A transfer on the control connection holds the lock: that still
            // means "connected".
            Some(stream_arc) => match stream_arc.try_lock() {
                Ok(mut ftp) => ftp.noop().await.is_ok(),
                Err(_) => true,
            },
            None => false,
        }
    }

    #[instrument(skip(self), level = "debug")]
    async fn resolve_path(&self, path: &str) -> Result<String, ProviderError> {
        if path.starts_with('/') {
            return Ok(path.to_string());
        }
        // "." is the login folder, and other relative paths start there.
        if (path.is_empty() || path == ".") && self.home.is_some() {
            return Ok(self.home.clone().unwrap_or_default());
        }
        let stream_arc = self.stream()?;
        let mut ftp = stream_arc.lock().await;
        if let Some(home) = &self.home {
            ftp.cwd(home).await.map_err(|e| ProviderError::Protocol(format!("cwd: {}", e)))?;
        }
        if !path.is_empty() && path != "." {
            ftp.cwd(path).await.map_err(|e| ProviderError::Protocol(format!("cwd: {}", e)))?;
        }
        ftp.pwd().await.map_err(|e| ProviderError::Protocol(format!("pwd: {}", e)))
    }

    async fn list_dir(&self, path: &str) -> Result<Vec<RemoteEntry>, ProviderError> {
        let stream_arc = self.stream()?;
        let mut ftp = stream_arc.lock().await;

        // CWD + LIST is far more portable than "LIST <path>" (paths with
        // spaces, servers that treat the argument as a glob, …).
        let in_folder = path.is_empty() || path == "." || ftp.cwd(path).await.is_ok();

        let resolved_path = if path.is_empty() || path == "." || !path.starts_with('/') {
            ftp.pwd()
                .await
                .map_err(|e| ProviderError::Protocol(format!("pwd: {}", e)))?
        } else {
            path.to_string()
        };

        // MLSD (RFC 3659) gives exact UTC times; LIST only minutes for recent
        // files, in the server's time zone, which made syncs copy unchanged
        // files again.
        let mut entries = Vec::new();
        let mut listed = false;
        if in_folder && !self.no_mlsd.load(std::sync::atomic::Ordering::Relaxed) {
            match ftp.mlsd(None).await {
                Ok(lines) => {
                    entries = lines.iter().filter_map(|l| parse_mlsd_line(l, &resolved_path)).collect();
                    listed = true;
                }
                Err(e) => {
                    debug!("MLSD not usable here ({}); listing with LIST", e);
                    self.no_mlsd.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            }
        }
        if !listed {
            let lines = if in_folder { ftp.list(None).await } else { ftp.list(Some(path)).await }
                .map_err(|e| ProviderError::Protocol(format!("list: {}", e)))?;
            // "LIST <file>" answers with that file itself: not a folder (a
            // link to a file, opened, must not show as a folder of one).
            if !in_folder {
                let base = path.trim_end_matches('/').rsplit('/').next().unwrap_or(path);
                let parsed: Vec<FtpFile> = lines.iter().filter_map(|l| FtpFile::from_str(l).ok()).collect();
                if parsed.len() == 1 && !parsed[0].is_directory() && parsed[0].name() == base {
                    return Err(ProviderError::Protocol(format!("{} is not a folder", path)));
                }
            }
            let mut recent: Option<(String, chrono::DateTime<chrono::Utc>)> = None;
            for line in lines {
                if let Ok(file) = FtpFile::from_str(&line) {
                    let name = file.name().to_string();
                    if name == "." || name == ".." {
                        continue;
                    }
                    let full_path = join_remote(&resolved_path, &name);
                    let entry = entry_from_listing(&file, &line, &full_path);
                    // A file listed to the minute ("Dec 18 01:52"): good for finding the offset.
                    if recent.is_none() && entry.entry_type == EntryType::File && line_has_time(&line) {
                        if let Some(t) = entry.modified {
                            recent = Some((full_path.clone(), t));
                        }
                    }
                    entries.push(entry);
                }
            }
            // Once per connection: MDTM (UTC) against LIST (the server's clock).
            if !self.offset_settled.load(std::sync::atomic::Ordering::Relaxed) {
                if let Some((file, listed_at)) = recent {
                    self.offset_settled.store(true, std::sync::atomic::Ordering::Relaxed);
                    if let Ok(utc) = ftp.mdtm(&file).await {
                        let found = detect_offset(listed_at, chrono::DateTime::<chrono::Utc>::from_naive_utc_and_offset(utc, chrono::Utc));
                        debug!("FTP server clock offset found: {:?} minutes", found);
                        *self.time_offset.lock().unwrap_or_else(|e| e.into_inner()) = found;
                    }
                }
            }
            // LIST times are the server's local time: back to UTC.
            let offset = *self.time_offset.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(minutes) = offset.filter(|m| *m != 0) {
                for e in &mut entries {
                    if let Some(t) = e.modified {
                        e.modified = Some(t - chrono::Duration::minutes(minutes));
                    }
                }
            }
        }

        entries.sort_by(|a, b| {
            let rank = |e: &RemoteEntry| if e.entry_type == EntryType::Directory { 0 } else { 1 };
            rank(a)
                .cmp(&rank(b))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        Ok(entries)
    }

    async fn mkdir(&self, path: &str, recursive: bool) -> Result<(), ProviderError> {
        let stream_arc = self.stream()?;
        let mut ftp = stream_arc.lock().await;
        if !recursive {
            return ftp
                .mkdir(path)
                .await
                .map_err(|e| ProviderError::Protocol(format!("mkdir: {}", e)));
        }

        let original = ftp.pwd().await.unwrap_or_else(|_| "/".to_string());
        let absolute = path.starts_with('/');
        let mut current = if absolute { String::from("/") } else { String::new() };
        let mut last_err = None;
        for component in path.split('/').filter(|c| !c.is_empty()) {
            if !current.is_empty() && !current.ends_with('/') {
                current.push('/');
            }
            current.push_str(component);
            if ftp.cwd(&current).await.is_err() {
                last_err = ftp.mkdir(&current).await.err();
            } else {
                last_err = None;
            }
        }
        // Verify the final directory exists (it may have raced into existence).
        let exists = ftp.cwd(&current).await.is_ok();
        let _ = ftp.cwd(&original).await;
        match (exists, last_err) {
            (true, _) => Ok(()),
            (false, Some(e)) => Err(ProviderError::Protocol(format!("mkdir {}: {}", path, e))),
            (false, None) => Err(ProviderError::Protocol(format!("mkdir {} failed", path))),
        }
    }

    async fn rmdir(&self, path: &str, recursive: bool) -> Result<(), ProviderError> {
        if recursive {
            let entries = self.list_dir(path).await?;
            for entry in entries {
                match entry.entry_type {
                    EntryType::Directory => Box::pin(self.rmdir(&entry.path, true)).await?,
                    _ => self.delete_file(&entry.path).await?,
                }
            }
        }
        let stream_arc = self.stream()?;
        let mut ftp = stream_arc.lock().await;
        // Make sure we are not inside the directory we delete.
        let _ = ftp.cwd("/").await;
        ftp.rmdir(path)
            .await
            .map_err(|e| ProviderError::Protocol(format!("rmdir: {}", e)))
    }

    async fn stat(&self, path: &str) -> Result<RemoteEntry, ProviderError> {
        let stream_arc = self.stream()?;
        let mut ftp = stream_arc.lock().await;
        Self::stat_inner(&mut ftp, path).await
    }

    async fn read_file(&self, path: &str, offset: u64) -> Result<ReadStream, ProviderError> {
        let mut handle = self.acquire().await?;
        let pool = self.pool.clone();
        let path = path.to_string();
        let (reader, writer) = tokio::io::duplex(PIPE_BUFFER);
        let (ready_tx, ready_rx) = oneshot::channel::<Result<(), String>>();
        let (done_tx, done_rx) = oneshot::channel::<Result<(), String>>();

        tokio::spawn(async move {
            let mut ready_tx = Some(ready_tx);
            let result: Result<(), String> = with_ftp!(handle.stream(), s => async {
                s.transfer_type(FileType::Binary).await.map_err(|e| format!("TYPE I: {}", e))?;
                if offset > 0 {
                    s.resume_transfer(offset as usize).await.map_err(|e| format!("REST {}: {}", offset, e))?;
                }
                let data = s.retr_as_stream(&path).await.map_err(|e| format!("RETR {}: {}", path, e))?;
                if let Some(tx) = ready_tx.take() {
                    let _ = tx.send(Ok(()));
                }
                let mut writer = writer;
                let mut compat = data.compat();
                let copied = tokio::io::copy(&mut compat, &mut writer).await;
                drop(writer);
                let finalized = s.finalize_retr_stream(compat.into_inner()).await;
                copied.map_err(|e| format!("Download interrupted: {}", e))?;
                finalized.map_err(|e| format!("Server reported an error after the download: {}", e))?;
                Ok::<(), String>(())
            }.await);

            if let Some(tx) = ready_tx.take() {
                let _ = tx.send(result.clone());
            }
            release(&pool, handle, result.is_ok());
            let _ = done_tx.send(result);
        });

        match ready_rx.await {
            Ok(Ok(())) => Ok(Box::pin(CompletionReader { inner: reader, done: Some(done_rx) })),
            Ok(Err(e)) => Err(if e.contains("550") {
                ProviderError::NotFound(e)
            } else {
                ProviderError::Protocol(e)
            }),
            Err(_) => Err(ProviderError::Other("FTP download task failed to start".to_string())),
        }
    }

    async fn write_file(
        &self,
        path: &str,
        offset: u64,
        _total_size: Option<u64>,
    ) -> Result<WriteStream, ProviderError> {
        let mut handle = self.acquire().await?;
        let pool = self.pool.clone();
        let path = path.to_string();
        let (writer, reader) = tokio::io::duplex(PIPE_BUFFER);
        let (ready_tx, ready_rx) = oneshot::channel::<Result<(), String>>();
        let (done_tx, done_rx) = oneshot::channel::<Result<(), String>>();

        tokio::spawn(async move {
            let mut ready_tx = Some(ready_tx);
            let result: Result<(), String> = with_ftp!(handle.stream(), s => async {
                s.transfer_type(FileType::Binary).await.map_err(|e| format!("TYPE I: {}", e))?;
                if offset > 0 {
                    s.resume_transfer(offset as usize).await.map_err(|e| format!("REST {}: {}", offset, e))?;
                }
                let data = s.put_with_stream(&path).await.map_err(|e| format!("STOR {}: {}", path, e))?;
                if let Some(tx) = ready_tx.take() {
                    let _ = tx.send(Ok(()));
                }
                let mut reader = reader;
                let mut compat = data.compat_write();
                let copied = tokio::io::copy(&mut reader, &mut compat).await;
                let finalized = s.finalize_put_stream(compat.into_inner()).await;
                copied.map_err(|e| format!("Upload interrupted: {}", e))?;
                finalized.map_err(|e| format!("Server rejected the upload: {}", e))?;
                Ok::<(), String>(())
            }.await);

            if let Some(tx) = ready_tx.take() {
                let _ = tx.send(result.clone());
            }
            release(&pool, handle, result.is_ok());
            let _ = done_tx.send(result);
        });

        match ready_rx.await {
            Ok(Ok(())) => Ok(Box::pin(CompletionWriter::new(writer, done_rx, "FTP"))),
            Ok(Err(e)) => Err(if e.contains("550") || e.contains("553") {
                ProviderError::PermissionDenied(e)
            } else {
                ProviderError::Protocol(e)
            }),
            Err(_) => Err(ProviderError::Other("FTP upload task failed to start".to_string())),
        }
    }

    async fn delete_file(&self, path: &str) -> Result<(), ProviderError> {
        let stream_arc = self.stream()?;
        let mut ftp = stream_arc.lock().await;
        ftp.rm(path)
            .await
            .map_err(|e| ProviderError::Protocol(format!("rm: {}", e)))?;
        Ok(())
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), ProviderError> {
        let stream_arc = self.stream()?;
        let mut ftp = stream_arc.lock().await;
        ftp.rename(from, to)
            .await
            .map_err(|e| ProviderError::Protocol(format!("rename: {}", e)))?;
        Ok(())
    }

    async fn set_permissions(
        &self,
        path: &str,
        permissions: &str,
    ) -> Result<(), ProviderError> {
        if permissions.is_empty() || !permissions.chars().all(|c| c.is_ascii_digit()) {
            return Err(ProviderError::Other(format!("Invalid permission mode '{}'", permissions)));
        }
        let stream_arc = self.stream()?;
        let mut ftp = stream_arc.lock().await;
        ftp.site(&format!("CHMOD {} {}", permissions, path))
            .await
            .map_err(|e| ProviderError::Protocol(format!("site CHMOD: {}", e)))?;
        Ok(())
    }
}

fn parse_ftp_permissions(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.len() >= 10 && trimmed.is_char_boundary(10) {
        let first_part = &trimmed[..10];
        let first_char = first_part.chars().next()?;
        if (first_char == 'd' || first_char == '-' || first_char == 'l')
            && first_part[1..].chars().all(|c| matches!(c, 'r' | 'w' | 'x' | '-' | 's' | 'S' | 't' | 'T'))
        {
            return Some(first_part.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_mlsd_lines() {
        let f = parse_mlsd_line("type=file;size=12;modify=20241218015207;unix.mode=0644; a b;c.txt", "/www").unwrap();
        assert_eq!(f.name, "a b;c.txt");
        assert_eq!(f.path, "/www/a b;c.txt");
        assert_eq!(f.entry_type, EntryType::File);
        assert_eq!(f.size, Some(12));
        assert_eq!(f.modified.unwrap().to_rfc3339(), "2024-12-18T01:52:07+00:00");
        assert_eq!(f.permissions.as_deref(), Some("-rw-r--r--"));

        let d = parse_mlsd_line("Type=dir;Modify=20240101000000.123;UNIX.mode=750; css\r", "/").unwrap();
        assert_eq!((d.entry_type, d.name.as_str(), d.size), (EntryType::Directory, "css", None));
        assert_eq!(d.permissions.as_deref(), Some("drwxr-x---"));

        assert!(parse_mlsd_line("type=cdir;modify=20240101000000; .", "/").is_none());
        assert!(parse_mlsd_line("type=pdir;modify=20240101000000; ..", "/").is_none());

        // A date without a year, read in January: last December, not next.
        use chrono::TimeZone;
        let now = chrono::Utc.with_ymd_and_hms(2027, 1, 3, 12, 0, 0).unwrap();
        let parsed = chrono::Utc.with_ymd_and_hms(2027, 12, 18, 1, 52, 0).unwrap();
        let line = "-rw-r--r--   1 u g  12 Dec 18 01:52 notes.txt";
        assert_eq!(listed_time(parsed, line, now), chrono::Utc.with_ymd_and_hms(2026, 12, 18, 1, 52, 0).unwrap());
        // With a year, or not ahead: as listed.
        let dated = "-rw-r--r--   1 u g  12 Dec 18  2027 notes.txt";
        assert_eq!(listed_time(parsed, dated, now), parsed);
        let recent = chrono::Utc.with_ymd_and_hms(2027, 1, 2, 9, 0, 0).unwrap();
        assert_eq!(listed_time(recent, line, now), recent);
    }

    #[test]
    fn links_in_listings_are_links() {
        let line = "lrwxrwxrwx   1 u g   12 Dec 18 01:52 current -> releases/42";
        let file = FtpFile::from_str(line).unwrap();
        let e = entry_from_listing(&file, line, "/www/current");
        assert_eq!((e.name.as_str(), e.entry_type), ("current", EntryType::Symlink));
        let plain = "-rw-r--r--   1 u g   12 Dec 18 01:52 index.php";
        let e = entry_from_listing(&FtpFile::from_str(plain).unwrap(), plain, "/www/index.php");
        assert_eq!(e.entry_type, EntryType::File);
    }

    #[test]
    fn finds_the_server_clock_offset() {
        use chrono::TimeZone;
        let utc = chrono::Utc.with_ymd_and_hms(2027, 3, 1, 10, 7, 42).unwrap();
        // India (+5:30): LIST shows 15:37, without the seconds.
        let listed = chrono::Utc.with_ymd_and_hms(2027, 3, 1, 15, 37, 0).unwrap();
        assert_eq!(detect_offset(listed, utc), Some(330));
        // California (-8): 02:07.
        let listed = chrono::Utc.with_ymd_and_hms(2027, 3, 1, 2, 7, 0).unwrap();
        assert_eq!(detect_offset(listed, utc), Some(-480));
        // Same clock.
        assert_eq!(detect_offset(chrono::Utc.with_ymd_and_hms(2027, 3, 1, 10, 7, 0).unwrap(), utc), Some(0));
        // Not a clock difference (the file changed between the two answers).
        assert_eq!(detect_offset(chrono::Utc.with_ymd_and_hms(2027, 3, 1, 10, 30, 0).unwrap(), utc), None);
        let opts = |v: &str| [("ftp_time_offset".to_string(), v.to_string())].into_iter().collect();
        assert_eq!(offset_option(&opts("330")), Some(330));
        assert_eq!(offset_option(&opts("-480")), Some(-480));
        assert_eq!(offset_option(&opts("")), None);
        assert_eq!(offset_option(&opts("9999")), None);
        assert!(line_has_time("-rw-r--r-- 1 u g 12 Dec 18 01:52 a.txt"));
        assert!(!line_has_time("-rw-r--r-- 1 u g 12 Dec 18  2025 a.txt"));
        assert!(parse_mlsd_line("garbage", "/").is_none());
        let link = parse_mlsd_line("type=OS.unix=slink:/etc;modify=20240101000000; etc", "/").unwrap();
        assert_eq!(link.entry_type, EntryType::Symlink);
    }

    #[test]
    fn reads_owners_from_listings() {
        let f = parse_mlsd_line("type=file;unix.owner=33;unix.ownername=www-data;unix.group=33;unix.groupname=www; a", "/").unwrap();
        assert_eq!((f.owner.as_deref(), f.group.as_deref()), (Some("www-data"), Some("www")));
        let ids = parse_mlsd_line("type=file;UNIX.uid=1000;UNIX.gid=100; a", "/").unwrap();
        assert_eq!((ids.owner.as_deref(), ids.group.as_deref()), (Some("1000"), Some("100")));
        let none = parse_mlsd_line("type=file;size=1; a", "/").unwrap();
        assert_eq!((none.owner, none.group), (None, None));

        assert_eq!(
            list_owner("-rw-r--r--   1 deploy www-data  1234 Dec 18 01:52 index.php"),
            Some(("deploy".to_string(), "www-data".to_string()))
        );
        assert_eq!(list_owner("12-18-24  01:52AM       <DIR>          css"), None);
    }

    #[test]
    fn recognises_a_server_at_its_connection_limit() {
        let full = ProviderError::ConnectionFailed(
            "FTP connect: Invalid response: [421] 421 5 users (the maximum) are already logged in, sorry".into(),
        );
        assert!(too_many_connections(&full));
        assert!(too_many_connections(&ProviderError::ConnectionFailed("Too many connections (8) from this IP".into())));
        assert!(!too_many_connections(&ProviderError::AuthenticationFailed("FTP login: 530 Login incorrect".into())));
        assert!(!too_many_connections(&ProviderError::ConnectionFailed("Timed out connecting to example.com:21".into())));
    }
}
