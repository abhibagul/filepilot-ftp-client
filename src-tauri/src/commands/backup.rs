//! Export and import FilePilot's settings as one JSON file, to move to another
//! computer or keep a backup: saved connections (without passwords or keys),
//! scheduled jobs, scripts, automations, pinned folders and preferences.
//!
//! Passwords are never written to this file. The encrypted connection backup
//! (Sidebar → Export) is the way to move those.

use crate::state::AppState;
use filepilot_core::db::connection_profiles::{self, ConnectionProfile};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use tauri::State;

const FORMAT: &str = "filepilot-settings";
const FORMAT_VERSION: u32 = 1;

/// Settings that hold secrets, or only make sense on this computer.
fn is_private_setting(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    k == "master_password_verify"
        || k == "corporate_vaults"
        || k == "webhook_url"
        || k == "disabled_plugins"
        || ["password", "token", "secret", "passphrase", "private_key", "api_key"]
            .iter()
            .any(|s| k.contains(s))
}

/// Profile options that hold secrets (or point at secrets in this keychain).
fn is_secret_option(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    k == "secret_options"
        || ["password", "token", "secret", "passphrase", "private_key"]
            .iter()
            .any(|s| k.contains(s))
}

#[derive(Serialize, Deserialize, Clone)]
struct ExportedProfile {
    id: String,
    name: String,
    protocol: Value,
    host: String,
    port: Option<u16>,
    username: Option<String>,
    #[serde(default)]
    options: HashMap<String, String>,
    folder: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
struct ExportedJob {
    name: String,
    source_profile: Option<String>,
    source_path: String,
    dest_profile: Option<String>,
    dest_path: String,
    direction: String,
    schedule: Option<String>,
    enabled: bool,
    options: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct SettingsFile {
    format: String,
    version: u32,
    app_version: String,
    exported_at: String,
    #[serde(default)]
    profiles: Vec<ExportedProfile>,
    #[serde(default)]
    sync_jobs: Vec<ExportedJob>,
    #[serde(default)]
    settings: HashMap<String, String>,
}

#[derive(Serialize, Default)]
pub struct ImportSummary {
    pub profiles_added: usize,
    pub profiles_existing: usize,
    pub jobs_added: usize,
    pub jobs_existing: usize,
    pub settings: usize,
}

async fn build_export(pool: &sqlx::SqlitePool) -> Result<SettingsFile, String> {
    let profiles = connection_profiles::list_profiles(pool)
        .await
        .map_err(|e| format!("Could not read connections: {}", e))?
        .into_iter()
        .map(|p| ExportedProfile {
            id: p.id,
            name: p.name,
            protocol: serde_json::to_value(p.protocol).unwrap_or(Value::Null),
            host: p.host,
            port: p.port,
            username: p.username,
            options: p.options.into_iter().filter(|(k, _)| !is_secret_option(k)).collect(),
            folder: p.folder,
            tags: p.tags,
        })
        .collect();

    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, Option<String>, String, Option<String>, String, String, Option<String>, i64, Option<String>)> =
        sqlx::query_as(
            "SELECT name, source_profile, source_path, dest_profile, dest_path, direction, schedule, enabled, options FROM sync_jobs ORDER BY created_at",
        )
        .fetch_all(pool)
        .await
        .map_err(|e| format!("Could not read scheduled jobs: {}", e))?;
    let sync_jobs = rows
        .into_iter()
        .map(|(name, source_profile, source_path, dest_profile, dest_path, direction, schedule, enabled, options)| ExportedJob {
            name,
            source_profile,
            source_path,
            dest_profile,
            dest_path,
            direction,
            schedule,
            enabled: enabled != 0,
            options,
        })
        .collect();

    let settings: Vec<(String, String)> = sqlx::query_as("SELECT key, value FROM app_settings")
        .fetch_all(pool)
        .await
        .map_err(|e| format!("Could not read settings: {}", e))?;
    let settings = settings.into_iter().filter(|(k, _)| !is_private_setting(k)).collect();

