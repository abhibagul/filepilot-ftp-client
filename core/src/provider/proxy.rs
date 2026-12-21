use std::net::SocketAddr;
use tokio::net::{TcpListener, TcpStream};
use tokio::io::{copy_bidirectional, AsyncReadExt, AsyncWriteExt};
use tracing::{info, error};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProxyType {
    Socks5,
    Http,
}

#[derive(Debug, Clone)]
pub struct ProxyConfig {
    pub proxy_type: ProxyType,
    pub proxy_host: String,
    pub proxy_port: u16,
    /// SOCKS5 user name and password (RFC 1929). Tor gives each different
    /// pair its own circuit, so a new pair is a new exit address.
    pub username: Option<String>,
    pub password: Option<String>,
}

impl ProxyConfig {
    /// The proxy a connection's options ask for (`proxy_type` socks5 or
    /// http, `proxy_host`, `proxy_port`, `proxy_user`, `proxy_pass`).
    pub fn from_options(options: &std::collections::HashMap<String, String>) -> Option<Self> {
        let proxy_type = match options.get("proxy_type")?.to_lowercase().as_str() {
            "socks5" | "socks5h" => ProxyType::Socks5,
            "http" => ProxyType::Http,
            _ => return None,
        };
        let proxy_host = options.get("proxy_host")?.trim().to_string();
        let proxy_port = options.get("proxy_port")?.trim().parse::<u16>().ok()?;
        if proxy_host.is_empty() {
            return None;
        }
        let text = |k: &str| options.get(k).map(|v| v.to_string()).filter(|v| !v.is_empty());
        Some(ProxyConfig { proxy_type, proxy_host, proxy_port, username: text("proxy_user"), password: text("proxy_pass") })
    }

    /// The proxy as an address for HTTP clients. `socks5h`: names are
    /// resolved by the proxy, so no DNS query leaves this computer.
    pub fn url(&self) -> String {
        let enc = |s: &str| {
            s.bytes()
                .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{:02X}", b) })
                .collect::<String>()
        };
        let auth = match (&self.username, &self.password) {
            (Some(u), p) => format!("{}:{}@", enc(u), enc(p.as_deref().unwrap_or(""))),
            _ => String::new(),
        };
        let host = if self.proxy_host.contains(':') && !self.proxy_host.starts_with('[') { format!("[{}]", self.proxy_host) } else { self.proxy_host.clone() };
        match self.proxy_type {
            ProxyType::Socks5 => format!("socks5h://{}{}:{}", auth, host, self.proxy_port),
            ProxyType::Http => format!("http://{}{}:{}", auth, host, self.proxy_port),
        }
    }
}

/// An HTTP client that goes through `proxy` (when there is one), kept and
/// shared per proxy address and kind of use.
pub fn http_client(proxy: Option<&str>, connect: std::time::Duration, total: std::time::Duration) -> reqwest::Client {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    type Key = (Option<String>, u64, u64);
    static CLIENTS: OnceLock<Mutex<HashMap<Key, reqwest::Client>>> = OnceLock::new();
    let key = (proxy.map(str::to_string), connect.as_secs(), total.as_secs());
    let mut map = CLIENTS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    if let Some(c) = map.get(&key) {
        return c.clone();
    }
    let mut b = reqwest::Client::builder()
        .connect_timeout(connect)
        .timeout(total)
        .user_agent(concat!("FilePilot/", env!("CARGO_PKG_VERSION")));
    if let Some(url) = proxy {
        match reqwest::Proxy::all(url) {
            Ok(p) => b = b.proxy(p),
            // Never fall back to a direct connection when a proxy was asked for.
            Err(_) => b = b.proxy(reqwest::Proxy::all("socks5h://127.0.0.1:9").expect("static proxy address")),
        }
    }
    let client = b.build().unwrap_or_else(|_| reqwest::Client::new());
    map.insert(key, client.clone());
    client
}

/// Spawns a local TCP port forwarder that tunnels traffic to `target_host:target_port`
/// via the configured SOCKS5 or HTTP proxy. Returns the local SocketAddr to connect to.
pub async fn start_proxy_tunnel(
    proxy: ProxyConfig,
    target_host: String,
    target_port: u16,
) -> Result<(SocketAddr, tokio::sync::oneshot::Sender<()>), std::io::Error> {
    // The first connection through the proxy is made now: when the proxy
    // cannot reach the server, its reason is the error (not a connection
    // the client sees closed). The first client gets it.
    let first = connect_via_proxy(&proxy, &target_host, target_port).await?;

    // Bind to local ephemeral port
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let local_addr = listener.local_addr()?;
    
    let (shutdown_tx, mut shutdown_rx) = tokio::sync::oneshot::channel::<()>();

    tokio::spawn(async move {
        tokio::select! {
            res = accept_and_tunnel(listener, proxy, target_host, target_port, Some(first)) => {
                if let Err(e) = res {
                    error!("Proxy tunnel error: {}", e);
                }
            }
            _ = &mut shutdown_rx => {
                info!("Proxy tunnel shutdown requested");
            }
        }
    });

    Ok((local_addr, shutdown_tx))
}

