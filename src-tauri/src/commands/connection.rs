use crate::logger::{emit_log, LogLevel};
use crate::state::{ActiveConnection, AppState};
use filepilot_core::provider::{registry::ProviderRegistry, ConnectionConfig, Protocol, ProviderCapabilities};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;
use tokio::sync::RwLock;

#[derive(Deserialize)]
pub struct ConnectRequest {
    pub protocol: Protocol,
    pub host: String,
    pub port: Option<u16>,
    pub username: Option<String>,
    pub password: Option<String>,
    #[serde(default)]
    pub options: std::collections::HashMap<String, String>,
    pub profile_id: Option<String>,
}

/// Never the password or option values (secret keys, passphrases) in a log.
impl std::fmt::Debug for ConnectRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ConnectRequest")
            .field("protocol", &self.protocol)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "…"))
            .field("options", &self.options.keys().collect::<Vec<_>>())
            .field("profile_id", &self.profile_id)
            .finish()
    }
}

#[derive(Debug, Serialize)]
pub struct ConnectionInfo {
    pub connection_id: String,
    pub protocol: String,
    pub host: String,
    pub connected: bool,
    /// Human-readable service name ("Alibaba Cloud OSS", "Cloudflare R2", …).
    pub display_name: String,
    /// What the connected backend supports (share links, chmod, …).
    pub capabilities: ProviderCapabilities,
    /// The plugin route it goes through ("Tor"), if any.
    #[serde(default)]
    pub route: Option<String>,
}

/// Validate a vault-managed profile against its vault before connecting.
/// A 401 revokes the vault's profiles, a 403 marks it suspended.
async fn check_vault_status(pool: &sqlx::SqlitePool, tags_list: &[String]) -> Result<(), String> {
    for tag in tags_list {
        let Some(vault_id) = tag.strip_prefix("vault:") else { continue };

        let vaults_str_opt: Option<(String,)> =
            sqlx::query_as("SELECT value FROM app_settings WHERE key = 'corporate_vaults'")
                .fetch_optional(pool)
                .await
                .unwrap_or(None);
        let Some((vaults_json,)) = vaults_str_opt else { continue };
        let Ok(mut vaults_list) = serde_json::from_str::<Vec<serde_json::Value>>(&vaults_json) else { continue };

        let Some(vault) = vaults_list
            .iter()
            .find(|v| v.get("id").and_then(|id| id.as_str()) == Some(vault_id))
            .cloned()
        else {
            continue;
        };

        let url = vault.get("url").and_then(|u| u.as_str()).unwrap_or("").to_string();
        let token = vault.get("token").and_then(|t| t.as_str()).unwrap_or("").to_string();
        if url.is_empty() {
            continue;
        }

        let Ok(client) = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(3))
            .build()
        else {
            continue;
        };
        let mut req = client.get(&url);
        if !token.is_empty() {
            req = req.header("X-Vault-Token", &token);
        }
        // Offline vaults don't block connecting; only explicit denials do.
        let Ok(res) = req.send().await else { continue };
        let status = res.status();
        tracing::debug!("Vault {} status check: {}", vault_id, status);

        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            for v in &mut vaults_list {
                if v.get("id").and_then(|id| id.as_str()) == Some(vault_id) {
                    if let Some(obj) = v.as_object_mut() {
                        obj.insert("suspended".to_string(), serde_json::Value::Bool(true));
                    }
                }
            }
            if let Ok(new_json) = serde_json::to_string(&vaults_list) {
                let _ = sqlx::query("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('corporate_vaults', ?)")
                    .bind(&new_json)
                    .execute(pool)
                    .await;
            }

            if status == reqwest::StatusCode::UNAUTHORIZED {
                crate::commands::settings::delete_vault_profiles(pool, vault_id).await;
                return Err("Security Block: Access revoked. This corporate vault is blocked or unauthorized.".to_string());
            }
            return Err("Security Block: Profile is suspended by Administrator".to_string());
        }
    }
    Ok(())
}

/// Enforce the optional client IP allowlist.
async fn check_ip_allowlist(pool: &sqlx::SqlitePool) -> Result<(), String> {
    let ip_allowlist_opt: Option<(String,)> =
        sqlx::query_as("SELECT value FROM app_settings WHERE key = 'ip_allowlist'")
            .fetch_optional(pool)
            .await
            .unwrap_or(None);

    let Some((list_str,)) = ip_allowlist_opt else { return Ok(()) };
    if list_str.trim().is_empty() {
        return Ok(());
    }
    match get_local_ip() {
        Some(ip) => {
            let ip_str = ip.to_string();
            if is_ip_allowed(&ip_str, &list_str) {
                Ok(())
            } else {
                Err(format!("Security Block: Client IP '{}' is not on the IP Allowlist.", ip_str))
            }
        }
        None => Err("Security Block: Could not determine local client IP for allowlist validation.".to_string()),
    }
}

