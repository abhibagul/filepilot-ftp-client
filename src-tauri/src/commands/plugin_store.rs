//! A plugin's own storage (FilePilotAPI.storage, FilePilot 0.9.1): JSON values by name, kept in the
//! settings database under "plugin-store:<id>:<key>", at most 1 MB a value, 500 names and 5 MB in all
//! for one plugin, and removed with the plugin. Also: a file or folder the person picks for a plugin.

use crate::state::AppState;
use sqlx::SqlitePool;
use tauri::State;

const MAX_VALUE: usize = 1024 * 1024;
const MAX_TOTAL: usize = 5 * 1024 * 1024;
const MAX_KEYS: usize = 500;

fn valid_part(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '/' | ' ' | '@'))
}

fn prefix(plugin_id: &str) -> Result<String, String> {
    let id_ok = !plugin_id.is_empty() && plugin_id.len() <= 128 && plugin_id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if !id_ok || plugin_id == "." || plugin_id == ".." {
        return Err(format!("Invalid plugin id '{}'", plugin_id));
    }
    Ok(format!("plugin-store:{}:", plugin_id))
}

fn key_of(plugin_id: &str, key: &str) -> Result<String, String> {
    if !valid_part(key, 200) {
        return Err(format!("Invalid storage name '{}': up to 200 letters, digits and . _ - : / @ or spaces", key));
    }
    Ok(format!("{}{}", prefix(plugin_id)?, key))
}