    Ok(SettingsFile {
        format: FORMAT.to_string(),
        version: FORMAT_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        exported_at: chrono::Utc::now().to_rfc3339(),
        profiles,
        sync_jobs,
        settings,
    })
}

/// Save the settings file. Returns false when the user cancels.
#[tauri::command]
pub async fn export_app_settings(state: State<'_, AppState>) -> Result<bool, String> {
    let pool = state.get_db().await?;
    let file = build_export(&pool).await?;
    let json = serde_json::to_string_pretty(&file).map_err(|e| e.to_string())?;
    let name = format!("filepilot-settings-{}.json", chrono::Local::now().format("%Y-%m-%d"));
    let Some(path) = rfd::AsyncFileDialog::new()
        .add_filter("FilePilot settings", &["json"])
        .set_file_name(&name)
        .save_file()
        .await
    else {
        return Ok(false);
    };
    tokio::fs::write(path.path(), json)
        .await
        .map_err(|e| format!("Could not write the file: {}", e))?;
    Ok(true)
}

async fn apply_import(pool: &sqlx::SqlitePool, file: SettingsFile) -> Result<ImportSummary, String> {
    if file.format != FORMAT {
        return Err("This is not a FilePilot settings file.".to_string());
    }
    if file.version > FORMAT_VERSION {
        return Err("This settings file was made by a newer FilePilot. Update FilePilot first.".to_string());
    }
    let mut summary = ImportSummary::default();
    let existing = connection_profiles::list_profiles(pool).await.map_err(|e| e.to_string())?;

    // Old profile id -> id on this computer, so jobs keep their endpoints.
    let mut ids: HashMap<String, String> = HashMap::new();
    for p in file.profiles {
        let Ok(protocol) = serde_json::from_value(p.protocol.clone()) else {
            continue; // a protocol this version does not know
        };
        let same = existing.iter().find(|e| {
            e.name == p.name && e.protocol == protocol && e.host == p.host && e.port == p.port && e.username == p.username
        });
        if let Some(e) = same {
            ids.insert(p.id, e.id.clone());
            summary.profiles_existing += 1;
            continue;
        }
        let new_id = uuid::Uuid::new_v4().to_string();
        let profile = ConnectionProfile {
            id: new_id.clone(),
            name: p.name,
            protocol,
            host: p.host,
            port: p.port,
            username: p.username,
            credential_id: None,
            options: p.options.into_iter().filter(|(k, _)| !is_secret_option(k)).collect(),
            folder: p.folder,
            tags: p.tags,
            created_at: None,
            updated_at: None,
        };
        connection_profiles::create_profile(pool, &profile)
            .await
            .map_err(|e| format!("Could not add connection \"{}\": {}", profile.name, e))?;
        ids.insert(p.id, new_id);
        summary.profiles_added += 1;
    }

    let map = |id: &Option<String>| -> Result<Option<String>, ()> {
        match id {
            None => Ok(None),
            Some(old) => ids.get(old).cloned().map(Some).ok_or(()),
        }
    };
    for job in file.sync_jobs {
        // A job whose connection was not in the file cannot run here.
        let (Ok(source), Ok(dest)) = (map(&job.source_profile), map(&job.dest_profile)) else {
            continue;
        };
        let (exists,): (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM sync_jobs WHERE name = ? AND source_path = ? AND dest_path = ? AND source_profile IS ? AND dest_profile IS ?",
        )
        .bind(&job.name)
        .bind(&job.source_path)
        .bind(&job.dest_path)
        .bind(&source)
        .bind(&dest)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
        if exists > 0 {
            summary.jobs_existing += 1;
            continue;
        }
        sqlx::query(
            "INSERT INTO sync_jobs (id, name, source_profile, source_path, dest_profile, dest_path, direction, schedule, enabled, options) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(&job.name)
        .bind(&source)
        .bind(&job.source_path)
        .bind(&dest)
        .bind(&job.dest_path)
        .bind(&job.direction)
        .bind(&job.schedule)
        .bind(job.enabled as i64)
        .bind(job.options.unwrap_or_else(|| "{}".to_string()))
        .execute(pool)
        .await
        .map_err(|e| format!("Could not add job \"{}\": {}", job.name, e))?;
        summary.jobs_added += 1;
    }

    for (key, value) in file.settings {
        if is_private_setting(&key) {
            continue;
        }
        sqlx::query("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)")
            .bind(&key)
            .bind(&value)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
        summary.settings += 1;
    }
    Ok(summary)
}

/// Pick a settings file and merge it in. Returns None when the user cancels.
/// Connections and jobs that already exist are kept as they are.
#[tauri::command]
pub async fn import_app_settings(state: State<'_, AppState>) -> Result<Option<ImportSummary>, String> {
    let Some(path) = rfd::AsyncFileDialog::new()
        .add_filter("FilePilot settings", &["json"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let bytes = tokio::fs::read(path.path())
        .await
        .map_err(|e| format!("Could not read the file: {}", e))?;
    if bytes.len() > 20 * 1024 * 1024 {
        return Err("The file is too large to be a settings file.".to_string());
    }
    let file: SettingsFile =
        serde_json::from_slice(&bytes).map_err(|e| format!("This is not a valid FilePilot settings file: {}", e))?;
    let pool = state.get_db().await?;
    let summary = apply_import(&pool, file).await?;
    Ok(Some(summary))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn temp_db() -> sqlx::SqlitePool {
        let path = std::env::temp_dir().join(format!("filepilot-backup-test-{}.db", uuid::Uuid::new_v4()));
        filepilot_core::db::init_db(&path).await.unwrap()
    }

    #[test]
    fn secrets_are_left_out() {
        assert!(is_private_setting("master_password_verify"));
        assert!(is_private_setting("plugin:x:api_token"));
        assert!(is_private_setting("webhook_url"));
        assert!(!is_private_setting("ui:filepilot_macros"));
        assert!(!is_private_setting("global_speed_limit"));
        assert!(is_secret_option("private_key_passphrase"));
        assert!(is_secret_option("secret_options"));
        assert!(is_secret_option("sas_token"));
        assert!(!is_secret_option("region"));
    }

    #[tokio::test]
    async fn export_then_import_into_an_empty_database() {
        let src = temp_db().await;
        let mut options = HashMap::new();
        options.insert("region".to_string(), "eu-west-1".to_string());
        options.insert("session_token".to_string(), "SECRET".to_string());
        let profile = ConnectionProfile {
            id: "p1".into(),
            name: "Shop".into(),
            protocol: serde_json::from_value(serde_json::json!("sftp")).unwrap(),
            host: "shop.example.com".into(),
            port: Some(22),
            username: Some("deploy".into()),
            credential_id: Some("cred-1".into()),
            options,
            folder: Some("Clients".into()),
            tags: vec![],
            created_at: None,
            updated_at: None,
        };
        connection_profiles::create_profile(&src, &profile).await.unwrap();
        sqlx::query("INSERT INTO sync_jobs (id, name, source_profile, source_path, dest_profile, dest_path, direction, schedule, enabled, options) VALUES ('j1', 'Backup', NULL, 'C:/site', 'p1', '/backup', 'upload', '0 2 * * *', 1, '{}')")
            .execute(&src)
            .await
            .unwrap();
        for (k, v) in [("ui:filepilot_macros", "[]"), ("master_password_verify", "x"), ("global_speed_limit", "1000")] {
            sqlx::query("INSERT INTO app_settings (key, value) VALUES (?, ?)").bind(k).bind(v).execute(&src).await.unwrap();
        }

        let file = build_export(&src).await.unwrap();
        let json = serde_json::to_string(&file).unwrap();
        assert!(!json.contains("SECRET"), "secrets must not be exported");
        assert!(!json.contains("cred-1"));
        assert!(!json.contains("master_password_verify"));

        let dst = temp_db().await;
        let summary = apply_import(&dst, serde_json::from_str(&json).unwrap()).await.unwrap();
        assert_eq!((summary.profiles_added, summary.jobs_added, summary.settings), (1, 1, 2));
        let (dest_profile,): (Option<String>,) = sqlx::query_as("SELECT dest_profile FROM sync_jobs").fetch_one(&dst).await.unwrap();
        let profiles = connection_profiles::list_profiles(&dst).await.unwrap();
        assert_eq!(dest_profile.as_deref(), Some(profiles[0].id.as_str()), "the job points at the imported connection");

        // Importing again adds nothing.
        let again = apply_import(&dst, serde_json::from_str(&json).unwrap()).await.unwrap();
        assert_eq!((again.profiles_added, again.profiles_existing, again.jobs_added, again.jobs_existing), (0, 1, 0, 1));
    }
}