/// Shared pre-flight + connect logic for connect and test.
async fn open_provider(
    app_handle: &tauri::AppHandle,
    state: &AppState,
    request: &ConnectRequest,
    enforce_vault_checks: bool,
) -> Result<(Box<dyn filepilot_core::provider::TransferProvider>, Option<String>), String> {
    let pool = state.get_db().await?;

    if enforce_vault_checks {
        if let Some(ref pid) = request.profile_id {
            let tags_opt: Option<(String,)> = sqlx::query_as("SELECT tags FROM connection_profiles WHERE id = ?")
                .bind(pid)
                .fetch_optional(&pool)
                .await
                .unwrap_or(None);
            if let Some((tags_json,)) = tags_opt {
                if let Ok(tags_list) = serde_json::from_str::<Vec<String>>(&tags_json) {
                    check_vault_status(&pool, &tags_list).await?;
                    if let Err(sus_err) = crate::scheduler::is_profile_suspended_or_frozen(&pool, &tags_list, false).await {
                        emit_log(app_handle, LogLevel::Error, &sus_err);
                        return Err(format!("Security Block: {}", sus_err));
                    }
                }
            }
        }
    }

    if let Err(e) = check_ip_allowlist(&pool).await {
        emit_log(app_handle, LogLevel::Error, &e);
        return Err(e);
    }

    let resolved_password =
        crate::secrets::resolve_request_secret(state, &pool, request.password.as_deref()).await?;

    let mut options = request.options.clone();
    crate::secrets::hydrate_options(
        state,
        &pool,
        request.profile_id.as_deref(),
        request.password.as_deref(),
        &mut options,
    )
    .await?;
    crate::commands::oauth::prepare_drive_options(&pool, request.protocol, request.profile_id.as_deref(), &mut options)
        .await;
    // Through a plugin's route (Tor) when it carries this connection.
    let route = filepilot_core::routes::apply_saved(&pool, request.profile_id.as_deref(), request.protocol, &mut options)
        .await
        .inspect_err(|e| emit_log(app_handle, LogLevel::Error, e))?;
    if let Some(label) = &route {
        emit_log(app_handle, LogLevel::Status, &format!("Connecting to {} through {}", request.host.trim(), label));
    }
    let route_options = options.clone();

    let config = ConnectionConfig {
        protocol: request.protocol,
        host: request.host.trim().to_string(),
        port: request.port,
        username: request.username.clone(),
        credential_id: resolved_password,
        options,
    };

    let mut provider = ProviderRegistry::create(request.protocol).map_err(|e| {
        let err_msg = format!("Failed to create provider: {}", e);
        emit_log(app_handle, LogLevel::Error, &err_msg);
        err_msg
    })?;

    provider.connect(&config).await.map_err(|e| {
        let err_msg = format!("Connection failed: {}", filepilot_core::routes::explain(route.as_deref(), &route_options, e.to_string()));
        emit_log(app_handle, LogLevel::Error, &err_msg);
        err_msg
    })?;

    Ok((provider, route))
}

/// Connect to a remote server.
#[tauri::command]
pub async fn connect_to_server(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    request: ConnectRequest,
) -> Result<ConnectionInfo, String> {
    let protocol_str = request.protocol.to_string();
    emit_log(
        &app_handle,
        LogLevel::Status,
        &format!("Connecting to {} via {}...", request.host, protocol_str),
    );
    emit_log(
        &app_handle,
        LogLevel::Command,
        &format!(
            "connect protocol={} host={} user={}",
            protocol_str.to_lowercase(),
            request.host,
            request.username.as_deref().unwrap_or("anonymous")
        ),
    );

    let (provider, route) = open_provider(&app_handle, &state, &request, true).await?;

    emit_log(&app_handle, LogLevel::Response, "Connection established successfully.");

    let connection_id = uuid::Uuid::new_v4().to_string();
    let info = ConnectionInfo {
        connection_id: connection_id.clone(),
        protocol: request.protocol.to_string(),
        host: request.host.clone(),
        connected: true,
        display_name: provider.name().to_string(),
        capabilities: provider.capabilities(),
        route,
    };

    let active_conn = ActiveConnection {
        provider: Arc::new(RwLock::new(provider)),
        protocol: request.protocol.to_string(),
        host: request.host,
        profile_id: request.profile_id,
    };

    state.connections.write().await.insert(connection_id, active_conn);

    Ok(info)
}

/// Connect an open connection again, the same way (through a plugin's route
/// or not, as it is now), keeping its id: its tabs and panes stay as they
/// are. Operations in progress finish on the old connection first.
#[tauri::command]
pub async fn reconnect_connection(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    request: ConnectRequest,
) -> Result<ConnectionInfo, String> {
    let current = state.connections.read().await.get(&connection_id).cloned().ok_or("That connection is closed")?;
    let (provider, route) = open_provider(&app_handle, &state, &request, true).await?;
    let info = ConnectionInfo {
        connection_id: connection_id.clone(),
        protocol: request.protocol.to_string(),
        host: request.host.clone(),
        connected: true,
        display_name: provider.name().to_string(),
        capabilities: provider.capabilities(),
        route,
    };
    let old = {
        let mut guard = current.provider.write().await;
        std::mem::replace(&mut *guard, provider)
    };
    let mut old = old;
    let _ = old.disconnect().await;
    emit_log(&app_handle, LogLevel::Status, &format!("Reconnected to {}", request.host));
    Ok(info)
}

