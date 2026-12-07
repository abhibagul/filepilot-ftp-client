//! Sign-in for the OAuth cloud drives (Google Drive, Dropbox, OneDrive).
//!
//! The OAuth app ("client ID") used for each service is resolved in this
//! order: the connection's own advanced options, the app-wide setting
//! (saved from the connection dialog with "Use this app for all
//! connections"), and finally a client ID compiled into the build. The refresh token returned by a sign-in is saved like a password,
//! in the OS keychain.

use filepilot_core::provider::oauth::{self, OAuthClient, OAuthService, SignInResult};
use filepilot_core::provider::Protocol;
use serde::Serialize;
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::state::AppState;

/// How long the browser sign-in may take.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);

/// Cancels the sign-in that is currently waiting for the browser.
static PENDING: Mutex<Option<tokio::sync::oneshot::Sender<()>>> = Mutex::new(None);

fn setting_key(service: OAuthService, field: &str) -> String {
    format!("oauth_{}_{}", service.key(), field)
}

async fn read_setting(pool: &SqlitePool, key: &str) -> Option<String> {
    sqlx::query_as::<_, (String,)>("SELECT value FROM app_settings WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .map(|r| r.0.trim().to_string())
        .filter(|v| !v.is_empty())
}

async fn write_setting(pool: &SqlitePool, key: &str, value: Option<&str>) -> Result<(), String> {
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        Some(v) => sqlx::query("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)")
            .bind(key)
            .bind(v)
            .execute(pool)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string()),
        None => sqlx::query("DELETE FROM app_settings WHERE key = ?")
            .bind(key)
            .execute(pool)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string()),
    }
}

/// The OAuth app configured in the app settings, falling back to the
/// built-in one. `None` when no client ID is available at all.
async fn configured_client(pool: &SqlitePool, service: OAuthService) -> Option<(String, Option<String>, Option<String>)> {
    let tenant = read_setting(pool, &setting_key(service, "tenant")).await;
    if let Some(id) = read_setting(pool, &setting_key(service, "client_id")).await {
        let secret = read_setting(pool, &setting_key(service, "client_secret")).await;
        return Some((id, secret, tenant));
    }
    service.builtin_client_id().map(|id| {
        (
            id.to_string(),
            service.builtin_client_secret().map(|s| s.to_string()),
            tenant,
        )
    })
}

/// Fill in the OAuth app and the rotation key for a drive connection.
/// Connections that carry their own client ID keep it.
pub async fn prepare_drive_options(
    pool: &SqlitePool,
    protocol: Protocol,
    profile_id: Option<&str>,
    options: &mut HashMap<String, String>,
) {
    let Some(service) = OAuthService::from_protocol(protocol) else { return };
    let own_id = options.get("client_id").map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    if let Some(own_id) = own_id {
        // The connection's app is also the saved one: use its saved secret.
        let has_secret = options.get("client_secret").is_some_and(|v| !v.trim().is_empty());
        if !has_secret {
            if let Some((id, Some(secret), _)) = configured_client(pool, service).await {
                if id == own_id {
                    options.insert("client_secret".into(), secret);
                }
            }
        }
    } else {
        if let Some((id, secret, tenant)) = configured_client(pool, service).await {
            options.insert("client_id".into(), id);
            match secret {
                Some(s) => {
                    options.insert("client_secret".into(), s);
                }
                None => {
                    options.remove("client_secret");
                }
            }
            if let (Some(t), false) = (tenant, options.contains_key("ms_tenant")) {
                options.insert("ms_tenant".into(), t);
            }
        }
    }
    match profile_id {
        Some(id) => {
            options.insert("oauth_profile_id".into(), id.to_string());
        }
        None => {
            options.remove("oauth_profile_id");
        }
    }
}

/// Save a refresh token that the service rotated, so the next connection
/// uses the new one (Microsoft rotates on every refresh).
pub async fn persist_rotated_token(app: &tauri::AppHandle, profile_id: &str, token: &str) {
    let state = app.state::<AppState>();
    let Ok(pool) = state.get_db().await else { return };
    let cred: Option<(Option<String>,)> = sqlx::query_as("SELECT credential_id FROM connection_profiles WHERE id = ?")
        .bind(profile_id)
        .fetch_optional(&pool)
        .await
        .ok()
        .flatten();
    let Some((Some(cred),)) = cred else { return };
    if cred.is_empty() {
        return;
    }
    match crate::secrets::store_secret(&state, &pool, &cred, token).await {
        Ok(()) => tracing::debug!("Saved rotated OAuth refresh token for profile {}", profile_id),
        Err(e) => tracing::warn!("Could not save rotated OAuth refresh token for profile {}: {}", profile_id, e),
    }
}