async fn accept_and_tunnel(
    listener: TcpListener,
    proxy: ProxyConfig,
    target_host: String,
    target_port: u16,
    mut ready: Option<TcpStream>,
) -> Result<(), std::io::Error> {
    // Serve every connection the provider opens (a reconnect after a dropped
    // session opens a new one) until the tunnel is shut down.
    loop {
        let (client_socket, _) = listener.accept().await?;
        let proxy = proxy.clone();
        let target_host = target_host.clone();
        let made = ready.take();
        tokio::spawn(async move {
            if let Err(e) = tunnel_one(client_socket, &proxy, &target_host, target_port, made).await {
                error!("Proxy tunnel connection failed: {}", e);
            }
        });
    }
}

async fn tunnel_one(
    mut client_socket: TcpStream,
    proxy: &ProxyConfig,
    target_host: &str,
    target_port: u16,
    made: Option<TcpStream>,
) -> Result<(), std::io::Error> {
    let mut proxy_socket = match made {
        Some(s) => s,
        None => connect_via_proxy(proxy, target_host, target_port).await?,
    };
    let _ = copy_bidirectional(&mut client_socket, &mut proxy_socket).await;
    Ok(())
}

/// What a SOCKS5 proxy's reply code means (Tor answers with these too).
fn socks_reason(code: u8) -> &'static str {
    match code {
        0x01 => "the proxy could not open it (for Tor: no exit reached the server, or the server refused Tor; a new address may help)",
        0x02 => "the proxy's rules do not allow it (no Tor exit allows that port?)",
        0x03 => "the network is unreachable",
        0x04 => "the server could not be reached (for Tor: the name was not found or the server did not answer)",
        0x05 => "the server refused the connection (it may block Tor addresses)",
        0x06 => "it took too long (for Tor: still starting? try again in a moment)",
        0x07 => "the proxy does not support this",
        0x08 => "the proxy does not support this kind of address",
        _ => "the proxy refused it",
    }
}

/// Open a TCP connection to `host:port` through the proxy.
pub async fn connect_via_proxy(proxy: &ProxyConfig, host: &str, port: u16) -> Result<TcpStream, std::io::Error> {
    let mut socket = TcpStream::connect((proxy.proxy_host.as_str(), proxy.proxy_port)).await.map_err(|e| {
        let refused = e.kind() == std::io::ErrorKind::ConnectionRefused;
        std::io::Error::new(
            e.kind(),
            if refused {
                format!("nothing answers at {}:{} (is Tor, or the proxy, running?)", proxy.proxy_host, proxy.proxy_port)
            } else {
                format!("could not reach the proxy at {}:{}: {}", proxy.proxy_host, proxy.proxy_port, e)
            },
        )
    })?;
    match proxy.proxy_type {
        ProxyType::Socks5 => perform_socks5_handshake(&mut socket, host, port, proxy.username.as_deref(), proxy.password.as_deref()).await?,
        ProxyType::Http => perform_http_handshake(&mut socket, host, port).await?,
    }
    Ok(socket)
}

