//! Plugin settings of type "password" (API tokens, webhook addresses): kept in
//! the system keychain like connection passwords, encrypted with the master
//! password when there is one. Values saved before 0.7.0 in the settings
//! database move to the keychain the first time they are read.

use crate::state::AppState;
use filepilot_core::credentials;
use sqlx::SqlitePool;
use tauri::State;

/// The list of keychain entries plugins have (to re-encrypt them with a new
/// master password, and to remove them with their plugin).
const INDEX_KEY: &str = "plugin_secret_ids";

fn valid_part(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// The keychain entry of one setting of one plugin.
pub fn credential_id(plugin_id: &str, key: &str) -> Result<String, String> {
    if !valid_part(plugin_id, 128) || plugin_id == "." || plugin_id == ".." {
        return Err(format!("Invalid plugin id '{}'", plugin_id));
    }
    if !valid_part(key, 64) {
        return Err(format!("Invalid setting name '{}': use letters, digits, '.', '_' and '-'", key));
    }
    Ok(format!("plugin:{}:{}", plugin_id, key))
}

/// Where the setting was kept before it moved to the keychain.
fn legacy_key(plugin_id: &str, key: &str) -> String {
    format!("plugin:{}:{}", plugin_id, key)
}

pub async fn indexed_ids(pool: &SqlitePool) -> Vec<String> {
    sqlx::query_as::<_, (String,)>("SELECT value FROM app_settings WHERE key = ?")
        .bind(INDEX_KEY)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .and_then(|(v,)| serde_json::from_str::<Vec<String>>(&v).ok())
        .unwrap_or_default()
}

async fn save_index(pool: &SqlitePool, ids: &[String]) -> Result<(), String> {
    sqlx::query("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)")
        .bind(INDEX_KEY)
        .bind(serde_json::to_string(ids).unwrap_or_else(|_| "[]".into()))
        .execute(pool)
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

async fn index_add(pool: &SqlitePool, id: &str) -> Result<(), String> {
    let mut ids = indexed_ids(pool).await;
    if !ids.iter().any(|x| x == id) {
        ids.push(id.to_string());
        save_index(pool, &ids).await?;
    }
    Ok(())
}

async fn delete_legacy(pool: &SqlitePool, plugin_id: &str, key: &str) {
    let _ = sqlx::query("DELETE FROM app_settings WHERE key = ?").bind(legacy_key(plugin_id, key)).execute(pool).await;
}

/// A plugin's secret setting, or None when it has none.
#[tauri::command]
pub async fn get_plugin_secret(state: State<'_, AppState>, plugin_id: String, key: String) -> Result<Option<String>, String> {
    let id = credential_id(&plugin_id, &key)?;
    let pool = state.get_db().await?;
    if let Some(v) = crate::secrets::read_stored_secret(&state, &pool, &id).await? {
        return Ok(Some(v));
    }
    // Saved in plain text by an older FilePilot: move it to the keychain.
    let legacy: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = ?")
        .bind(legacy_key(&plugin_id, &key))
        .fetch_optional(&pool)
        .await
        .map_err(|e| e.to_string())?;
    match legacy {
        Some((v,)) if !v.is_empty() => {
            crate::secrets::store_secret(&state, &pool, &id, &v).await?;
            index_add(&pool, &id).await?;
            delete_legacy(&pool, &plugin_id, &key).await;
            Ok(Some(v))
        }
        _ => Ok(None),
    }
}

/// Save a plugin's secret setting; an empty value removes it.
#[tauri::command]
pub async fn set_plugin_secret(state: State<'_, AppState>, plugin_id: String, key: String, value: String) -> Result<(), String> {
    let id = credential_id(&plugin_id, &key)?;
    let pool = state.get_db().await?;
    delete_legacy(&pool, &plugin_id, &key).await;
    if value.is_empty() {
        let _ = credentials::delete_credential(&id);
        let ids: Vec<String> = indexed_ids(&pool).await.into_iter().filter(|x| x != &id).collect();
        return save_index(&pool, &ids).await;
    }
    crate::secrets::store_secret(&state, &pool, &id, &value).await?;
    index_add(&pool, &id).await
}

/// Remove every secret a plugin saved (when the plugin is removed).
pub async fn delete_plugin_secrets(pool: &SqlitePool, plugin_id: &str) {
    let prefix = format!("plugin:{}:", plugin_id);
    let (gone, kept): (Vec<String>, Vec<String>) = indexed_ids(pool).await.into_iter().partition(|x| x.starts_with(&prefix));
    for id in &gone {
        let _ = credentials::delete_credential(id);
    }
    if !gone.is_empty() {
        let _ = save_index(pool, &kept).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_names_are_checked() {
        assert_eq!(credential_id("com.filepilot.cloudflare", "token").unwrap(), "plugin:com.filepilot.cloudflare:token");
        assert!(credential_id("..", "token").is_err());
        assert!(credential_id("a/b", "token").is_err());
        assert!(credential_id("com.x", "to ken").is_err());
        assert!(credential_id("com.x", "").is_err());
        assert!(credential_id("com.x", &"k".repeat(65)).is_err());
    }
}