/// Test a remote server connection without persisting it.
#[tauri::command]
pub async fn test_connection(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    request: ConnectRequest,
) -> Result<(), String> {
    emit_log(
        &app_handle,
        LogLevel::Status,
        &format!("Testing connection to {} via {}...", request.host, request.protocol),
    );

    let (mut provider, _) = open_provider(&app_handle, &state, &request, false).await?;
    let _ = provider.disconnect().await;

    emit_log(&app_handle, LogLevel::Response, "Connection test successful.");
    Ok(())
}

/// Disconnect from a remote server.
#[tauri::command]
pub async fn disconnect_from_server(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<(), String> {
    // Release the map lock before the (possibly slow) disconnect.
    let removed = state.connections.write().await.remove(&connection_id);
    if let Some(active_conn) = removed {
        emit_log(
            &app_handle,
            LogLevel::Status,
            &format!("Disconnecting from {}...", active_conn.host),
        );
        // A running transfer holds the provider until it ends; don't make the
        // UI wait for that. The connection is already gone from the list, so
        // nothing new can start on it.
        let app = app_handle.clone();
        tokio::spawn(async move {
            let mut provider = active_conn.provider.write().await;
            match provider.disconnect().await {
                Ok(()) => emit_log(&app, LogLevel::Response, "Disconnected successfully."),
                Err(e) => emit_log(&app, LogLevel::Error, &format!("Disconnect error: {}", e)),
            }
        });
    }
    Ok(())
}

/// Get status of all active connections.
#[tauri::command]
pub async fn get_connection_status(
    state: State<'_, AppState>,
) -> Result<Vec<ConnectionInfo>, String> {
    let snapshot: Vec<(String, ActiveConnection)> = state
        .connections
        .read()
        .await
        .iter()
        .map(|(id, c)| (id.clone(), c.clone()))
        .collect();

    let mut infos = Vec::new();
    for (id, active_conn) in snapshot {
        // Don't wait behind a long transfer holding the provider.
        let (connected, display_name, capabilities) = match active_conn.provider.try_read() {
            Ok(provider) => (
                provider.is_connected().await,
                provider.name().to_string(),
                provider.capabilities(),
            ),
            Err(_) => (true, active_conn.protocol.clone(), ProviderCapabilities::default()),
        };
        infos.push(ConnectionInfo {
            connection_id: id,
            protocol: active_conn.protocol.clone(),
            host: active_conn.host.clone(),
            connected,
            display_name,
            capabilities,
            route: None,
        });
    }

    Ok(infos)
}

fn get_local_ip() -> Option<std::net::IpAddr> {
    // UDP "connect" sends no packets; it only selects the outbound interface.
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    socket.local_addr().ok().map(|addr| addr.ip())
}

fn is_ip_allowed(ip: &str, allowlist: &str) -> bool {
    for pattern in allowlist.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if pattern == "*" || pattern == "0.0.0.0" || pattern == ip {
            return true;
        }
        // Wildcard prefix check, e.g. "192.168.1.*" matches "192.168.1.15"
        if let Some(prefix) = pattern.strip_suffix('*') {
            if ip.starts_with(prefix) {
                return true;
            }
        }
        // CIDR notation, e.g. "10.0.0.0/8"
        if let Some((net, bits)) = pattern.split_once('/') {
            if let (Ok(net), Ok(bits), Ok(addr)) = (
                net.parse::<std::net::Ipv4Addr>(),
                bits.parse::<u32>(),
                ip.parse::<std::net::Ipv4Addr>(),
            ) {
                if bits <= 32 {
                    let mask = if bits == 0 { 0 } else { u32::MAX << (32 - bits) };
                    if u32::from(net) & mask == u32::from(addr) & mask {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// Diagnostic messages from the UI end up in the regular application log.
#[tauri::command]
pub fn log_frontend_msg(msg: String, level: Option<String>) {
    let truncated: String = msg.chars().take(4000).collect();
    match level.as_deref() {
        Some("error") => tracing::error!(target: "frontend", "{}", truncated),
        Some("warn") => tracing::warn!(target: "frontend", "{}", truncated),
        Some("info") => tracing::info!(target: "frontend", "{}", truncated),
        _ => tracing::debug!(target: "frontend", "{}", truncated),
    }
}

#[cfg(test)]
mod tests {
    use super::is_ip_allowed;

    #[test]
    fn ip_allowlist_patterns() {
        assert!(is_ip_allowed("192.168.1.15", "10.0.0.1, 192.168.1.*"));
        assert!(is_ip_allowed("10.20.30.40", "10.0.0.0/8"));
        assert!(!is_ip_allowed("11.0.0.1", "10.0.0.0/8"));
        assert!(!is_ip_allowed("192.168.2.1", "192.168.1.*"));
        assert!(is_ip_allowed("1.2.3.4", "*"));
    }
}