async fn perform_socks5_handshake(
    stream: &mut TcpStream,
    host: &str,
    port: u16,
    username: Option<&str>,
    password: Option<&str>,
) -> Result<(), std::io::Error> {
    let other = |m: &str| std::io::Error::new(std::io::ErrorKind::Other, m.to_string());
    // 1. Greeting: version 5 and the one way to sign in it offers (0x00 none,
    //    0x02 user name and password).
    let method = if username.is_some() { 0x02 } else { 0x00 };
    stream.write_all(&[0x05, 0x01, method]).await?;

    // 2. Read response
    let mut response = [0u8; 2];
    stream.read_exact(&mut response).await?;
    if response[0] != 0x05 || response[1] != method {
        return Err(other("SOCKS5 authentication failed or unsupported"));
    }
    if let Some(user) = username {
        // RFC 1929: version 1, user name, password.
        let pass = password.unwrap_or("");
        if user.len() > 255 || pass.len() > 255 {
            return Err(other("SOCKS5 user name or password too long"));
        }
        let mut auth = vec![0x01, user.len() as u8];
        auth.extend_from_slice(user.as_bytes());
        auth.push(pass.len() as u8);
        auth.extend_from_slice(pass.as_bytes());
        stream.write_all(&auth).await?;
        let mut status = [0u8; 2];
        stream.read_exact(&mut status).await?;
        if status[1] != 0x00 {
            return Err(other("The SOCKS5 proxy refused the user name and password"));
        }
    }

    // 3. Send Connection Request
    // Version 5, Command 1 (CONNECT), Reserved 0, Address Type 3 (Domain Name)
    let host_bytes = host.as_bytes();
    let host_len = host_bytes.len();
    if host_len > 255 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Host name too long",
        ));
    }

    let mut request = Vec::new();
    request.extend_from_slice(&[0x05, 0x01, 0x00, 0x03, host_len as u8]);
    request.extend_from_slice(host_bytes);
    request.extend_from_slice(&port.to_be_bytes());
    stream.write_all(&request).await?;

    // 4. Read reply
    let mut reply_header = [0u8; 4];
    stream.read_exact(&mut reply_header).await?;
    if reply_header[0] != 0x05 || reply_header[1] != 0x00 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Other,
            format!("could not connect to {}:{}: {} (SOCKS5 code {})", host, port, socks_reason(reply_header[1]), reply_header[1]),
        ));
    }

    // Skip the bound address returned in reply
    let addr_type = reply_header[3];
    match addr_type {
        0x01 => {
            let mut buf = [0u8; 6];
            stream.read_exact(&mut buf).await?;
        }
        0x03 => {
            let len = stream.read_u8().await?;
            let mut buf = vec![0u8; len as usize + 2];
            stream.read_exact(&mut buf).await?;
        }
        0x04 => {
            let mut buf = [0u8; 18];
            stream.read_exact(&mut buf).await?;
        }
        _ => {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Other,
                "Unknown SOCKS5 address type",
            ));
        }
    }

    Ok(())
}

