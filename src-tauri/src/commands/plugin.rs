use std::fs;
use std::path::{Path, PathBuf};
use serde_json::Value;
use tauri::{AppHandle, Manager, State, Emitter};
use async_trait::async_trait;

use crate::state::AppState;
use filepilot_core::provider::plugin::{PluginBridge, push_stream_chunk, close_stream};

// ── Tauri Plugin Bridge ────────────────────────────────────────────────

pub struct TauriPluginBridge {
    app_handle: AppHandle,
}

impl TauriPluginBridge {
    pub fn new(app_handle: AppHandle) -> Self {
        Self { app_handle }
    }
}

#[async_trait]
impl PluginBridge for TauriPluginBridge {
    async fn send_request(
        &self,
        plugin_id: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, String> {
        let request_id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = tokio::sync::oneshot::channel();

        // Register the pending response channel
        let state = self.app_handle.state::<AppState>();
        {
            let mut reqs = state.plugin_requests.lock().await;
            reqs.insert(request_id.clone(), tx);
        }

        // Emit IPC request event to frontend
        #[derive(serde::Serialize, Clone)]
        struct PluginRequestPayload {
            request_id: String,
            plugin_id: String,
            method: String,
            params: Value,
        }

        self.app_handle
            .emit(
                "plugin_request",
                PluginRequestPayload {
                    request_id: request_id.clone(),
                    plugin_id: plugin_id.to_string(),
                    method: method.to_string(),
                    params,
                },
            )
            .map_err(|e| format!("Failed to emit Tauri event: {}", e))?;

        // Await the response from the frontend. A plugin that never answers
        // (crashed, reloaded) must not hang the operation forever.
        match tokio::time::timeout(std::time::Duration::from_secs(300), rx).await {
            Ok(Ok(Ok(val))) => Ok(val),
            Ok(Ok(Err(err))) => Err(err),
            Ok(Err(_)) => Err("Plugin request was cancelled".to_string()),
            Err(_) => {
                state.plugin_requests.lock().await.remove(&request_id);
                Err(format!("Plugin did not answer '{}' within 5 minutes", method))
            }
        }
    }
}

// ── Helper: Get Plugins Directory ──────────────────────────────────────

fn get_plugins_dir(app_handle: &AppHandle) -> Result<PathBuf, String> {
    let app_dir = crate::data_dir(app_handle).map_err(|e| format!("Failed to get App Data dir: {}", e))?;
    let plugins_dir = app_dir.join("plugins");
    if !plugins_dir.exists() {
        fs::create_dir_all(&plugins_dir)
            .map_err(|e| format!("Failed to create plugins dir: {}", e))?;
    }
    Ok(plugins_dir)
}

/// The folder of a plugin inside the plugins directory. The id comes from a
/// manifest file (or the UI) and becomes a folder name, so it must be a plain
/// name: "..", "a/b" or "C:\x" would reach outside the plugins directory, where
/// install and delete remove folders.
fn plugin_dir_for(plugins_dir: &Path, plugin_id: &str) -> Result<PathBuf, String> {
    let valid = !plugin_id.is_empty()
        && plugin_id.len() <= 128
        && plugin_id != "."
        && plugin_id != ".."
        && plugin_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if !valid {
        return Err(format!(
            "Invalid plugin id '{}': use only letters, digits, '.', '_' and '-'",
            plugin_id
        ));
    }
    Ok(plugins_dir.join(plugin_id))
}

// ── Helper: Recursive Directory Copy ────────────────────────────────────

fn copy_dir_all(src: impl AsRef<Path>, dst: impl AsRef<Path>) -> std::io::Result<()> {
    fs::create_dir_all(&dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        if ty.is_dir() {
            copy_dir_all(entry.path(), dst.as_ref().join(entry.file_name()))?;
        } else {
            fs::copy(entry.path(), dst.as_ref().join(entry.file_name()))?;
        }
    }
    Ok(())
}

// ── Tauri Commands ─────────────────────────────────────────────────────

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct PluginDetails {
    pub manifest: Value,
    pub enabled: bool,
    /// Its own icon (manifest "icon": "icon.svg"), as a data: address.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub icon: Option<String>,
    /// The SHA-256 of the catalogue file it was installed from (to see a new build).
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub installed_sha256: Option<String>,
}

/// Where FilePilot notes how a plugin was installed, inside its folder.
const INSTALL_RECORD: &str = ".filepilot-install.json";

fn write_install_record(dir: &Path, sha256: &str, url: &str) {
    let record = serde_json::json!({ "sha256": sha256.to_ascii_lowercase(), "url": url, "installed_at": chrono::Utc::now().to_rfc3339() });
    let _ = fs::write(dir.join(INSTALL_RECORD), record.to_string());
}

/// The SHA-256 of the catalogue file a plugin folder came from, if it came from the catalogue.
fn installed_sha(dir: &Path) -> Option<String> {
    let v: Value = serde_json::from_str(&fs::read_to_string(dir.join(INSTALL_RECORD)).ok()?).ok()?;
    v.get("sha256").and_then(Value::as_str).filter(|s| s.len() == 64).map(str::to_string)
}

/// Largest icon file a plugin may have.
const MAX_ICON_BYTES: usize = 64 * 1024;

/// The kind of picture an icon file name says it is ("icon.svg"), if any.
fn icon_kind(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".svg") {
        Some("image/svg+xml")
    } else if lower.ends_with(".png") {
        Some("image/png")
    } else {
        None
    }
}

