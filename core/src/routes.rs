//! Routes: connections that go through a proxy a plugin provides (Tor). A
//! route names the proxy and the connections it carries: all of them, or
//! saved connections by id. It is kept in the database, so every way
//! FilePilot connects follows it (the app, scheduled syncs, the SSH
//! terminal, AI agents in another process). A connection a route carries
//! that cannot go through it fails rather than going direct.

use crate::provider::Protocol;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::HashMap;

/// The app_settings key the routes are kept under.
pub const SETTING_KEY: &str = "connection_routes";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Route {
    /// The plugin that set it.
    pub owner: String,
    /// What it is called where FilePilot shows it, e.g. "Tor".
    pub label: String,
    /// "socks5" or "http".
    pub proxy_type: String,
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    /// Every connection, saved or not.
    #[serde(default)]
    pub all: bool,
    /// Saved connections by id (when not `all`).
    #[serde(default)]
    pub profiles: Vec<String>,
    /// With `all`: saved connections that go directly all the same (e.g. a
    /// server that refuses Tor). Every other connection, new ones too, still
    /// goes through the route.
    #[serde(default)]
    pub except: Vec<String>,
}

pub async fn load(pool: &SqlitePool) -> Vec<Route> {
    let row: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = ?")
        .bind(SETTING_KEY)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    row.and_then(|(v,)| serde_json::from_str(&v).ok()).unwrap_or_default()
}

pub async fn save(pool: &SqlitePool, routes: &[Route]) -> Result<(), String> {
    let json = serde_json::to_string(routes).map_err(|e| e.to_string())?;
    sqlx::query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(SETTING_KEY)
        .bind(json)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// The route that carries a connection (a saved one by its id), if any.
pub fn route_for<'a>(routes: &'a [Route], profile_id: Option<&str>) -> Option<&'a Route> {
    routes.iter().find(|r| {
        let named = |list: &[String]| profile_id.is_some_and(|id| list.iter().any(|p| p == id));
        (r.all && !named(&r.except)) || named(&r.profiles)
    })
}

/// Connection types whose traffic FilePilot can send through a proxy.
pub fn can_route(protocol: Protocol) -> bool {
    !matches!(protocol, Protocol::Local | Protocol::Custom)
}

/// Put the route's proxy in a connection's options (replacing a proxy of
/// its own: the route decides). Err when this kind of connection cannot go
/// through it: it must not go direct.
pub fn apply(route: &Route, protocol: Protocol, options: &mut HashMap<String, String>) -> Result<(), String> {
    if protocol == Protocol::Local {
        return Ok(());
    }
    if !can_route(protocol) {
        return Err(format!(
            "This connection is set to go through {} ({}), but this kind of connection cannot go through it. Turn {} off for it to connect.",
            route.label, route.owner, route.label
        ));
    }
    options.insert("proxy_type".into(), route.proxy_type.clone());
    options.insert("proxy_host".into(), route.host.clone());
    options.insert("proxy_port".into(), route.port.to_string());
    match &route.username {
        Some(u) => options.insert("proxy_user".into(), u.clone()),
        None => options.remove("proxy_user"),
    };
    match &route.password {
        Some(p) => options.insert("proxy_pass".into(), p.clone()),
        None => options.remove("proxy_pass"),
    };
    options.insert("route_label".into(), route.label.clone());
    Ok(())
}

/// Apply the route that carries this connection, read from the database.
/// Returns the route's label when one applies.
pub async fn apply_saved(
    pool: &SqlitePool,
    profile_id: Option<&str>,
    protocol: Protocol,
    options: &mut HashMap<String, String>,
) -> Result<Option<String>, String> {
    let routes = load(pool).await;
    match route_for(&routes, profile_id) {
        Some(route) if protocol != Protocol::Local => {
            apply(route, protocol, options)?;
            Ok(Some(route.label.clone()))
        }
        _ => Ok(None),
    }
}

/// A connection error, saying it went through a route (so "connection
/// refused" reads as "Tor is not running" rather than "the server is down").
pub fn explain(label: Option<&str>, options: &HashMap<String, String>, error: String) -> String {
    match label {
        Some(l) => format!(
            "Through {} ({}:{}): {}",
            l,
            options.get("proxy_host").map(String::as_str).unwrap_or("?"),
            options.get("proxy_port").map(String::as_str).unwrap_or("?"),
            error
        ),
        None => error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tor(all: bool, profiles: &[&str]) -> Route {
        Route {
            owner: "Tor".into(),
            label: "Tor".into(),
            proxy_type: "socks5".into(),
            host: "127.0.0.1".into(),
            port: 9150,
            username: Some("circuit-1".into()),
            password: Some("x".into()),
            all,
            profiles: profiles.iter().map(|s| s.to_string()).collect(),
            except: Vec::new(),
        }
    }

    #[test]
    fn a_route_carries_the_connections_it_names() {
        let routes = vec![tor(false, &["p1"])];
        assert!(route_for(&routes, Some("p1")).is_some());
        assert!(route_for(&routes, Some("p2")).is_none());
        assert!(route_for(&routes, None).is_none());
        let all = vec![tor(true, &[])];
        assert!(route_for(&all, None).is_some() && route_for(&all, Some("p9")).is_some());
        // All but one: that one goes directly, every other (and unsaved ones) still through it.
        let mut but = tor(true, &[]);
        but.except = vec!["p2".into()];
        let but = vec![but];
        assert!(route_for(&but, Some("p2")).is_none());
        assert!(route_for(&but, Some("p1")).is_some() && route_for(&but, None).is_some());
        // Routes saved before "except" existed read as none left out.
        let old: Route = serde_json::from_str(r#"{"owner":"t","label":"Tor","proxyType":"socks5","host":"127.0.0.1","port":9150,"all":true}"#).unwrap();
        assert!(old.except.is_empty() && route_for(&[old], Some("p2")).is_some());
    }

    #[test]
    fn its_proxy_replaces_the_connections_own_and_never_goes_direct() {
        let mut o: HashMap<String, String> = [("proxy_type", "http"), ("proxy_host", "corp"), ("proxy_port", "3128")].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        apply(&tor(true, &[]), Protocol::Sftp, &mut o).unwrap();
        let p = crate::provider::proxy::ProxyConfig::from_options(&o).unwrap();
        assert_eq!(p.url(), "socks5h://circuit-1:x@127.0.0.1:9150");
        assert!(apply(&tor(true, &[]), Protocol::Custom, &mut HashMap::new()).unwrap_err().contains("cannot go through it"));
        let mut local = HashMap::new();
        apply(&tor(true, &[]), Protocol::Local, &mut local).unwrap();
        assert!(local.is_empty());
    }

    #[tokio::test]
    async fn routes_are_kept_in_the_database() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)").execute(&pool).await.unwrap();
        assert!(load(&pool).await.is_empty());
        save(&pool, &[tor(false, &["p1"])]).await.unwrap();
        let mut o = HashMap::new();
        assert_eq!(apply_saved(&pool, Some("p1"), Protocol::S3, &mut o).await.unwrap().as_deref(), Some("Tor"));
        assert_eq!(o.get("proxy_port").map(String::as_str), Some("9150"));
        let mut other = HashMap::new();
        assert_eq!(apply_saved(&pool, Some("p2"), Protocol::S3, &mut other).await.unwrap(), None);
        assert!(other.is_empty());
        assert!(explain(Some("Tor"), &o, "Connection refused".into()).starts_with("Through Tor (127.0.0.1:9150): "));
    }
}