/// Install the hook that persists rotated refresh tokens.
pub fn install_rotation_hook(app: tauri::AppHandle) {
    oauth::set_rotation_hook(std::sync::Arc::new(move |profile_id: String, token: String| {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            persist_rotated_token(&app, &profile_id, &token).await;
        });
    }));
}

#[derive(Debug, Serialize)]
pub struct OAuthClientInfo {
    pub service: OAuthService,
    /// Client ID saved in the app settings.
    pub client_id: Option<String>,
    pub has_client_secret: bool,
    pub tenant: Option<String>,
    /// True when this build ships its own client ID for the service.
    pub builtin: bool,
}

/// The OAuth apps configured for each drive service.
#[tauri::command]
pub async fn get_oauth_clients(state: State<'_, AppState>) -> Result<Vec<OAuthClientInfo>, String> {
    let pool = state.get_db().await?;
    let mut out = Vec::new();
    for service in [OAuthService::GoogleDrive, OAuthService::Dropbox, OAuthService::OneDrive] {
        out.push(OAuthClientInfo {
            service,
            client_id: read_setting(&pool, &setting_key(service, "client_id")).await,
            has_client_secret: read_setting(&pool, &setting_key(service, "client_secret")).await.is_some(),
            tenant: read_setting(&pool, &setting_key(service, "tenant")).await,
            builtin: service.builtin_client_id().is_some(),
        });
    }
    Ok(out)
}

/// Save (or, with empty values, clear) the app-wide OAuth app for a service.
/// `client_secret: None` keeps the saved secret; an empty string clears it.
#[tauri::command]
pub async fn save_oauth_client(
    state: State<'_, AppState>,
    service: OAuthService,
    client_id: Option<String>,
    client_secret: Option<String>,
    tenant: Option<String>,
) -> Result<(), String> {
    let pool = state.get_db().await?;
    write_setting(&pool, &setting_key(service, "client_id"), client_id.as_deref()).await?;
    if client_id.as_deref().map(str::trim).unwrap_or("").is_empty() {
        write_setting(&pool, &setting_key(service, "client_secret"), None).await?;
    } else if let Some(secret) = client_secret.as_deref() {
        write_setting(&pool, &setting_key(service, "client_secret"), Some(secret)).await?;
    }
    write_setting(&pool, &setting_key(service, "tenant"), tenant.as_deref()).await?;
    Ok(())
}

/// Sign in to a drive in the user's browser and return the refresh token
/// (to be saved as the connection's password) and the account name.
#[tauri::command]
pub async fn oauth_sign_in(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    service: OAuthService,
    client_id: Option<String>,
    client_secret: Option<String>,
    tenant: Option<String>,
) -> Result<SignInResult, String> {
    let pool = state.get_db().await?;
    let own_id = client_id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let client = match own_id {
        Some(id) => OAuthClient::new(id, client_secret.as_deref(), tenant.as_deref()),
        None => {
            let (id, secret, saved_tenant) = configured_client(&pool, service).await.ok_or_else(|| {
                format!(
                    "No OAuth client ID is configured for {}. Enter one under Advanced (see the README for how to register one), or use an access token.",
                    service.label()
                )
            })?;
            OAuthClient::new(&id, secret.as_deref(), tenant.as_deref().or(saved_tenant.as_deref()))
        }
    };

    // Only one sign-in at a time: a new one replaces a forgotten one (and
    // frees Dropbox's fixed redirect port).
    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
    let previous = PENDING.lock().map_err(|e| e.to_string())?.replace(cancel_tx);
    if let Some(previous) = previous {
        if previous.send(()).is_ok() {
            // Give the cancelled listener a moment to release its port.
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }

    let result = async {
        let pending = oauth::begin_sign_in(service, client).await?;
        app.opener()
            .open_url(pending.authorize_url.clone(), None::<&str>)
            .map_err(|e| format!("Could not open the browser: {}", e))?;
        tokio::select! {
            r = pending.finish(SIGN_IN_TIMEOUT) => r,
            _ = cancel_rx => Err("Sign-in was cancelled".to_string()),
        }
    }
    .await;

    if let Ok(mut guard) = PENDING.lock() {
        if guard.as_ref().is_some_and(|tx| tx.is_closed()) {
            *guard = None;
        }
    }
    result
}

/// Abort a sign-in that is waiting for the browser.
#[tauri::command]
pub async fn oauth_cancel_sign_in() -> Result<(), String> {
    if let Some(tx) = PENDING.lock().map_err(|e| e.to_string())?.take() {
        let _ = tx.send(());
    }
    Ok(())
}
