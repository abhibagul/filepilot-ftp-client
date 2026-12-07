use crate::state::AppState;
use filepilot_core::credentials::crypto;
use sqlx::Row;
use tauri::State;

const VERIFY_PLAINTEXT: &str = "filepilot-master-password-test";

#[tauri::command]
pub async fn is_master_password_set(state: State<'_, AppState>) -> Result<bool, String> {
    let pool = state.get_db().await?;
    Ok(crate::secrets::has_master_password(&pool).await)
}

#[tauri::command]
pub async fn setup_master_password(state: State<'_, AppState>, password: String) -> Result<(), String> {
    let pool = state.get_db().await?;

    if password.chars().count() < 8 {
        return Err("The master password must be at least 8 characters long.".to_string());
    }
    // Replacing an existing master password would make every credential
    // encrypted with the old one unreadable.
    if crate::secrets::has_master_password(&pool).await {
        return Err("A master password is already configured. Unlock with it instead.".to_string());
    }

    let encrypted = crypto::encrypt(VERIFY_PLAINTEXT, &password)
        .map_err(|e| format!("Failed to encrypt validation: {}", e))?;

    sqlx::query("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('master_password_verify', ?)")
        .bind(&encrypted)
        .execute(&pool)
        .await
        .map_err(|e| e.to_string())?;

    // Encrypt the secrets that were saved before a master password existed;
    // otherwise they could no longer be read once the vault is locked.
    let migrated = crate::secrets::migrate_all(&pool, &password).await;
    if migrated > 0 {
        tracing::info!("Encrypted {} existing saved credential(s) with the new master password", migrated);
    }

    *state.master_password.write().await = Some(password);
    Ok(())
}

#[tauri::command]
pub async fn unlock_credentials(state: State<'_, AppState>, password: String) -> Result<bool, String> {
    let pool = state.get_db().await?;

    let row = sqlx::query("SELECT value FROM app_settings WHERE key = 'master_password_verify'")
        .fetch_optional(&pool)
        .await
        .map_err(|e| e.to_string())?;

    let Some(r) = row else {
        // No master password set
        return Ok(false);
    };
    let encrypted: String = r.get("value");
    match crypto::decrypt(&encrypted, &password) {
        Ok(ref val) if val == VERIFY_PLAINTEXT => {
            // Upgrade legacy (weak KDF) blobs while we have the password.
            if crypto::needs_upgrade(&encrypted) {
                if let Ok(upgraded) = crypto::encrypt(VERIFY_PLAINTEXT, &password) {
                    let _ = sqlx::query("UPDATE app_settings SET value = ? WHERE key = 'master_password_verify'")
                        .bind(&upgraded)
                        .execute(&pool)
                        .await;
                }
            }
            let _ = crate::secrets::migrate_all(&pool, &password).await;
            *state.master_password.write().await = Some(password);
            Ok(true)
        }
        _ => {
            // Slow down online guessing a little.
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            Ok(false)
        }
    }
}

#[tauri::command]
pub async fn lock_credentials(state: State<'_, AppState>) -> Result<(), String> {
    *state.master_password.write().await = None;
    crypto::clear_key_cache();
    Ok(())
}

#[tauri::command]
pub async fn is_credentials_unlocked(state: State<'_, AppState>) -> Result<bool, String> {
    let mp = state.master_password.read().await;
    Ok(mp.is_some())
}

/// Forget a trusted SSH host key so the next connection accepts the new one.
#[tauri::command]
pub async fn forget_host_key(host: String, port: Option<u16>) -> Result<bool, String> {
    filepilot_core::known_hosts::forget(&host, port.unwrap_or(22)).map_err(|e| e.to_string())
}

/// List trusted SSH host keys.
#[tauri::command]
pub async fn list_known_hosts() -> Result<std::collections::BTreeMap<String, filepilot_core::known_hosts::KnownHost>, String> {
    Ok(filepilot_core::known_hosts::list())
}
