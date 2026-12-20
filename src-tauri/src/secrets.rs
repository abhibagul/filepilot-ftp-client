//! One place for reading and writing saved connection secrets.
//!
//! Secrets live in the OS keychain under the profile's `credential_id`. When a
//! master password is configured they are stored AES-GCM encrypted with it;
//! otherwise in plain form (still protected by the OS keychain).

use crate::state::AppState;
use filepilot_core::credentials::{self, crypto};
use sqlx::SqlitePool;

pub const LOCKED_MESSAGE: &str = "Master password locked. Unlock credentials first.";

pub async fn has_master_password(pool: &SqlitePool) -> bool {
    matches!(
        sqlx::query("SELECT value FROM app_settings WHERE key = 'master_password_verify'")
            .fetch_optional(pool)
            .await,
        Ok(Some(_))
    )
}

/// Is `value` the credential id of a saved profile (rather than a typed password)?
async fn is_profile_credential_id(pool: &SqlitePool, value: &str) -> bool {
    if value.is_empty() || value.len() > 128 {
        return false;
    }
    matches!(
        sqlx::query_as::<_, (i64,)>("SELECT 1 FROM connection_profiles WHERE credential_id = ? LIMIT 1")
            .bind(value)
            .fetch_optional(pool)
            .await,
        Ok(Some(_))
    )
}

/// Read and, if needed, decrypt a stored secret. `Ok(None)` when the keychain
/// has no entry for this id.
pub async fn read_stored_secret(
    state: &AppState,
    pool: &SqlitePool,
    credential_id: &str,
) -> Result<Option<String>, String> {
    let raw = match credentials::get_credential(credential_id) {
        Ok(raw) => raw,
        Err(_) => return Ok(None),
    };

    if !has_master_password(pool).await {
        return Ok(Some(raw));
    }

    let mp = state.master_password.read().await;
    let Some(ref key) = *mp else {
        return Err(LOCKED_MESSAGE.to_string());
    };

    if !crypto::looks_encrypted(&raw) {
        // Saved before the master password was enabled: use it, and encrypt
        // it now so it does not stay in plain form.
        if let Ok(encrypted) = crypto::encrypt(&raw, key) {
            let _ = credentials::store_credential(credential_id, &encrypted);
        }
        return Ok(Some(raw));
    }

    let plain = crypto::decrypt(&raw, key).map_err(|e| format!("Failed to decrypt credential: {}", e))?;
    if crypto::needs_upgrade(&raw) {
        if let Ok(encrypted) = crypto::encrypt(&plain, key) {
            let _ = credentials::store_credential(credential_id, &encrypted);
        }
    }
    Ok(Some(plain))
}

/// Store a secret, encrypting it when a master password is configured.
pub async fn store_secret(
    state: &AppState,
    pool: &SqlitePool,
    credential_id: &str,
    secret: &str,
) -> Result<(), String> {
    let value = if has_master_password(pool).await {
        let mp = state.master_password.read().await;
        let Some(ref key) = *mp else {
            return Err(LOCKED_MESSAGE.to_string());
        };
        crypto::encrypt(secret, key).map_err(|e| format!("Failed to encrypt credential: {}", e))?
    } else {
        secret.to_string()
    };
    credentials::store_credential(credential_id, &value).map_err(|e| e.to_string())
}

/// Resolve the password sent with a connect request.
///
/// The UI sends a saved profile's `credential_id` instead of the secret
/// itself; anything else is a password typed by the user.
pub async fn resolve_request_secret(
    state: &AppState,
    pool: &SqlitePool,
    value: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(value) = value else { return Ok(None) };
    if is_profile_credential_id(pool, value).await {
        return match read_stored_secret(state, pool, value).await? {
            Some(secret) => Ok(Some(secret)),
            None => Err(
                "The saved password for this profile was not found in the system keychain. Edit the profile and enter it again."
                    .to_string(),
            ),
        };
    }
    Ok(Some(value.to_string()))
}

/// Re-encrypt every saved secret with the current master password: encrypts
/// plain-text entries and upgrades legacy-format ones. Returns how many
/// entries were rewritten.
pub async fn migrate_all(pool: &SqlitePool, master_password: &str) -> usize {
    let mut ids: Vec<(String,)> = sqlx::query_as(
        "SELECT DISTINCT credential_id FROM connection_profiles WHERE credential_id IS NOT NULL AND credential_id != ''",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    // Plugins' saved tokens too.
    ids.extend(crate::commands::plugin_secrets::indexed_ids(pool).await.into_iter().map(|id| (id,)));

    let mut rewritten = 0;
    for (id,) in ids {
        let Ok(raw) = credentials::get_credential(&id) else { continue };
        let plain = if !crypto::looks_encrypted(&raw) {
            raw.clone()
        } else if crypto::needs_upgrade(&raw) {
            match crypto::decrypt(&raw, master_password) {
                Ok(p) => p,
                Err(_) => continue,
            }
        } else {
            continue;
        };
        if let Ok(encrypted) = crypto::encrypt(&plain, master_password) {
            if credentials::store_credential(&id, &encrypted).is_ok() {
                rewritten += 1;
            }
        }
    }
    rewritten
}

/// Put a profile's keychain-stored option secrets (private key, session
/// token, …) back into the options sent with a connect request. The profile
/// is found by id, or else by the credential id the UI sent as password.
pub async fn hydrate_options(
    state: &AppState,
    pool: &SqlitePool,
    profile_id: Option<&str>,
    password_value: Option<&str>,
    options: &mut std::collections::HashMap<String, String>,
) -> Result<(), String> {
    if !options.contains_key("secret_options") {
        return Ok(());
    }
    let id = match profile_id {
        Some(id) => Some(id.to_string()),
        None => match password_value {
            Some(v) if is_profile_credential_id(pool, v).await => {
                sqlx::query_as::<_, (String,)>("SELECT id FROM connection_profiles WHERE credential_id = ? LIMIT 1")
                    .bind(v)
                    .fetch_optional(pool)
                    .await
                    .ok()
                    .flatten()
                    .map(|r| r.0)
            }
            _ => None,
        },
    };
    match id {
        Some(id) => crate::commands::profiles::hydrate_secret_options(state, pool, &id, options).await,
        None => {
            options.remove("secret_options");
            Ok(())
        }
    }
}
