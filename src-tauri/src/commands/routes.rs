//! Plugins' routes (Tor): which connections go through a proxy a plugin
//! provides. Kept in the database (filepilot_core::routes), so every way
//! FilePilot connects follows them.

use crate::AppState;
use filepilot_core::routes::{self, Route};
use serde::{Deserialize, Serialize};
use tauri::State;

/// A route as a plugin sets it (its owner is the plugin).
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RouteInput {
    pub label: String,
    #[serde(default = "socks5")]
    pub proxy_type: String,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
    #[serde(default)]
    pub all: bool,
    #[serde(default)]
    pub profiles: Vec<String>,
    /// With `all`: saved connections that go directly all the same.
    #[serde(default)]
    pub except: Vec<String>,
}

fn socks5() -> String {
    "socks5".into()
}

/// A route as the app shows it (no password).
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RouteView {
    pub owner: String,
    pub label: String,
    pub host: String,
    pub port: u16,
    pub all: bool,
    pub profiles: Vec<String>,
    pub except: Vec<String>,
}

fn clean(owner: &str, r: RouteInput) -> Result<Route, String> {
    let proxy_type = r.proxy_type.trim().to_lowercase();
    if proxy_type != "socks5" && proxy_type != "http" {
        return Err("A route's proxy is \"socks5\" or \"http\"".into());
    }
    let host = r.host.trim().to_string();
    if host.is_empty() || host.len() > 255 || host.contains(['/', ' ', '@']) {
        return Err("A route needs the proxy's host name or address".into());
    }
    if r.port == 0 {
        return Err("A route needs the proxy's port".into());
    }
    let label: String = r.label.trim().chars().take(40).collect();
    let cut = |v: Option<String>| v.map(|s| s.chars().take(255).collect::<String>()).filter(|s| !s.is_empty());
    Ok(Route {
        owner: owner.to_string(),
        label: if label.is_empty() { owner.to_string() } else { label },
        proxy_type,
        host,
        port: r.port,
        username: cut(r.username),
        password: cut(r.password),
        all: r.all,
        profiles: r.profiles.into_iter().filter(|p| !p.trim().is_empty()).take(1000).collect(),
        except: r.except.into_iter().filter(|p| !p.trim().is_empty()).take(1000).collect(),
    })
}

/// Set (or with None, take away) the route of a plugin. Only the app calls
/// this, for plugins with the "proxy" permission.
#[tauri::command]
pub async fn set_plugin_route(state: State<'_, AppState>, plugin_id: String, route: Option<RouteInput>) -> Result<(), String> {
    let pool = state.get_db().await?;
    let mut all = routes::load(&pool).await;
    all.retain(|r| r.owner != plugin_id);
    if let Some(r) = route {
        all.push(clean(&plugin_id, r)?);
    }
    routes::save(&pool, &all).await
}

#[tauri::command]
pub async fn list_routes(state: State<'_, AppState>) -> Result<Vec<RouteView>, String> {
    let pool = state.get_db().await?;
    Ok(routes::load(&pool)
        .await
        .into_iter()
        .map(|r| RouteView { owner: r.owner, label: r.label, host: r.host, port: r.port, all: r.all, profiles: r.profiles, except: r.except })
        .collect())
}

/// The proxy address of a plugin's route, for its web requests.
pub async fn route_proxy_of(state: &AppState, owner: &str) -> Result<Option<String>, String> {
    let pool = state.get_db().await?;
    let mut options = std::collections::HashMap::new();
    match routes::load(&pool).await.into_iter().find(|r| r.owner == owner) {
        Some(r) => {
            routes::apply(&r, filepilot_core::provider::Protocol::WebDav, &mut options)?;
            Ok(filepilot_core::provider::proxy::ProxyConfig::from_options(&options).map(|p| p.url()))
        }
        None => Ok(None),
    }
}

/// Is a SOCKS5 proxy answering on this computer at `port` (Tor Browser's
/// 9150, a Tor service's 9050, one a plugin started)?
#[tauri::command]
pub async fn probe_local_socks(port: u16) -> Result<bool, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let attempt = async {
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port)).await?;
        s.write_all(&[0x05, 0x01, 0x00]).await?;
        let mut reply = [0u8; 2];
        s.read_exact(&mut reply).await?;
        Ok::<bool, std::io::Error>(reply[0] == 0x05)
    };
    Ok(tokio::time::timeout(std::time::Duration::from_millis(1500), attempt).await.ok().and_then(Result::ok).unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_are_checked() {
        let ok = RouteInput { label: "Tor".into(), proxy_type: "socks5".into(), host: "127.0.0.1".into(), port: 9150, username: Some("a".into()), password: None, all: false, profiles: vec!["p1".into(), " ".into()], except: vec![] };
        let r = clean("com.filepilot.tor", ok.clone()).unwrap();
        assert_eq!((r.owner.as_str(), r.profiles.len()), ("com.filepilot.tor", 1));
        assert!(clean("x", RouteInput { proxy_type: "ftp".into(), ..ok.clone() }).is_err());
        assert!(clean("x", RouteInput { host: "evil host/".into(), ..ok.clone() }).is_err());
        assert!(clean("x", RouteInput { port: 0, ..ok }).is_err());
    }

    #[tokio::test]
    async fn a_local_socks_proxy_is_found() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let (mut s, _) = listener.accept().await.unwrap();
            let mut g = [0u8; 3];
            s.read_exact(&mut g).await.unwrap();
            s.write_all(&[5, 0]).await.unwrap();
        });
        assert!(probe_local_socks(port).await.unwrap());
        let free = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port();
        assert!(!probe_local_socks(free).await.unwrap());
    }
}