async fn perform_http_handshake(
    stream: &mut TcpStream,
    host: &str,
    port: u16,
) -> Result<(), std::io::Error> {
    // IPv6 literals need brackets in an authority.
    let authority = if host.contains(':') && !host.starts_with('[') {
        format!("[{}]:{}", host, port)
    } else {
        format!("{}:{}", host, port)
    };
    let request = format!(
        "CONNECT {a} HTTP/1.1\r\nHost: {a}\r\nProxy-Connection: Keep-Alive\r\n\r\n",
        a = authority
    );
    stream.write_all(request.as_bytes()).await?;

    // Read exactly the response head (up to the blank line), byte by byte, so
    // no tunneled data that follows it is consumed here.
    let mut head = Vec::with_capacity(256);
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() > 16 * 1024 {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "HTTP proxy response too long"));
        }
        head.push(stream.read_u8().await?);
    }
    let resp = String::from_utf8_lossy(&head);
    let status_line = resp.lines().next().unwrap_or("");
    // "HTTP/1.1 200 Connection established" (the reason text varies).
    let code = status_line.split_whitespace().nth(1).unwrap_or("");
    if status_line.starts_with("HTTP/") && code == "200" {
        Ok(())
    } else {
        Err(std::io::Error::new(
            std::io::ErrorKind::Other,
            format!("HTTP proxy refused CONNECT: {}", status_line),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn opts(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn options_name_the_proxy() {
        let p = ProxyConfig::from_options(&opts(&[("proxy_type", "socks5"), ("proxy_host", "127.0.0.1"), ("proxy_port", "9150"), ("proxy_user", "fp a/b"), ("proxy_pass", "x")])).unwrap();
        assert_eq!(p.url(), "socks5h://fp%20a%2Fb:x@127.0.0.1:9150");
        assert!(ProxyConfig::from_options(&opts(&[("proxy_type", "socks5"), ("proxy_host", "h")])).is_none());
        assert!(ProxyConfig::from_options(&opts(&[("proxy_type", "smtp"), ("proxy_host", "h"), ("proxy_port", "1")])).is_none());
        let h = ProxyConfig::from_options(&opts(&[("proxy_type", "http"), ("proxy_host", "::1"), ("proxy_port", "8080")])).unwrap();
        assert_eq!(h.url(), "http://[::1]:8080");
    }

    /// A SOCKS5 server that wants a user name, says what it was given, and answers "hi".
    async fn fake_socks() -> (u16, tokio::task::JoinHandle<(String, String, String)>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut greet = [0u8; 3];
            s.read_exact(&mut greet).await.unwrap();
            assert_eq!(greet, [5, 1, 2]);
            s.write_all(&[5, 2]).await.unwrap();
            let mut head = [0u8; 2];
            s.read_exact(&mut head).await.unwrap();
            let mut user = vec![0u8; head[1] as usize];
            s.read_exact(&mut user).await.unwrap();
            let plen = s.read_u8().await.unwrap();
            let mut pass = vec![0u8; plen as usize];
            s.read_exact(&mut pass).await.unwrap();
            s.write_all(&[1, 0]).await.unwrap();
            let mut req = [0u8; 5];
            s.read_exact(&mut req).await.unwrap();
            let mut host = vec![0u8; req[4] as usize + 2];
            s.read_exact(&mut host).await.unwrap();
            s.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await.unwrap();
            s.write_all(b"hi").await.unwrap();
            let name = String::from_utf8_lossy(&host[..host.len() - 2]).to_string();
            (String::from_utf8(user).unwrap(), String::from_utf8(pass).unwrap(), name)
        });
        (port, task)
    }

    #[tokio::test]
    async fn socks5_signs_in_and_lets_the_proxy_resolve_names() {
        let (port, task) = fake_socks().await;
        let proxy = ProxyConfig { proxy_type: ProxyType::Socks5, proxy_host: "127.0.0.1".into(), proxy_port: port, username: Some("circuit-7".into()), password: Some("x".into()) };
        let mut s = connect_via_proxy(&proxy, "example.onion", 22).await.unwrap();
        let mut got = [0u8; 2];
        s.read_exact(&mut got).await.unwrap();
        assert_eq!(&got, b"hi");
        assert_eq!(task.await.unwrap(), ("circuit-7".into(), "x".into(), "example.onion".into()));
    }

    #[tokio::test]
    async fn a_tunnel_says_why_the_proxy_could_not_reach_the_server() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut g = [0u8; 3];
            s.read_exact(&mut g).await.unwrap();
            s.write_all(&[5, 0]).await.unwrap();
            let mut req = [0u8; 5];
            s.read_exact(&mut req).await.unwrap();
            let mut rest = vec![0u8; req[4] as usize + 2];
            s.read_exact(&mut rest).await.unwrap();
            // "Connection refused", as Tor says when the server refuses Tor.
            s.write_all(&[5, 5, 0, 1, 0, 0, 0, 0, 0, 0]).await.unwrap();
        });
        let proxy = ProxyConfig { proxy_type: ProxyType::Socks5, proxy_host: "127.0.0.1".into(), proxy_port: port, username: None, password: None };
        let err = start_proxy_tunnel(proxy, "86.38.243.53".into(), 65002).await.unwrap_err().to_string();
        assert!(err.contains("could not connect to 86.38.243.53:65002") && err.contains("may block Tor"), "{}", err);
    }

    #[tokio::test]
    async fn a_proxy_that_is_not_running_fails_instead_of_going_direct() {
        let free = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port();
        let proxy = ProxyConfig { proxy_type: ProxyType::Socks5, proxy_host: "127.0.0.1".into(), proxy_port: free, username: None, password: None };
        let err = connect_via_proxy(&proxy, "example.com", 22).await.unwrap_err().to_string();
        assert!(err.contains("nothing answers") || err.contains("could not reach the proxy"), "{}", err);
        let client = http_client(Some(&proxy.url()), std::time::Duration::from_secs(2), std::time::Duration::from_secs(4));
        assert!(client.get("http://example.com/").send().await.is_err());
    }

    /// Against a real Tor (FP_TOR_PORT=9350 cargo test -p filepilot-core real_tor -- --ignored):
    /// through it, check.torproject.org sees a Tor address; another SOCKS
    /// user name is another circuit; a raw SSH-style TCP connection works.
    #[tokio::test]
    #[ignore]
    async fn real_tor() {
        let port: u16 = std::env::var("FP_TOR_PORT").expect("FP_TOR_PORT").parse().unwrap();
        let mut seen = Vec::new();
        for user in ["filepilot-test-a", "filepilot-test-b"] {
            let p = ProxyConfig { proxy_type: ProxyType::Socks5, proxy_host: "127.0.0.1".into(), proxy_port: port, username: Some(user.into()), password: Some("filepilot".into()) };
            let client = http_client(Some(&p.url()), std::time::Duration::from_secs(60), std::time::Duration::from_secs(90));
            let body: serde_json::Value = client.get("https://check.torproject.org/api/ip").send().await.unwrap().json().await.unwrap();
            println!("{} -> {}", user, body);
            assert_eq!(body["IsTor"], true);
            seen.push(body["IP"].as_str().unwrap().to_string());
            let mut s = connect_via_proxy(&p, "check.torproject.org", 443).await.unwrap();
            s.write_all(b"\x16").await.unwrap();
        }
        println!("addresses: {:?}", seen);
    }
}
