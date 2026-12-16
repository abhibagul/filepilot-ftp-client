use crate::state::AppState;
use filepilot_core::db::connection_profiles::{self, ConnectionProfile};
use tauri::State;

/// Secrets typed into connection options that must not be stored in the
/// SQLite database in plain text. They are moved to the keychain instead.
const SECRET_OPTION_KEYS: &[&str] = &[
    "private_key",
    "private_key_passphrase",
    "jump_password",
    "jump_private_key",
    "session_token",
    "sas_token",
    "client_secret",
    "bearer_token",
];

/// Move secret options into the keychain (`<credential id>#<option>`) and
/// remember which ones were moved in `secret_options`.
pub(crate) async fn extract_secret_options(state: &AppState, pool: &sqlx::SqlitePool, profile: &mut ConnectionProfile) -> Result<(), String> {
    let mut moved: Vec<String> = profile
        .options
        .get("secret_options")
        .map(|s| s.split(',').filter(|k| !k.is_empty()).map(|k| k.to_string()).collect())
        .unwrap_or_default();
    for key in SECRET_OPTION_KEYS {
        if let Some(value) = profile.options.remove(*key) {
            if value.is_empty() {
                // An empty value removes a secret saved earlier (e.g. the
                // key after switching to password login).
                if let Some(i) = moved.iter().position(|k| k == key) {
                    moved.remove(i);
                    let _ = filepilot_core::credentials::delete_credential(&format!("{}#{}", profile.id, key));
                }
                continue;
            }
            crate::secrets::store_secret(state, pool, &format!("{}#{}", profile.id, key), &value).await?;
            if !moved.iter().any(|k| k == key) {
                moved.push(key.to_string());
            }
        }
    }
    if moved.is_empty() {
        profile.options.remove("secret_options");
    } else {
        profile.options.insert("secret_options".to_string(), moved.join(","));
    }
    Ok(())
}

/// Save a new connection profile.
#[tauri::command]
pub async fn save_profile(
    state: State<'_, AppState>,
    mut profile: ConnectionProfile,
    password: Option<String>,
) -> Result<(), String> {
    let pool = state.get_db().await?;

    // Never persist a password that the UI may have put in credential_id.
    profile.credential_id = None;
    if let Some(pass) = password.filter(|p| !p.is_empty()) {
        crate::secrets::store_secret(&state, &pool, &profile.id, &pass).await?;
        profile.credential_id = Some(profile.id.clone());
    }
    extract_secret_options(&state, &pool, &mut profile).await?;

    connection_profiles::create_profile(&pool, &profile)
        .await
        .map_err(|e| e.to_string())
}

/// List all saved connection profiles.
#[tauri::command]
pub async fn list_profiles(
    state: State<'_, AppState>,
) -> Result<Vec<ConnectionProfile>, String> {
    let pool = state.get_db().await?;
    connection_profiles::list_profiles(&pool)
        .await
        .map_err(|e| e.to_string())
}

/// Delete a connection profile by ID.
#[tauri::command]
pub async fn delete_profile(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let pool = state.get_db().await?;
    let existing = connection_profiles::get_profile(&pool, &id).await.ok();
    connection_profiles::delete_profile(&pool, &id)
        .await
        .map_err(|e| e.to_string())?;

    // Hygienically delete credentials from the keyring
    let credential_id = existing
        .as_ref()
        .and_then(|p| p.credential_id.clone())
        .unwrap_or_else(|| id.clone());
    let _ = filepilot_core::credentials::delete_credential(&credential_id);
    for key in SECRET_OPTION_KEYS {
        let _ = filepilot_core::credentials::delete_credential(&format!("{}#{}", id, key));
    }
    Ok(())
}

/// Update an existing connection profile. Without a new password the stored
/// one is kept.
#[tauri::command]
pub async fn update_profile(
    state: State<'_, AppState>,
    mut profile: ConnectionProfile,
    password: Option<String>,
) -> Result<(), String> {
    let pool = state.get_db().await?;
    let existing = connection_profiles::get_profile(&pool, &profile.id)
        .await
        .map_err(|e| e.to_string())?;

    profile.credential_id = existing.credential_id.clone();
    if let Some(pass) = password.filter(|p| !p.is_empty()) {
        crate::secrets::store_secret(&state, &pool, &profile.id, &pass).await?;
        profile.credential_id = Some(profile.id.clone());
    }
    // Keep the record of secrets already moved to the keychain.
    if let Some(prev) = existing.options.get("secret_options") {
        profile
            .options
            .entry("secret_options".to_string())
            .or_insert_with(|| prev.clone());
    }
    extract_secret_options(&state, &pool, &mut profile).await?;

    connection_profiles::update_profile(&pool, &profile)
        .await
        .map_err(|e| e.to_string())
}

/// Forget a profile's saved password (e.g. once it signs in with a key).
#[tauri::command]
pub async fn forget_profile_password(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let pool = state.get_db().await?;
    let mut profile = connection_profiles::get_profile(&pool, &id).await.map_err(|e| e.to_string())?;
    if let Some(cred) = profile.credential_id.take() {
        let _ = filepilot_core::credentials::delete_credential(&cred);
    }
    connection_profiles::update_profile(&pool, &profile).await.map_err(|e| e.to_string())
}

/// Duplicate a connection profile.
#[tauri::command]
pub async fn duplicate_profile(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let pool = state.get_db().await?;
    let original = connection_profiles::get_profile(&pool, &id)
        .await
        .map_err(|e| e.to_string())?;

    let new_id = uuid::Uuid::new_v4().to_string();
    let mut duplicate = ConnectionProfile {
        id: new_id.clone(),
        name: format!("{} (Copy)", original.name),
        protocol: original.protocol,
        host: original.host.clone(),
        port: original.port,
        username: original.username.clone(),
        credential_id: None,
        options: original.options.clone(),
        folder: original.folder.clone(),
        tags: original.tags.clone(),
        created_at: None,
        updated_at: None,
    };

    if let Some(ref cred_id) = original.credential_id {
        if let Some(pass) = crate::secrets::read_stored_secret(&state, &pool, cred_id).await? {
            crate::secrets::store_secret(&state, &pool, &new_id, &pass).await?;
            duplicate.credential_id = Some(new_id.clone());
        }
    }
    for key in SECRET_OPTION_KEYS {
        if let Some(value) = crate::secrets::read_stored_secret(&state, &pool, &format!("{}#{}", id, key)).await? {
            crate::secrets::store_secret(&state, &pool, &format!("{}#{}", new_id, key), &value).await?;
        }
    }

    connection_profiles::create_profile(&pool, &duplicate)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Put secret options of a profile back into an options map before connecting.
pub async fn hydrate_secret_options(
    state: &AppState,
    pool: &sqlx::SqlitePool,
    profile_id: &str,
    options: &mut std::collections::HashMap<String, String>,
) -> Result<(), String> {
    let Some(list) = options.get("secret_options").cloned() else { return Ok(()) };
    for key in list.split(',').filter(|k| !k.is_empty()) {
        if options.contains_key(key) {
            continue;
        }
        if let Some(value) = crate::secrets::read_stored_secret(state, pool, &format!("{}#{}", profile_id, key)).await? {
            options.insert(key.to_string(), value);
        }
    }
    options.remove("secret_options");
    Ok(())
}