/// A LIKE pattern for the plugin's names (its id may hold _ , which LIKE reads as "any character").
fn like_of(plugin_id: &str) -> Result<String, String> {
    Ok(format!("{}%", prefix(plugin_id)?.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")))
}

pub async fn get(pool: &SqlitePool, plugin_id: &str, key: &str) -> Result<Option<String>, String> {
    let k = key_of(plugin_id, key)?;
    let row: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = ?").bind(k).fetch_optional(pool).await.map_err(|e| e.to_string())?;
    Ok(row.map(|r| r.0))
}

pub async fn keys(pool: &SqlitePool, plugin_id: &str) -> Result<Vec<(String, usize)>, String> {
    let p = prefix(plugin_id)?;
    let rows: Vec<(String, i64)> = sqlx::query_as("SELECT key, length(value) FROM app_settings WHERE key LIKE ? ESCAPE '\\' ORDER BY key")
        .bind(like_of(plugin_id)?)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().filter_map(|(k, n)| k.strip_prefix(&p).map(|s| (s.to_string(), n.max(0) as usize))).collect())
}

/// Saves (or with None, removes) one value; refused past the limits.
pub async fn set(pool: &SqlitePool, plugin_id: &str, key: &str, value: Option<String>) -> Result<(), String> {
    let k = key_of(plugin_id, key)?;
    let Some(v) = value else {
        sqlx::query("DELETE FROM app_settings WHERE key = ?").bind(k).execute(pool).await.map_err(|e| e.to_string())?;
        return Ok(());
    };
    if v.len() > MAX_VALUE {
        return Err(format!("“{}” is {} KB: a stored value is limited to 1 MB", key, v.len() / 1024));
    }
    let all = keys(pool, plugin_id).await?;
    let others: usize = all.iter().filter(|(n, _)| n != key).map(|(_, n)| *n).sum();
    if !all.iter().any(|(n, _)| n == key) && all.len() >= MAX_KEYS {
        return Err(format!("A plugin may store at most {} values", MAX_KEYS));
    }
    if others + v.len() > MAX_TOTAL {
        return Err("A plugin may store at most 5 MB: remove values it no longer needs".into());
    }
    sqlx::query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(k)
        .bind(v)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Everything a plugin stored (when it is removed).
pub async fn delete_all(pool: &SqlitePool, plugin_id: &str) {
    if let Ok(like) = like_of(plugin_id) {
        let _ = sqlx::query("DELETE FROM app_settings WHERE key LIKE ? ESCAPE '\\'").bind(like).execute(pool).await;
    }
}

#[tauri::command]
pub async fn plugin_store_get(state: State<'_, AppState>, plugin_id: String, key: String) -> Result<Option<String>, String> {
    get(&state.get_db().await?, &plugin_id, &key).await
}

#[tauri::command]
pub async fn plugin_store_set(state: State<'_, AppState>, plugin_id: String, key: String, value: Option<String>) -> Result<(), String> {
    set(&state.get_db().await?, &plugin_id, &key, value).await
}

#[tauri::command]
pub async fn plugin_store_keys(state: State<'_, AppState>, plugin_id: String) -> Result<Vec<String>, String> {
    Ok(keys(&state.get_db().await?, &plugin_id).await?.into_iter().map(|(k, _)| k).collect())
}

/// A file (or folder, or where to save) the person picks for a plugin.
#[tauri::command]
pub async fn plugin_pick_path(kind: String, title: Option<String>, name: Option<String>, extensions: Option<Vec<String>>) -> Option<String> {
    let mut d = rfd::AsyncFileDialog::new().set_title(title.as_deref().unwrap_or(match kind.as_str() {
        "folder" => "Choose a folder",
        "save" => "Save as",
        _ => "Choose a file",
    }));
    if let Some(ext) = extensions.filter(|e| !e.is_empty()) {
        let list: Vec<&str> = ext.iter().map(|s| s.as_str()).collect();
        d = d.add_filter("Files", &list).add_filter("All files", &["*"]);
    }
    let picked = match kind.as_str() {
        "folder" => d.pick_folder().await,
        "save" => {
            if let Some(n) = name {
                d = d.set_file_name(n);
            }
            d.save_file().await
        }
        _ => d.pick_file().await,
    };
    picked.map(|f| f.path().to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pool() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT)").execute(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn values_by_name_within_limits_and_gone_with_the_plugin() {
        let p = pool().await;
        set(&p, "com.ada.up_time", "checks", Some("[1,2]".into())).await.unwrap();
        set(&p, "com.ada.up_time", "a/b c", Some("{}".into())).await.unwrap();
        // Another plugin whose id differs only where LIKE's "_" would match anything.
        set(&p, "com.ada.upXtime", "checks", Some("other".into())).await.unwrap();
        assert_eq!(get(&p, "com.ada.up_time", "checks").await.unwrap().as_deref(), Some("[1,2]"));
        let names: Vec<String> = keys(&p, "com.ada.up_time").await.unwrap().into_iter().map(|k| k.0).collect();
        assert_eq!(names, vec!["a/b c", "checks"]);
        // Too big, bad names, bad ids.
        assert!(set(&p, "com.ada.up_time", "big", Some("x".repeat(MAX_VALUE + 1))).await.unwrap_err().contains("1 MB"));
        assert!(set(&p, "com.ada.up_time", "bad\nname", Some("1".into())).await.is_err());
        assert!(get(&p, "../x", "k").await.is_err());
        // Removed one by one, then all.
        set(&p, "com.ada.up_time", "a/b c", None).await.unwrap();
        assert_eq!(keys(&p, "com.ada.up_time").await.unwrap().len(), 1);
        delete_all(&p, "com.ada.up_time").await;
        assert!(keys(&p, "com.ada.up_time").await.unwrap().is_empty());
        assert_eq!(get(&p, "com.ada.upXtime", "checks").await.unwrap().as_deref(), Some("other"));
    }

    #[tokio::test]
    async fn five_megabytes_in_all() {
        let p = pool().await;
        let mb = "x".repeat(1000 * 1000);
        for i in 0..5 {
            set(&p, "p", &format!("k{i}"), Some(mb.clone())).await.unwrap();
        }
        assert!(set(&p, "p", "k5", Some(mb.clone())).await.unwrap_err().contains("5 MB"));
        // Replacing one is fine.
        set(&p, "p", "k0", Some(mb)).await.unwrap();
    }
}