/// An icon file's bytes as a data: address, if they are what the name says.
fn icon_data_uri(name: &str, bytes: &[u8]) -> Option<String> {
    use base64::Engine;
    let kind = icon_kind(name)?;
    if bytes.is_empty() || bytes.len() > MAX_ICON_BYTES {
        return None;
    }
    let looks_right = match kind {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        _ => String::from_utf8_lossy(&bytes[..bytes.len().min(2048)]).contains("<svg"),
    };
    looks_right.then(|| format!("data:{};base64,{}", kind, base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// The plugin's own icon file (manifest "icon": "icon.svg"), read from its folder.
fn icon_from_folder(dir: &Path, manifest: &Value) -> Option<String> {
    let name = manifest.get("icon")?.as_str()?;
    icon_kind(name)?;
    let file = dir.join(name);
    // Only a file inside the plugin's folder.
    let inside = matches!((file.canonicalize(), dir.canonicalize()), (Ok(f), Ok(d)) if f.starts_with(&d));
    if !inside {
        return None;
    }
    let bytes = fs::read(&file).ok()?;
    icon_data_uri(name, &bytes)
}

/// List all plugins in app data directory.
#[tauri::command]
pub async fn list_plugins(
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<PluginDetails>, String> {
    let plugins_dir = get_plugins_dir(&app_handle)?;
    let mut list = Vec::new();

    // Load disabled list from DB
    let pool = state.get_db().await?;
    let row: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'disabled_plugins'")
        .fetch_optional(&pool)
        .await
        .map_err(|e| e.to_string())?;
        
    let disabled_ids: Vec<String> = if let Some((json_str,)) = row {
        serde_json::from_str(&json_str).unwrap_or_default()
    } else {
        Vec::new()
    };

    if let Ok(entries) = fs::read_dir(plugins_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                let manifest_path = path.join("manifest.json");
                if manifest_path.exists() {
                    if let Ok(content) = fs::read_to_string(&manifest_path) {
                        if let Ok(manifest) = serde_json::from_str::<Value>(&content) {
                            if let Some(id) = manifest.get("id").and_then(|v| v.as_str()) {
                                let enabled = !disabled_ids.contains(&id.to_string());
                                let icon = icon_from_folder(&path, &manifest);
                                let installed_sha256 = installed_sha(&path);
                                list.push(PluginDetails {
                                    manifest,
                                    enabled,
                                    icon,
                                    installed_sha256,
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(list)
}

/// Load a plugin script content.
#[tauri::command]
pub async fn load_plugin_script(
    app_handle: AppHandle,
    plugin_id: String,
) -> Result<String, String> {
    let plugins_dir = get_plugins_dir(&app_handle)?;
    let plugin_dir = plugin_dir_for(&plugins_dir, &plugin_id)?;
    let manifest_path = plugin_dir.join("manifest.json");
    
    if !manifest_path.exists() {
        return Err(format!("Plugin manifest not found: {}", plugin_id));
    }

    let manifest_content = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Failed to read manifest: {}", e))?;
    let manifest: Value = serde_json::from_str(&manifest_content)
        .map_err(|e| format!("Failed to parse manifest JSON: {}", e))?;

    let entry_file = manifest
        .get("entry")
        .and_then(|v| v.as_str())
        .unwrap_or("index.js");

    let script_path = plugin_dir.join(entry_file);
    if !script_path.exists() {
        return Err(format!("Plugin entry file not found at {:?}", script_path));
    }
    // The entry must be a file of this plugin, not "../../somewhere".
    let inside = match (script_path.canonicalize(), plugin_dir.canonicalize()) {
        (Ok(script), Ok(dir)) => script.starts_with(dir),
        _ => false,
    };
    if !inside {
        return Err(format!("Plugin entry '{}' is outside the plugin folder", entry_file));
    }

    fs::read_to_string(script_path).map_err(|e| format!("Failed to read plugin script: {}", e))
}

/// Permissions a plugin may ask for. Anything else is refused at install:
/// an unknown permission could be one a newer FilePilot gives meaning to.
pub const KNOWN_PERMISSIONS: [&str; 10] = ["network", "files:read", "files:write", "ssh", "uploads", "programs", "proxy", "git", "database", "sockets"];

fn check_known_permissions(manifest: &Value) -> Result<(), String> {
    let unknown: Vec<String> = manifest
        .get("permissions")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|p| p.as_str())
                .filter(|p| !KNOWN_PERMISSIONS.contains(p))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if unknown.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "The plugin asks for permissions this version of FilePilot does not know ({}). Update FilePilot first.",
            unknown.join(", ")
        ))
    }
}

/// A plugin folder's manifest, checked: its id, its entry file inside the
/// folder, and its permissions. Returns the manifest and the entry's path.
fn read_plugin_folder(dir: &Path) -> Result<(Value, PathBuf), String> {
    let manifest_path = dir.join("manifest.json");
    if !manifest_path.exists() {
        return Err("The folder has no manifest.json".to_string());
    }
    let manifest: Value = serde_json::from_str(
        &fs::read_to_string(&manifest_path).map_err(|e| format!("Failed to read manifest: {}", e))?,
    )
    .map_err(|e| format!("manifest.json is not valid JSON: {}", e))?;
    let id = manifest
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "manifest.json must contain 'id'".to_string())?;
    // Same rules as installed plugins' folder names.
    plugin_dir_for(dir, id)?;
    check_known_permissions(&manifest)?;
    let entry = manifest.get("entry").and_then(|v| v.as_str()).unwrap_or("index.js");
    let script = dir.join(entry);
    let inside = match (script.canonicalize(), dir.canonicalize()) {
        (Ok(s), Ok(d)) => s.starts_with(d),
        _ => false,
    };
    if !inside {
        return Err(format!("The entry file '{}' is missing or outside the plugin folder", entry));
    }
    Ok((manifest, script))
}

/// Choose a plugin folder (to inspect before installing, or to develop).
#[tauri::command]
pub async fn pick_plugin_folder() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_title("Choose a plugin folder (with manifest.json)")
        .pick_folder()
        .await
        .map(|f| f.path().to_string_lossy().to_string())
}

/// The manifest of a plugin folder, to show what it asks for before installing.
#[tauri::command]
pub async fn inspect_plugin_folder(path: String) -> Result<Value, String> {
    read_plugin_folder(Path::new(&path)).map(|(m, _)| m)
}

/// A plugin being developed, read straight from its folder (not installed).
/// `stamp` changes whenever its manifest or entry file changes.
#[derive(serde::Serialize)]
pub struct DevPlugin {
    pub manifest: Value,
    pub script: String,
    pub stamp: u64,
    pub icon: Option<String>,
}

#[tauri::command]
pub async fn read_dev_plugin(path: String) -> Result<DevPlugin, String> {
    let dir = Path::new(&path);
    let (manifest, script_path) = read_plugin_folder(dir)?;
    let mtime = |p: &Path| {
        fs::metadata(p)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    };
    let stamp = mtime(&dir.join("manifest.json")).max(mtime(&script_path));
    let script = fs::read_to_string(&script_path).map_err(|e| format!("Failed to read plugin script: {}", e))?;
    let icon = icon_from_folder(dir, &manifest);
    Ok(DevPlugin { manifest, script, stamp, icon })
}

/// Install a plugin from a source directory.
#[tauri::command]
pub async fn install_plugin(
    app_handle: AppHandle,
    src_path: String,
) -> Result<(), String> {
    let src = Path::new(&src_path);
    if !src.exists() {
        return Err("Source path does not exist".to_string());
    }

    // Determine target plugin ID by reading source manifest.json
    let manifest_path = src.join("manifest.json");
    if !manifest_path.exists() {
        return Err("Source directory must contain manifest.json".to_string());
    }

    let manifest_content = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Failed to read manifest: {}", e))?;
    let manifest: Value = serde_json::from_str(&manifest_content)
        .map_err(|e| format!("Failed to parse manifest JSON: {}", e))?;

    let plugin_id = manifest
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "manifest.json must contain 'id'".to_string())?;
    check_known_permissions(&manifest)?;

    let plugins_dir = get_plugins_dir(&app_handle)?;
    let dest_dir = plugin_dir_for(&plugins_dir, plugin_id)?;

    // Clean up destination directory if it exists
    if dest_dir.exists() {
        let _ = fs::remove_dir_all(&dest_dir);
    }

    copy_dir_all(src, &dest_dir)
        .map_err(|e| format!("Failed to copy plugin files: {}", e))?;

    Ok(())
}

/// Delete a plugin.
#[tauri::command]
pub async fn delete_plugin(
    app_handle: AppHandle,
    plugin_id: String,
) -> Result<(), String> {
    let plugins_dir = get_plugins_dir(&app_handle)?;
    let plugin_dir = plugin_dir_for(&plugins_dir, &plugin_id)?;
    if plugin_dir.exists() {
        fs::remove_dir_all(plugin_dir)
            .map_err(|e| format!("Failed to delete plugin files: {}", e))?;
    }
    // Its saved tokens and passwords go with it.
    if let Ok(pool) = app_handle.state::<AppState>().get_db().await {
        super::plugin_secrets::delete_plugin_secrets(&pool, &plugin_id).await;
        // And what it stored (FilePilotAPI.storage).
        super::plugin_store::delete_all(&pool, &plugin_id).await;
    }
    Ok(())
}

/// Enable or disable a plugin.
#[tauri::command]
pub async fn toggle_plugin(
    state: State<'_, AppState>,
    plugin_id: String,
    enabled: bool,
) -> Result<(), String> {
    let pool = state.get_db().await?;

    let row: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'disabled_plugins'")
        .fetch_optional(&pool)
        .await
        .map_err(|e| e.to_string())?;
        
    let mut disabled_ids: Vec<String> = if let Some((json_str,)) = row {
        serde_json::from_str(&json_str).unwrap_or_default()
    } else {
        Vec::new()
    };

    if enabled {
        disabled_ids.retain(|id| id != &plugin_id);
    } else if !disabled_ids.contains(&plugin_id) {
        disabled_ids.push(plugin_id);
    }

    let serialized = serde_json::to_string(&disabled_ids).map_err(|e| e.to_string())?;
    
    sqlx::query("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('disabled_plugins', ?)")
        .bind(&serialized)
        .execute(&pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Receive a response from the frontend for a plugin request.
#[tauri::command]
pub async fn respond_plugin_request(
    state: State<'_, AppState>,
    request_id: String,
    success: bool,
    value: Value,
) -> Result<(), String> {
    let mut reqs = state.plugin_requests.lock().await;
    if let Some(tx) = reqs.remove(&request_id) {
        if success {
            let _ = tx.send(Ok(value));
        } else {
            let err_msg = value.as_str().unwrap_or("Unknown error").to_string();
            let _ = tx.send(Err(err_msg));
        }
        Ok(())
    } else {
        Err(format!("Request ID '{}' not found in pending requests", request_id))
    }
}

/// Push a stream chunk (download stream).
#[tauri::command]
pub async fn plugin_push_chunk(
    stream_id: String,
    chunk_base64: String,
) -> Result<(), String> {
    use base64::Engine;
    let data = base64::prelude::BASE64_STANDARD
        .decode(&chunk_base64)
        .map_err(|e| format!("Failed to decode base64 chunk: {}", e))?;
        
    push_stream_chunk(&stream_id, data)
}

/// Close a download stream (EOF).
#[tauri::command]
pub async fn plugin_close_stream(
    stream_id: String,
) -> Result<(), String> {
    close_stream(&stream_id)
}

/// Pop a native file dialog to choose a folder and install it as a plugin.
#[tauri::command]
pub async fn select_and_install_plugin(
    app_handle: AppHandle,
) -> Result<bool, String> {
    let folder_path = rfd::FileDialog::new()
        .set_title("Select Plugin Folder (must contain manifest.json)")
        .pick_folder();

    if let Some(path) = folder_path {
        let src_path = path.to_string_lossy().to_string();
        install_plugin(app_handle, src_path).await?;
        Ok(true)
    } else {
        Ok(false) // cancelled
    }
}


// ── Marketplace ────────────────────────────────────────────────────────
//
// The catalogue is a JSON file in a GitHub repository (see
// docs/plugin-marketplace). Each entry points at a release zip and gives its
// SHA-256, so what is installed is exactly what the catalogue reviewed.

/// Where the catalogue lives unless Settings says otherwise.
pub const DEFAULT_REGISTRY_URL: &str = "https://raw.githubusercontent.com/abhibagul/filepilot-plugins/main/registry.json";

const MAX_REGISTRY_BYTES: usize = 2 * 1024 * 1024;
const MAX_PLUGIN_ZIP_BYTES: usize = 25 * 1024 * 1024;
const MAX_PLUGIN_UNPACKED_BYTES: u64 = 100 * 1024 * 1024;

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("FilePilot/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

/// Where catalogues and plugins may come from: https, and in development
/// builds (npm run tauri dev) also this computer over http, to try a
/// catalogue before publishing it. Released builds take https only.
fn allowed_source(url: &reqwest::Url) -> bool {
    match url.scheme() {
        "https" => true,
        "http" => cfg!(debug_assertions) && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        _ => false,
    }
}

fn allowed_source_text(url: &str) -> bool {
    reqwest::Url::parse(url).map(|u| allowed_source(&u)).unwrap_or(false)
}

/// Download at most `limit` bytes from an https URL (or this computer, in development builds).
async fn download_limited(url: &str, limit: usize) -> Result<Vec<u8>, String> {
    download_with_progress(url, limit, |_, _| {}).await
}

/// As download_limited, telling `progress` the bytes received so far and the size when the server says it.
async fn download_with_progress(url: &str, limit: usize, mut progress: impl FnMut(u64, Option<u64>)) -> Result<Vec<u8>, String> {
    let parsed = reqwest::Url::parse(url).map_err(|e| format!("Invalid URL {}: {}", url, e))?;
    if !allowed_source(&parsed) {
        return Err(if cfg!(debug_assertions) {
            "Only https:// downloads are allowed (and http://localhost in development builds)".to_string()
        } else {
            "Only https:// downloads are allowed".to_string()
        });
    }
    let mut response = http_client()?
        .get(parsed)
        .send()
        .await
        .map_err(|e| format!("Download failed: {}", e))?;
    if !response.status().is_success() {
        return Err(format!("Download failed: the server answered {}", response.status()));
    }
    if response.content_length().is_some_and(|n| n as usize > limit) {
        return Err(format!("The download is larger than {} MB", limit / 1024 / 1024));
    }
    let total = response.content_length();
    let mut body = Vec::new();
    progress(0, total);
    while let Some(chunk) = response.chunk().await.map_err(|e| format!("Download failed: {}", e))? {
        body.extend_from_slice(&chunk);
        if body.len() > limit {
            return Err(format!("The download is larger than {} MB", limit / 1024 / 1024));
        }
        progress(body.len() as u64, total);
    }
    Ok(body)
}

async fn registry_url(state: &AppState) -> String {
    if let Ok(pool) = state.get_db().await {
        let row: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'plugin_registry_url'")
            .fetch_optional(&pool)
            .await
            .unwrap_or(None);
        if let Some((url,)) = row.filter(|(u,)| !u.trim().is_empty()) {
            return url.trim().to_string();
        }
    }
    DEFAULT_REGISTRY_URL.to_string()
}

/// The plugin catalogue: `{ "url": ..., "plugins": [ ... ] }`.
#[tauri::command]
pub async fn fetch_plugin_registry(state: State<'_, AppState>) -> Result<Value, String> {
    let url = registry_url(&state).await;
    let body = download_limited(&url, MAX_REGISTRY_BYTES)
        .await
        .map_err(|e| format!("Could not load the plugin catalogue from {}: {}", url, e))?;
    let registry: Value = serde_json::from_slice(&body).map_err(|e| format!("The plugin catalogue is not valid JSON: {}", e))?;
    let plugins = registry
        .get("plugins")
        .and_then(|p| p.as_array())
        .ok_or("The plugin catalogue has no \"plugins\" list")?;
    // Keep only entries that can be installed safely.
    let valid: Vec<Value> = plugins
        .iter()
        .filter(|p| {
            let s = |k: &str| p.get(k).and_then(|v| v.as_str()).unwrap_or("");
            !s("id").is_empty()
                && !s("name").is_empty()
                && allowed_source_text(s("download"))
                && s("sha256").len() == 64
                && s("sha256").chars().all(|c| c.is_ascii_hexdigit())
        })
        .cloned()
        .collect();
    Ok(serde_json::json!({ "url": url, "plugins": valid }))
}

/// Find the folder holding manifest.json: the archive root or its only folder
/// (GitHub release zips usually wrap everything in one).
fn find_plugin_root(dir: &Path) -> Option<PathBuf> {
    if dir.join("manifest.json").is_file() {
        return Some(dir.to_path_buf());
    }
    let subdirs: Vec<PathBuf> = fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    match subdirs.as_slice() {
        [only] if only.join("manifest.json").is_file() => Some(only.clone()),
        _ => None,
    }
}

/// Unpack a zip into `dest`, refusing paths that leave it and archives that
/// unpack to more than the size limit.
fn unzip_safely(bytes: &[u8], dest: &Path) -> Result<(), String> {
    use std::io::Read;
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| format!("Not a valid zip file: {}", e))?;
    let mut total: u64 = 0;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(relative) = file.enclosed_name() else {
            return Err(format!("The archive contains an unsafe path: {}", file.name()));
        };
        let out = dest.join(relative);
        if file.is_dir() {
            fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut data = Vec::new();
        (&mut file)
            .take(MAX_PLUGIN_UNPACKED_BYTES - total + 1)
            .read_to_end(&mut data)
            .map_err(|e| e.to_string())?;
        total += data.len() as u64;
        if total > MAX_PLUGIN_UNPACKED_BYTES {
            return Err("The plugin unpacks to more than 100 MB".to_string());
        }
        fs::write(&out, data).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A downloaded plugin may not ask for more than the catalogue showed the user
/// before they agreed to install it.
fn check_permissions(manifest: &Value, listed: &[String]) -> Result<(), String> {
    let asked: Vec<&str> = manifest
        .get("permissions")
        .and_then(|p| p.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    let extra: Vec<&str> = asked.into_iter().filter(|p| !listed.iter().any(|l| l == p)).collect();
    if extra.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "The plugin asks for permissions the catalogue does not list ({}). It was not installed.",
            extra.join(", ")
        ))
    }
}

/// How an install from the catalogue is going, for its dialog: the step (download, check, install) and,
/// while downloading, the bytes received and the size when known.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallProgress<'a> {
    plugin_id: &'a str,
    step: &'a str,
    received: u64,
    total: Option<u64>,
}

/// Install a plugin from the catalogue: download its zip, check it is the
/// one the catalogue lists (SHA-256) and that it is the plugin expected.
/// Says how it goes in "plugin-install-progress" events.
#[tauri::command]
pub async fn install_plugin_from_url(
    app_handle: AppHandle,
    url: String,
    sha256: String,
    plugin_id: String,
    permissions: Option<Vec<String>>,
) -> Result<Value, String> {
    use sha2::{Digest, Sha256};
    let plugins_dir = get_plugins_dir(&app_handle)?;
    // Check the id before downloading anything.
    plugin_dir_for(&plugins_dir, &plugin_id)?;

    let say = |step: &str, received: u64, total: Option<u64>| {
        let _ = app_handle.emit("plugin-install-progress", InstallProgress { plugin_id: &plugin_id, step, received, total });
    };
    // Each step, and the download about every 64 KB (and at its end).
    let mut said = 0u64;
    let bytes = download_with_progress(&url, MAX_PLUGIN_ZIP_BYTES, |received, total| {
        if received == 0 || received >= said + 64 * 1024 || total == Some(received) {
            said = received;
            say("download", received, total);
        }
    })
    .await?;
    say("check", bytes.len() as u64, Some(bytes.len() as u64));
    let actual = format!("{:x}", Sha256::digest(&bytes));
    if !actual.eq_ignore_ascii_case(sha256.trim()) {
        return Err(format!(
            "The downloaded file does not match the catalogue (SHA-256 {} instead of {}). It was not installed.",
            actual,
            sha256.trim()
        ));
    }

    say("install", bytes.len() as u64, Some(bytes.len() as u64));
    let staging = std::env::temp_dir().join(format!("filepilot-plugin-{}", uuid::Uuid::new_v4()));
    let result = (|| -> Result<Value, String> {
        fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
        unzip_safely(&bytes, &staging)?;
        let root = find_plugin_root(&staging).ok_or("The archive has no manifest.json")?;
        let manifest: Value = serde_json::from_str(
            &fs::read_to_string(root.join("manifest.json")).map_err(|e| format!("Failed to read manifest: {}", e))?,
        )
        .map_err(|e| format!("manifest.json is not valid JSON: {}", e))?;
        let id = manifest.get("id").and_then(|v| v.as_str()).unwrap_or("");
        if id != plugin_id {
            return Err(format!("The archive contains plugin '{}', not '{}'", id, plugin_id));
        }
        check_permissions(&manifest, permissions.as_deref().unwrap_or(&[]))?;
        check_known_permissions(&manifest)?;
        let dest_dir = plugin_dir_for(&plugins_dir, id)?;
        // Replace an older version.
        if dest_dir.exists() {
            fs::remove_dir_all(&dest_dir).map_err(|e| format!("Could not remove the old version: {}", e))?;
        }
        copy_dir_all(&root, &dest_dir).map_err(|e| format!("Failed to copy plugin files: {}", e))?;
        write_install_record(&dest_dir, &actual, &url);
        Ok(manifest)
    })();
    let _ = fs::remove_dir_all(&staging);
    result
}

// ── A plugin's page: README, changelog, manifest ─────────────────────────

/// Largest README or changelog shown.
const MAX_PAGE_TEXT: usize = 512 * 1024;

/// What a plugin's page shows besides its manifest.
#[derive(serde::Serialize, Default)]
pub struct PluginPage {
    pub manifest: Option<Value>,
    pub readme: Option<String>,
    pub changelog: Option<String>,
    pub icon: Option<String>,
}

/// README.md / CHANGELOG.md (any case) of a folder, cut to a sensible size.
fn page_texts(dir: &Path) -> PluginPage {
    let mut page = PluginPage::default();
    let Ok(entries) = fs::read_dir(dir) else { return page };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_lowercase();
        let slot = match name.as_str() {
            "readme.md" => &mut page.readme,
            "changelog.md" => &mut page.changelog,
            _ => continue,
        };
        if let Ok(bytes) = fs::read(e.path()) {
            *slot = Some(String::from_utf8_lossy(&bytes[..bytes.len().min(MAX_PAGE_TEXT)]).into_owned());
        }
    }
    page
}

/// The page of an installed plugin, or of one loaded from a folder.
#[tauri::command]
pub async fn plugin_page(app_handle: AppHandle, plugin_id: String, dev_path: Option<String>) -> Result<PluginPage, String> {
    let dir = match dev_path {
        // Only folders FilePilot loads plugins from.
        Some(path) => {
            let dir = PathBuf::from(&path);
            if !dir.join("manifest.json").is_file() {
                return Err("Not a plugin folder".into());
            }
            dir
        }
        None => plugin_dir_for(&get_plugins_dir(&app_handle)?, &plugin_id)?,
    };
    let mut page = page_texts(&dir);
    if let Ok(text) = fs::read_to_string(dir.join("manifest.json")) {
        if let Ok(manifest) = serde_json::from_str::<Value>(&text) {
            page.icon = icon_from_folder(&dir, &manifest);
        }
    }
    Ok(page)
}

/// The manifest, README and changelog inside a plugin zip, read in memory.
fn page_from_zip(bytes: &[u8], plugin_id: &str) -> Result<PluginPage, String> {
    use std::io::Read;
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| format!("Not a valid zip file: {}", e))?;
    // The folder of manifest.json: the root, or the one folder around it.
    let names: Vec<String> = archive.file_names().map(str::to_string).collect();
    let manifest_name = names
        .iter()
        .filter(|n| n.rsplit('/').next() == Some("manifest.json") && n.matches('/').count() <= 1)
        .min_by_key(|n| n.len())
        .ok_or("The archive has no manifest.json")?
        .clone();
    let prefix = manifest_name.trim_end_matches("manifest.json").to_string();
    let mut read = |name: &str| -> Option<String> {
        let mut f = archive.by_name(name).ok()?;
        let mut buf = Vec::new();
        (&mut f).take(MAX_PAGE_TEXT as u64).read_to_end(&mut buf).ok()?;
        Some(String::from_utf8_lossy(&buf).into_owned())
    };
    let manifest: Value = serde_json::from_str(&read(&manifest_name).ok_or("Could not read manifest.json")?)
        .map_err(|e| format!("manifest.json is not valid JSON: {}", e))?;
    if manifest.get("id").and_then(Value::as_str) != Some(plugin_id) {
        return Err(format!("The archive is not the plugin '{}'", plugin_id));
    }
    let find = |wanted: &str| names.iter().find(|n| n.strip_prefix(&prefix).map(|r| r.eq_ignore_ascii_case(wanted)).unwrap_or(false)).cloned();
    let (readme_name, changelog_name) = (find("README.md"), find("CHANGELOG.md"));
    let readme = readme_name.and_then(|n| read(&n));
    let changelog = changelog_name.and_then(|n| read(&n));
    // Its icon file, by the name the manifest gives (inside the plugin's folder only).
    let icon_name = manifest
        .get("icon")
        .and_then(Value::as_str)
        .filter(|n| icon_kind(n).is_some() && !n.contains("..") && !n.starts_with('/') && !n.contains('\\'))
        .map(|n| format!("{}{}", prefix, n));
    let icon = icon_name.and_then(|n| {
        let mut f = archive.by_name(&n).ok()?;
        let mut buf = Vec::new();
        (&mut f).take(MAX_ICON_BYTES as u64 + 1).read_to_end(&mut buf).ok()?;
        icon_data_uri(&n, &buf)
    });
    Ok(PluginPage {
        manifest: Some(manifest),
        readme,
        changelog,
        icon,
    })
}

/// The page of a plugin in the catalogue, before installing it: its zip is
/// downloaded and checked (SHA-256) as for installing, then read in memory.
#[tauri::command]
pub async fn preview_catalog_plugin(url: String, sha256: String, plugin_id: String) -> Result<PluginPage, String> {
    use sha2::{Digest, Sha256};
    let bytes = download_limited(&url, MAX_PLUGIN_ZIP_BYTES).await?;
    let actual = format!("{:x}", Sha256::digest(&bytes));
    if !actual.eq_ignore_ascii_case(sha256.trim()) {
        return Err("The plugin's file does not match the catalogue (SHA-256)".into());
    }
    page_from_zip(&bytes, &plugin_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugins_come_from_https_or_this_computer_while_developing() {
        assert!(allowed_source_text("https://github.com/a/b/releases/download/x/p.zip"));
        assert!(!allowed_source_text("http://example.com/p.zip"));
        assert!(!allowed_source_text("file:///C:/p.zip"));
        assert!(!allowed_source_text("http://localhost.example.com/p.zip"));
        // Tests are development builds: this computer is allowed; released builds refuse it.
        assert_eq!(allowed_source_text("http://localhost:8787/registry.json"), cfg!(debug_assertions));
        assert_eq!(allowed_source_text("http://127.0.0.1:8787/p.zip"), cfg!(debug_assertions));
    }

    #[test]
    fn the_catalogue_file_a_plugin_came_from_is_remembered() {
        let dir = std::env::temp_dir().join(format!("fp-install-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(installed_sha(&dir), None);
        write_install_record(&dir, &"AB".repeat(32), "https://example.com/p.zip");
        assert_eq!(installed_sha(&dir), Some("ab".repeat(32)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn plugin_icons_are_checked() {
        let svg = br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>"#;
        assert!(icon_data_uri("icon.svg", svg).unwrap().starts_with("data:image/svg+xml;base64,"));
        // A name that lies about its contents, a kind that is not allowed, too big.
        assert!(icon_data_uri("icon.png", svg).is_none());
        assert!(icon_data_uri("icon.gif", svg).is_none());
        assert!(icon_data_uri("icon.svg", &vec![b' '; MAX_ICON_BYTES + 1]).is_none());
        let dir = std::env::temp_dir().join(format!("fp-icon-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("icon.svg"), svg).unwrap();
        assert!(icon_from_folder(&dir, &serde_json::json!({ "icon": "icon.svg" })).is_some());
        // A lucide name, or a file outside the folder: no picture.
        assert!(icon_from_folder(&dir, &serde_json::json!({ "icon": "Cloud" })).is_none());
        assert!(icon_from_folder(&dir, &serde_json::json!({ "icon": "../icon.svg" })).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unknown_permissions_are_refused() {
        assert!(check_known_permissions(&serde_json::json!({ "permissions": ["network", "files:read", "files:write", "ssh"] })).is_ok());
        let err = check_known_permissions(&serde_json::json!({ "permissions": ["files:read", "everything"] })).unwrap_err();
        assert!(err.contains("everything"));
    }

    #[test]
    fn plugin_folders_are_checked() {
        let dir = std::env::temp_dir().join(format!("fp-plugin-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        assert!(read_plugin_folder(&dir).unwrap_err().contains("manifest.json"));
        fs::write(dir.join("manifest.json"), r#"{"id":"com.example.x","entry":"../outside.js"}"#).unwrap();
        assert!(read_plugin_folder(&dir).is_err());
        fs::write(dir.join("manifest.json"), r#"{"id":"com.example.x","permissions":["files:read"]}"#).unwrap();
        fs::write(dir.join("index.js"), "FilePilotAPI.log('info', 'hi');").unwrap();
        let (m, script) = read_plugin_folder(&dir).unwrap();
        assert_eq!(m["id"], "com.example.x");
        assert!(script.ends_with("index.js"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn permissions_must_be_listed_in_the_catalogue() {
        let m = serde_json::json!({ "id": "x", "permissions": ["network"] });
        assert!(check_permissions(&m, &[]).is_err());
        assert!(check_permissions(&m, &["network".to_string()]).is_ok());
        assert!(check_permissions(&serde_json::json!({ "id": "x" }), &[]).is_ok());
    }

    #[test]
    fn plugin_ids_cannot_escape() {
        let base = Path::new("plugins");
        assert!(plugin_dir_for(base, "com.example.ok-1").is_ok());
        for bad in ["..", "../x", "a/b", "C:\\x", ""] {
            assert!(plugin_dir_for(base, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn page_from_a_zip() {
        use std::io::Write;
        let mut buf = Vec::new();
        {
            let mut z = zip::ZipWriter::new(std::io::Cursor::new(&mut buf));
            let opts = zip::write::SimpleFileOptions::default();
            for (name, body) in [
                ("tools-1.0/manifest.json", r#"{"id":"my.tools","name":"Tools","version":"1.0.0"}"#),
                ("tools-1.0/Readme.md", "# Tools\n\nHello"),
                ("tools-1.0/CHANGELOG.md", "## 1.0.0\n- First"),
                ("tools-1.0/docs/manifest.json", r#"{"id":"other"}"#),
            ] {
                z.start_file(name, opts).unwrap();
                z.write_all(body.as_bytes()).unwrap();
            }
            z.finish().unwrap();
        }
        let page = page_from_zip(&buf, "my.tools").unwrap();
        assert_eq!(page.manifest.unwrap()["name"], "Tools");
        assert_eq!(page.readme.as_deref(), Some("# Tools\n\nHello"));
        assert!(page.changelog.unwrap().contains("First"));
        assert!(page_from_zip(&buf, "someone.else").is_err());
    }

    #[test]
    fn zip_with_wrapper_folder_and_unsafe_paths() {
        use std::io::Write;
        let mut buf = Vec::new();
        {
            let mut z = zip::ZipWriter::new(std::io::Cursor::new(&mut buf));
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("my-plugin-1.0/manifest.json", opts).unwrap();
            z.write_all(br#"{"id":"my.plugin","name":"x","version":"1.0"}"#).unwrap();
            z.start_file("my-plugin-1.0/index.js", opts).unwrap();
            z.write_all(b"// code").unwrap();
            z.finish().unwrap();
        }
        let dir = std::env::temp_dir().join(format!("fp-plugin-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        unzip_safely(&buf, &dir).unwrap();
        let root = find_plugin_root(&dir).unwrap();
        assert!(root.ends_with("my-plugin-1.0"));
        let _ = fs::remove_dir_all(&dir);

        let mut evil = Vec::new();
        {
            let mut z = zip::ZipWriter::new(std::io::Cursor::new(&mut evil));
            z.start_file("../escape.txt", zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(b"x").unwrap();
            z.finish().unwrap();
        }
        let dir = std::env::temp_dir().join(format!("fp-plugin-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        assert!(unzip_safely(&evil, &dir).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
