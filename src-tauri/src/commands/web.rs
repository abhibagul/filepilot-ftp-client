//! Web requests for workflows and plugins, made here rather than in the web
//! view: the web view applies the browser's cross-site rules, so webhooks
//! (Slack) and APIs (Cloudflare) that don't allow browsers would refuse.
//!
//! Plugins get `public_only`: their requests may only go to public internet
//! addresses, never to this computer or the local network.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::IpAddr;
use std::time::Duration;

#[derive(Debug, Deserialize)]
pub struct WebRequest {
    #[serde(default = "default_method")]
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    /// Only public addresses (plugins).
    #[serde(default)]
    pub public_only: bool,
    /// Through this plugin's route (Tor): the plugin's id, set by the app.
    #[serde(default)]
    pub route_owner: Option<String>,
    /// Through a saved SSH connection (port forwarding), for a service only the server reaches (its 127.0.0.1):
    /// the address is as the server sees it. Set by the app once the person allowed that server.
    #[serde(default)]
    pub via: Option<crate::commands::ssh::SshCredentials>,
}

fn default_method() -> String {
    "GET".into()
}

#[derive(Debug, Serialize)]
pub struct WebResponse {
    pub status: u16,
    pub ok: bool,
    pub headers: HashMap<String, String>,
    /// The body as text (at most 10 MB).
    pub body: String,
}

const MAX_BODY: usize = 10 * 1024 * 1024;

/// Addresses a plugin may not reach: this computer, the local network,
/// link-local and other special ranges.
pub fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || o[0] == 0
                || (o[0] == 100 && (64..128).contains(&o[1])) // carrier-grade NAT
                || (o[0] == 192 && o[1] == 0 && o[2] == 0)
                || o[0] >= 240
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // unique local
                || (s[0] & 0xffc0) == 0xfe80 // link local
                || v6.to_ipv4_mapped().is_some_and(|v4| is_private(IpAddr::V4(v4)))
        }
    }
}

#[tauri::command]
pub async fn web_request(state: tauri::State<'_, crate::AppState>, request: WebRequest) -> Result<WebResponse, String> {
    // Through the plugin's route: no proxy set means it is off, and the request is not made.
    let proxy = match &request.route_owner {
        Some(owner) => Some(
            crate::commands::routes::route_proxy_of(&state, owner)
                .await?
                .ok_or("The plugin's route is off: turn it on first")?,
        ),
        None => None,
    };
    // Through an SSH server: forward a port here to the service as the server sees it.
    if let Some(creds) = request.via.clone() {
        let url = reqwest::Url::parse(request.url.trim()).map_err(|e| format!("Not a web address ({}): {}", request.url, e))?;
        let host = url.host_str().ok_or("The address has no host")?.to_string();
        let port = url.port_or_known_default().unwrap_or(80);
        let tunnel = crate::commands::database::open_tunnel(&state, &creds, &host, port).await?;
        let r = send_tunneled(request, tunnel.port).await;
        drop(tunnel);
        return r;
    }
    send_via(request, proxy).await
}

/// A request through a forwarded port: the name kept (its certificate checked), the connection made to 127.0.0.1:<port>.
pub async fn send_tunneled(mut request: WebRequest, local_port: u16) -> Result<WebResponse, String> {
    let mut url = reqwest::Url::parse(request.url.trim()).map_err(|e| format!("Not a web address ({}): {}", request.url, e))?;
    let host = url.host_str().ok_or("The address has no host")?.to_string();
    let local = std::net::SocketAddr::from(([127, 0, 0, 1], local_port));
    let mut builder = reqwest::Client::builder().user_agent(concat!("FilePilot/", env!("CARGO_PKG_VERSION"))).timeout(Duration::from_secs(60)).redirect(reqwest::redirect::Policy::none());
    if host.parse::<IpAddr>().is_ok() || host.starts_with('[') {
        // An address, not a name: sent to the forwarded port, its Host header kept.
        let original = format!("{}{}", host, url.port().map(|p| format!(":{}", p)).unwrap_or_default());
        url.set_host(Some("127.0.0.1")).map_err(|e| e.to_string())?;
        url.set_port(Some(local_port)).map_err(|_| "Could not use the forwarded port".to_string())?;
        request.headers.entry("Host".into()).or_insert(original);
        if url.scheme() == "https" {
            builder = builder.danger_accept_invalid_certs(true);
        }
    } else {
        builder = builder.resolve(&host, local);
        let _ = url.set_port(Some(local_port));
    }
    request.url = url.to_string();
    let client = builder.build().map_err(|e| e.to_string())?;
    send_with(client, request).await
}

#[cfg(test)]
pub async fn send(request: WebRequest) -> Result<WebResponse, String> {
    send_via(request, None).await
}

pub async fn send_via(request: WebRequest, proxy: Option<String>) -> Result<WebResponse, String> {
    let url = reqwest::Url::parse(request.url.trim()).map_err(|e| format!("Not a web address ({}): {}", request.url, e))?;
    if !matches!(url.scheme(), "https" | "http") {
        return Err("Only http:// and https:// addresses can be called".into());
    }
    let host = url.host_str().ok_or("The address has no host")?.to_string();
    let port = url.port_or_known_default().unwrap_or(443);

    let mut builder = reqwest::Client::builder()
        .user_agent(concat!("FilePilot/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(60));
    if let Some(p) = &proxy {
        // The proxy looks the name up (no lookup leaves this computer); never
        // an address of this computer or the local network.
        let literal_private = host.parse::<IpAddr>().map(is_private).unwrap_or(false);
        if request.public_only && (literal_private || host.eq_ignore_ascii_case("localhost") || host.ends_with(".local")) {
            return Err(format!("{} is on this computer or the local network: plugins may only reach the internet", host));
        }
        builder = builder.proxy(reqwest::Proxy::all(p).map_err(|e| format!("Proxy: {}", e))?).redirect(reqwest::redirect::Policy::none());
    } else if request.public_only {
        // Look the name up once, refuse private addresses, and connect to
        // that very address (so a second lookup can't point elsewhere). No
        // redirects: they could lead to a private address.
        let addrs: Vec<_> = tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|e| format!("Could not find {}: {}", host, e))?
            .collect();
        let addr = addrs.first().copied().ok_or_else(|| format!("Could not find {}", host))?;
        if addrs.iter().any(|a| is_private(a.ip())) {
            return Err(format!("{} is on this computer or the local network: plugins may only reach the internet", host));
        }
        builder = builder.resolve(&host, addr).redirect(reqwest::redirect::Policy::none());
    } else {
        builder = builder.redirect(reqwest::redirect::Policy::limited(5));
    }
    let client = builder.build().map_err(|e| e.to_string())?;
    send_with(client, request).await
}

async fn send_with(client: reqwest::Client, request: WebRequest) -> Result<WebResponse, String> {
    let url = reqwest::Url::parse(request.url.trim()).map_err(|e| format!("Not a web address ({}): {}", request.url, e))?;

    let method = reqwest::Method::from_bytes(request.method.trim().to_uppercase().as_bytes()).map_err(|_| format!("Unknown method {}", request.method))?;
    let mut req = client.request(method, url);
    for (k, v) in &request.headers {
        req = req.header(k.as_str(), v.as_str());
    }
    if let Some(body) = request.body {
        req = req.body(body);
    }
    let mut response = req.send().await.map_err(|e| format!("The request failed: {}", e))?;
    let status = response.status();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.as_str().to_string(), v.to_string())))
        .collect();
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| format!("Reading the answer failed: {}", e))? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_BODY {
            body.truncate(MAX_BODY);
            break;
        }
    }
    Ok(WebResponse {
        status: status.as_u16(),
        ok: status.is_success(),
        headers,
        body: String::from_utf8_lossy(&body).to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_addresses_are_recognised() {
        for a in ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.10", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:192.168.0.1"] {
            assert!(is_private(a.parse().unwrap()), "{} should be private", a);
        }
        for a in ["1.1.1.1", "104.16.0.1", "2606:4700::1111"] {
            assert!(!is_private(a.parse().unwrap()), "{} should be public", a);
        }
    }

    #[tokio::test]
    async fn plugins_cannot_reach_this_computer() {
        let err = send(WebRequest {
            method: "GET".into(),
            url: "http://127.0.0.1:9/".into(),
            headers: HashMap::new(),
            body: None,
            public_only: true,
            route_owner: None,
            via: None,
        })
        .await
        .unwrap_err();
        assert!(err.contains("local network"), "{}", err);
        let err = send_via(
            WebRequest { method: "GET".into(), url: "http://localhost:8080/".into(), headers: HashMap::new(), body: None, public_only: true, route_owner: None, via: None },
            Some("socks5h://127.0.0.1:9".into()),
        )
        .await
        .unwrap_err();
        assert!(err.contains("local network"), "{}", err);
        let err = send(WebRequest {
            method: "GET".into(),
            url: "file:///etc/passwd".into(),
            headers: HashMap::new(),
            body: None,
            public_only: false,
            route_owner: None,
            via: None,
        })
        .await
        .unwrap_err();
        assert!(err.contains("http"), "{}", err);
    }
}
