use crate::state::AppState;
use filepilot_core::provider::{local::LocalProvider, RemoteEntry, TransferProvider};
use tauri::State;
use crate::logger::{emit_log, LogLevel};

#[derive(serde::Serialize)]
pub struct ListingResult {
    pub resolved_path: String,
    pub entries: Vec<RemoteEntry>,
}

/// List a remote directory using an active connection.
#[tauri::command]
pub async fn list_directory(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
) -> Result<ListingResult, String> {
    emit_log(&app_handle, LogLevel::Command, &format!("listing directory: {}", path));

    let active_conn = state
        .connections
        .read()
        .await
        .get(&connection_id)
        .cloned()
        .ok_or_else(|| {
            let err = format!("Connection {} not found", connection_id);
            emit_log(&app_handle, LogLevel::Error, &err);
            err
        })?;
    let provider = active_conn.provider.read().await;
    match provider.list_dir(&path).await {
        Ok(mut entries) => {
            // Names no real file can have (`../x`, `a/b`): only an attack.
            entries.retain(|e| !filepilot_core::paths::is_unsafe_listed_name(&e.name));
            let mut resolved_path = path.clone();
            if !entries.is_empty() {
                let first = entries[0].path.trim_end_matches('/');
                let last_slash = first.rsplit_once('/');
                if let Some((parent, _)) = last_slash {
                    resolved_path = if parent.is_empty() { "/".to_string() } else { parent.to_string() };
                }
            } else if !path.starts_with('/') {
                // An empty folder gives no entry to read its location from:
                // ask the server (e.g. an empty SFTP home is not "/").
                resolved_path = provider.resolve_path(&path).await.unwrap_or_else(|_| "/".to_string());
            }
            emit_log(&app_handle, LogLevel::Response, &format!("directory listed: {} items found.", entries.len()));
            Ok(ListingResult {
                resolved_path,
                entries,
            })
        }
        Err(e) => {
            let err = format!("Failed to list directory: {}", e);
            emit_log(&app_handle, LogLevel::Error, &err);
            Err(err)
        }
    }
}

/// List a local directory (no connection needed).
#[tauri::command]
pub async fn list_local_directory(path: String) -> Result<ListingResult, String> {
    let local = LocalProvider::new();
    
    // Resolve absolute path and strip UNC prefix on Windows
    let abs_path = std::fs::canonicalize(&path)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| path.clone());
        
    // "\\?\UNC\server\share" is the network path "\\server\share";
    // "\\?\C:\dir" is "C:\dir".
    let resolved_path = if let Some(rest) = abs_path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = abs_path.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        abs_path
    };
    
    let entries = local.list_dir(&resolved_path).await.map_err(|e| e.to_string())?;
    Ok(ListingResult {
        resolved_path,
        entries,
    })
}

/// Create a directory on local or remote.
#[tauri::command]
pub async fn create_directory(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
    recursive: bool,
) -> Result<(), String> {
    emit_log(&app_handle, LogLevel::Command, &format!("create directory: {}", path));
    check_write_freeze(&state, &connection_id).await?;

    let res = if connection_id == "local" {
        let local = LocalProvider::new();
        local.mkdir(&path, recursive).await.map_err(|e| e.to_string())
    } else {
        // Clone the handle so the connection map is not locked for the
        // whole operation (that would stall connects and disconnects).
        let active_conn = state
            .connections
            .read()
            .await
            .get(&connection_id)
            .cloned()
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;
        let made = provider.new_item_modes().dir.is_some() && provider.stat(&path).await.is_err();
        let res = provider.mkdir(&path, recursive).await.map_err(|e| e.to_string());
        if res.is_ok() && made {
            // The connection's permissions for new folders, if set.
            filepilot_core::provider::apply_new_mode(&**provider, &path, true).await;
        }
        res
    };

    match res {
        Ok(_) => {
            emit_log(&app_handle, LogLevel::Response, &format!("directory created: {}", path));
            Ok(())
        }
        Err(e) => {
            emit_log(&app_handle, LogLevel::Error, &format!("failed to create directory: {}", e));
            Err(e)
        }
    }
}

/// Delete a file or directory on local or remote.
#[tauri::command]
pub async fn delete_entry(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
    is_directory: bool,
) -> Result<(), String> {
    emit_log(&app_handle, LogLevel::Command, &format!("delete entry: {}", path));
    check_write_freeze(&state, &connection_id).await?;

    let res = if connection_id == "local" {
        let local = LocalProvider::new();
        if is_directory {
            local.rmdir(&path, true).await.map_err(|e| e.to_string())
        } else {
            local.delete_file(&path).await.map_err(|e| e.to_string())
        }
    } else {
        // Clone the handle so the connection map is not locked for the
        // whole operation (that would stall connects and disconnects).
        let active_conn = state
            .connections
            .read()
            .await
            .get(&connection_id)
            .cloned()
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;

        if is_directory {
            provider
                .rmdir(&path, true)
                .await
                .map_err(|e| e.to_string())
        } else {
            provider
                .delete_file(&path)
                .await
                .map_err(|e| e.to_string())
        }
    };

    match res {
        Ok(_) => {
            emit_log(&app_handle, LogLevel::Response, &format!("deleted successfully: {}", path));
            Ok(())
        }
        Err(e) => {
            emit_log(&app_handle, LogLevel::Error, &format!("failed to delete entry: {}", e));
            Err(e)
        }
    }
}

/// Rename a file or directory on local or remote.
#[tauri::command]
pub async fn rename_entry(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    old_path: String,
    new_path: String,
) -> Result<(), String> {
    emit_log(&app_handle, LogLevel::Command, &format!("rename entry: {} -> {}", old_path, new_path));
    check_write_freeze(&state, &connection_id).await?;

    let res = if connection_id == "local" {
        let local = LocalProvider::new();
        local.rename(&old_path, &new_path).await.map_err(|e| e.to_string())
    } else {
        // Clone the handle so the connection map is not locked for the
        // whole operation (that would stall connects and disconnects).
        let active_conn = state
            .connections
            .read()
            .await
            .get(&connection_id)
            .cloned()
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;

        provider
            .rename(&old_path, &new_path)
            .await
            .map_err(|e| e.to_string())
    };

    match res {
        Ok(_) => {
            emit_log(&app_handle, LogLevel::Response, &format!("renamed successfully: {} -> {}", old_path, new_path));
            Ok(())
        }
        Err(e) => {
            emit_log(&app_handle, LogLevel::Error, &format!("failed to rename entry: {}", e));
            Err(e)
        }
    }
}

/// Get available system drives on Windows, or root on Unix.
#[tauri::command]
pub fn get_system_drives() -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        let mut drives = Vec::new();
        for c in b'A'..=b'Z' {
            let drive = format!("{}:\\", c as char);
            if std::path::Path::new(&drive).exists() {
                drives.push(drive);
            }
        }
        drives
    }
    #[cfg(not(target_os = "windows"))]
    {
        vec!["/".to_string()]
    }
}

/// Set permissions (chmod) on local or remote.
#[tauri::command]
pub async fn set_permissions(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
    permissions: String,
) -> Result<(), String> {
    emit_log(&app_handle, LogLevel::Command, &format!("chmod {} {}", permissions, path));
    check_write_freeze(&state, &connection_id).await?;

    let res = if connection_id == "local" {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(mode) = u32::from_str_radix(&permissions, 8) {
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode))
                    .map_err(|e| e.to_string())
            } else {
                Err("Invalid octal permissions".to_string())
            }
        }
        #[cfg(not(unix))]
        {
            // Windows only has a read-only attribute: map the owner write bit.
            match u32::from_str_radix(permissions.trim(), 8) {
                Ok(mode) if mode <= 0o7777 => std::fs::metadata(&path)
                    .and_then(|meta| {
                        let mut perms = meta.permissions();
                        perms.set_readonly(mode & 0o200 == 0);
                        std::fs::set_permissions(&path, perms)
                    })
                    .map_err(|e| e.to_string()),
                _ => Err("Invalid octal permissions".to_string()),
            }
        }
    } else {
        // Clone the handle so the connection map is not locked for the
        // whole operation (that would stall connects and disconnects).
        let active_conn = state
            .connections
            .read()
            .await
            .get(&connection_id)
            .cloned()
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;

        provider
            .set_permissions(&path, &permissions)
            .await
            .map_err(|e| e.to_string())
    };

    match res {
        Ok(_) => {
            emit_log(&app_handle, LogLevel::Response, &format!("chmod success: {}", path));
            Ok(())
        }
        Err(e) => {
            emit_log(&app_handle, LogLevel::Error, &format!("chmod failed: {}", e));
            Err(e)
        }
    }
}

/// Read the content of a local or remote file as a UTF-8 string.
#[tauri::command]
pub async fn read_file_content(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
) -> Result<String, String> {
    emit_log(&app_handle, LogLevel::Command, &format!("reading file content: {}", path));

    // Text is shown in the editor, diff and previews: refuse files that are
    // too big to handle there instead of loading gigabytes into memory.
    const MAX_TEXT_BYTES: u64 = 20 * 1024 * 1024;
    let too_large = || {
        format!(
            "File is too large to open as text (over {} MB). Download it instead.",
            MAX_TEXT_BYTES / 1024 / 1024
        )
    };

    let bytes = if connection_id == "local" {
        let meta = tokio::fs::metadata(&path).await.map_err(|e| e.to_string())?;
        if meta.len() > MAX_TEXT_BYTES {
            return Err(too_large());
        }
        tokio::fs::read(&path).await.map_err(|e| e.to_string())?
    } else {
        // Clone the handle so the connection map is not locked for the
        // whole operation (that would stall connects and disconnects).
        let active_conn = state
            .connections
            .read()
            .await
            .get(&connection_id)
            .cloned()
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;

        let stream = provider.read_file(&path, 0).await.map_err(|e| e.to_string())?;
        let mut content = Vec::new();
        use tokio::io::AsyncReadExt;
        stream
            .take(MAX_TEXT_BYTES + 1)
            .read_to_end(&mut content)
            .await
            .map_err(|e| e.to_string())?;
        if content.len() as u64 > MAX_TEXT_BYTES {
            return Err(too_large());
        }
        content
    };

    let string = String::from_utf8(bytes).map_err(|e| format!("File is not valid UTF-8 text: {}", e))?;
    emit_log(&app_handle, LogLevel::Response, &format!("read file content success: {} bytes", string.len()));
    Ok(string)
}

/// Read the content of a local or remote file as a base64-encoded string.
#[tauri::command]
pub async fn read_file_binary(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
) -> Result<String, String> {
    emit_log(&app_handle, LogLevel::Command, &format!("reading binary file content: {}", path));

    // Only previews use this; never pull a huge file into memory for one.
    const MAX_BINARY_BYTES: u64 = 64 * 1024 * 1024;
    let too_large = || format!("File is too large to preview (over {} MB).", MAX_BINARY_BYTES / 1024 / 1024);

    let bytes = if connection_id == "local" {
        let meta = tokio::fs::metadata(&path).await.map_err(|e| e.to_string())?;
        if meta.len() > MAX_BINARY_BYTES {
            return Err(too_large());
        }
        tokio::fs::read(&path).await.map_err(|e| e.to_string())?
    } else {
        // Clone the handle so the connection map is not locked for the
        // whole operation (that would stall connects and disconnects).
        let active_conn = state
            .connections
            .read()
            .await
            .get(&connection_id)
            .cloned()
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;

        let stream = provider.read_file(&path, 0).await.map_err(|e| e.to_string())?;
        let mut content = Vec::new();
        use tokio::io::AsyncReadExt;
        stream
            .take(MAX_BINARY_BYTES + 1)
            .read_to_end(&mut content)
            .await
            .map_err(|e| e.to_string())?;
        if content.len() as u64 > MAX_BINARY_BYTES {
            return Err(too_large());
        }
        content
    };

    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    emit_log(&app_handle, LogLevel::Response, &format!("read binary file content success: {} base64 chars", b64.len()));
    Ok(b64)
}

/// Write a UTF-8 string to a local or remote file.
#[tauri::command]
pub async fn write_file_content(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
    content: String,
) -> Result<(), String> {
    emit_log(&app_handle, LogLevel::Command, &format!("writing file content: {}", path));
    check_write_freeze(&state, &connection_id).await?;

    let bytes = content.into_bytes();
    let size = bytes.len() as u64;

    // Written next to the file first, then put in its place: a save cut off
    // halfway (connection lost, disk full) leaves the old file as it was.
    let partial = format!("{}.filepilot-partial", path);
    if connection_id == "local" {
        let old = tokio::fs::metadata(&path).await.ok();
        if let Err(e) = tokio::fs::write(&partial, &bytes).await {
            let _ = tokio::fs::remove_file(&partial).await;
            // A file that may be written in a folder that may not: in place.
            if e.kind() == std::io::ErrorKind::PermissionDenied && old.is_some() {
                tokio::fs::write(&path, &bytes).await.map_err(|e| e.to_string())?;
                emit_log(&app_handle, LogLevel::Response, &format!("wrote file content successfully to: {}", path));
                return Ok(());
            }
            return Err(e.to_string());
        }
        if let Some(old) = old {
            // Same permissions as before (a private file stays private).
            let _ = tokio::fs::set_permissions(&partial, old.permissions()).await;
        }
        if let Err(e) = tokio::fs::rename(&partial, &path).await {
            let _ = tokio::fs::remove_file(&partial).await;
            return Err(e.to_string());
        }
    } else {
        // Clone the handle so the connection map is not locked for the
        // whole operation (that would stall connects and disconnects).
        let active_conn = state
            .connections
            .read()
            .await
            .get(&connection_id)
            .cloned()
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;
        // Object stores only show an upload once it is complete: in place.
        let mut in_place = provider.capabilities().atomic_upload;
        let old = if in_place { None } else { provider.stat(&path).await.ok() };
        // The temporary file cannot be made (a folder that may not be written,
        // holding a file that may): write the file itself, as before.
        let mut stream = match provider.write_file(if in_place { &path } else { &partial }, 0, Some(size)).await {
            Ok(st) => st,
            Err(_) if !in_place && old.is_some() => {
                in_place = true;
                provider.write_file(&path, 0, Some(size)).await.map_err(|e| e.to_string())?
            }
            Err(e) => return Err(e.to_string()),
        };

        let written: Result<(), String> = async {
            use tokio::io::AsyncWriteExt;
            stream.write_all(&bytes).await.map_err(|e| e.to_string())?;
            stream.flush().await.map_err(|e| e.to_string())?;
            stream.shutdown().await.map_err(|e| e.to_string())
        }
        .await;
        if let Err(e) = written {
            if !in_place {
                let _ = provider.delete_file(&partial).await;
            }
            return Err(e);
        }
        if !in_place {
            filepilot_core::provider::replace_with(&**provider, &partial, &path, old.as_ref())
                .await
                .map_err(|e| format!("Saved as {}, but it could not replace the file: {}", partial, e))?;
        }
        if old.is_none() && !provider.capabilities().atomic_upload {
            // A new file: the connection's permissions for new files, if set.
            filepilot_core::provider::apply_new_mode(&**provider, &path, false).await;
        }
    };

    emit_log(&app_handle, LogLevel::Response, &format!("wrote file content successfully to: {}", path));
    Ok(())
}

/// Write bytes (base64) to a local or remote file, e.g. an image a plugin
/// made. At most 64 MB.
#[tauri::command]
pub async fn write_file_binary(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
    content_base64: String,
) -> Result<(), String> {
    use base64::Engine;
    const MAX_BINARY_BYTES: usize = 64 * 1024 * 1024;
    if content_base64.len() > MAX_BINARY_BYTES / 3 * 4 + 4 {
        return Err(format!("The file is larger than {} MB", MAX_BINARY_BYTES / 1024 / 1024));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(content_base64.as_bytes())
        .map_err(|e| format!("Not valid base64: {}", e))?;
    emit_log(&app_handle, LogLevel::Command, &format!("writing binary file: {} ({} bytes)", path, bytes.len()));
    check_write_freeze(&state, &connection_id).await?;
    let size = bytes.len() as u64;
    if connection_id == "local" {
        tokio::fs::write(&path, bytes).await.map_err(|e| e.to_string())?;
    } else {
        let active_conn = state
            .connections
            .read()
            .await
            .get(&connection_id)
            .cloned()
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;
        let mut stream = provider.write_file(&path, 0, Some(size)).await.map_err(|e| e.to_string())?;
        use tokio::io::AsyncWriteExt;
        stream.write_all(&bytes).await.map_err(|e| e.to_string())?;
        stream.flush().await.map_err(|e| e.to_string())?;
        stream.shutdown().await.map_err(|e| e.to_string())?;
    }
    emit_log(&app_handle, LogLevel::Response, &format!("wrote binary file: {}", path));
    Ok(())
}

use std::pin::Pin;
use std::future::Future;

fn search_local_rec<'a>(
    dir: std::path::PathBuf,
    query: &'a str,
    results: &'a mut Vec<RemoteEntry>,
) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
    Box::pin(async move {
        if results.len() >= 500 {
            return;
        }
        if let Ok(mut entries) = tokio::fs::read_dir(&dir).await {
            while let Ok(Some(entry)) = entries.next_entry().await {
                let path = entry.path();
                let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                if name.to_lowercase().contains(&query.to_lowercase()) {
                    if let Ok(meta) = entry.metadata().await {
                        results.push(RemoteEntry {
                            name: name.clone(),
                            path: path.to_string_lossy().to_string(),
                            entry_type: if meta.is_dir() { filepilot_core::provider::EntryType::Directory } else { filepilot_core::provider::EntryType::File },
                            size: Some(meta.len()),
                            modified: meta.modified().ok().map(chrono::DateTime::from),
                            permissions: None,
                            owner: None,
                            group: None,
                        });
                    }
                }
                if path.is_dir() {
                    search_local_rec(path, query, results).await;
                }
            }
        }
    })
}

fn search_remote_rec<'a>(
    provider: &'a dyn filepilot_core::provider::TransferProvider,
    dir: String,
    query: &'a str,
    results: &'a mut Vec<RemoteEntry>,
    depth: u32,
) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
    Box::pin(async move {
        if results.len() >= 500 || depth > 5 {
            return;
        }
        if let Ok(entries) = provider.list_dir(&dir).await {
            for entry in entries {
                if entry.name.to_lowercase().contains(&query.to_lowercase()) {
                    results.push(entry.clone());
                }
                if entry.entry_type == filepilot_core::provider::EntryType::Directory {
                    if entry.path != dir && !entry.path.is_empty() {
                        search_remote_rec(provider, entry.path.clone(), query, results, depth + 1).await;
                    }
                }
            }
        }
    })
}

#[tauri::command]
pub async fn search_files(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    base_path: String,
    query: String,
) -> Result<Vec<RemoteEntry>, String> {
    emit_log(&app_handle, LogLevel::Command, &format!("search_files: in {} matching query '{}'", base_path, query));

    let mut results = Vec::new();
    if connection_id == "local" {
        let path_buf = std::path::PathBuf::from(&base_path);
        search_local_rec(path_buf, &query, &mut results).await;
    } else {
        // Clone the handle so the connection map is not locked for the
        // whole operation (that would stall connects and disconnects).
        let active_conn = state
            .connections
            .read()
            .await
            .get(&connection_id)
            .cloned()
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;
        search_remote_rec(&**provider, base_path, &query, &mut results, 0).await;
    }

    emit_log(&app_handle, LogLevel::Response, &format!("search_files finished: found {} matches", results.len()));
    Ok(results)
}

/// Pick a safe file name for a downloaded URL: the Content-Disposition name
/// if any, else the last path segment, without query string, fragment,
/// directory parts or characters that are invalid on Windows.
fn download_file_name(url: &reqwest::Url, content_disposition: Option<&str>) -> String {
    let from_header = content_disposition.and_then(|cd| {
        cd.split(';').map(str::trim).find_map(|part| {
            part.strip_prefix("filename=")
                .map(|v| v.trim_matches('"').to_string())
        })
    });
    let from_url = url
        .path_segments()
        .and_then(|mut segs| segs.next_back().map(|s| s.to_string()))
        .filter(|s| !s.is_empty())
        .map(|s| urlencoding_decode(&s));
    let raw = from_header.or(from_url).unwrap_or_else(|| "download".to_string());
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("").to_string();
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').to_string();
    if cleaned.is_empty() { "download".to_string() } else { cleaned }
}

fn urlencoding_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = |b: u8| (b as char).to_digit(16);
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[tauri::command]
pub async fn download_url_to_path(
    state: State<'_, AppState>,
    url: String,
    dest_connection_id: Option<String>,
    dest_path: String,
) -> Result<(), String> {
    let parsed = reqwest::Url::parse(url.trim()).map_err(|e| format!("Invalid URL: {}", e))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http:// and https:// URLs can be downloaded.".to_string());
    }
    let dest_conn = dest_connection_id.filter(|c| !c.is_empty() && c != "local");
    if let Some(ref conn_id) = dest_conn {
        check_write_freeze(&state, conn_id).await?;
    }

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .get(parsed.clone())
        .send()
        .await
        .map_err(|e| format!("Failed to fetch URL: {}", e))?;
    if !res.status().is_success() {
        return Err(format!("Server answered {} for {}", res.status(), parsed));
    }

    let content_length = res.content_length();
    let filename = download_file_name(
        res.url(),
        res.headers().get(reqwest::header::CONTENT_DISPOSITION).and_then(|v| v.to_str().ok()),
    );

    let full_dest_path = if dest_conn.is_none() {
        std::path::Path::new(&dest_path).join(&filename).to_string_lossy().to_string()
    } else if dest_path.ends_with('/') {
        format!("{}{}", dest_path, filename)
    } else {
        format!("{}/{}", dest_path, filename)
    };

    let provider_conn = match dest_conn {
        Some(ref conn_id) => Some(
            state
                .connections
                .read()
                .await
                .get(conn_id)
                .cloned()
                .ok_or_else(|| "Connection not found".to_string())?,
        ),
        None => None,
    };
    let provider_guard = match provider_conn {
        Some(ref c) => Some(c.provider.read().await),
        None => None,
    };

    let mut writer: std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send + Unpin>> = match provider_guard {
        Some(ref provider) => provider
            .write_file(&full_dest_path, 0, content_length)
            .await
            .map_err(|e| format!("Failed to open remote writer: {}", e))?,
        None => Box::pin(
            tokio::fs::File::create(&full_dest_path)
                .await
                .map_err(|e| format!("Failed to create local file: {}", e))?,
        ),
    };

    let mut stream = res.bytes_stream();
    use futures::StreamExt;
    use tokio::io::AsyncWriteExt;

    let copy = async {
        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("Download interrupted: {}", e))?;
            writer.write_all(&chunk).await.map_err(|e| format!("Write error: {}", e))?;
        }
        writer.flush().await.map_err(|e| format!("Flush error: {}", e))?;
        writer.shutdown().await.map_err(|e| format!("Finishing the file failed: {}", e))
    };
    if let Err(e) = copy.await {
        // Do not leave a truncated file behind.
        match provider_guard {
            Some(ref provider) => {
                let _ = provider.delete_file(&full_dest_path).await;
            }
            None => {
                let _ = tokio::fs::remove_file(&full_dest_path).await;
            }
        }
        return Err(e);
    }

    Ok(())
}

/// Create a time-limited public link for a file on a cloud storage
/// connection (S3, OSS, COS, OBS, GCS, Azure).
#[tauri::command]
pub async fn generate_share_link(
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
    expires_secs: Option<u64>,
) -> Result<String, String> {
    let conn = state
        .connections
        .read()
        .await
        .get(&connection_id)
        .cloned()
        .ok_or_else(|| format!("Connection {} not found", connection_id))?;
    let provider = conn.provider.read().await;
    provider
        .presign_url(&path, expires_secs.unwrap_or(3600))
        .await
        .map_err(|e| e.to_string())
}

#[derive(Debug, serde::Serialize, serde::Deserialize, Clone)]
pub struct ContentMatch {
    pub line_number: usize,
    pub content: String,
}

#[derive(Debug, serde::Serialize, serde::Deserialize, Clone)]
pub struct ContentSearchResult {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub matches: Vec<ContentMatch>,
    pub size: u64,
    pub modified: u64,
}

use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

fn is_binary_file(path: &Path) -> bool {
    if let Ok(mut f) = File::open(path) {
        let mut buffer = [0; 1024];
        if let Ok(n) = f.read(&mut buffer) {
            if n > 0 {
                return buffer[..n].contains(&0);
            }
        }
    }
    false
}

/// How a line is matched by the content search.
enum LineMatcher {
    Regex(regex::Regex),
    Plain { needle: String, case_insensitive: bool },
}

impl LineMatcher {
    fn new(query: &str, is_regex: bool, case_insensitive: bool) -> Result<Self, String> {
        if is_regex {
            regex::RegexBuilder::new(query)
                .case_insensitive(case_insensitive)
                .size_limit(1 << 20)
                .build()
                .map(LineMatcher::Regex)
                .map_err(|e| format!("Invalid regular expression: {}", e))
        } else {
            Ok(LineMatcher::Plain {
                needle: if case_insensitive { query.to_lowercase() } else { query.to_string() },
                case_insensitive,
            })
        }
    }

    fn is_match(&self, line: &str) -> bool {
        match self {
            LineMatcher::Regex(re) => re.is_match(line),
            LineMatcher::Plain { needle, case_insensitive: true } => line.to_lowercase().contains(needle.as_str()),
            LineMatcher::Plain { needle, .. } => line.contains(needle.as_str()),
        }
    }
}

/// Stop collecting once this many files matched, to keep the UI responsive.
const MAX_CONTENT_RESULTS: usize = 1000;

fn search_local_content_rec(
    dir: PathBuf,
    matcher: &LineMatcher,
    results: &mut Vec<ContentSearchResult>,
) {
    if results.len() >= MAX_CONTENT_RESULTS {
        return;
    }
    if let Ok(rd) = std::fs::read_dir(dir) {
        for entry in rd.flatten() {
            let path = entry.path();
            let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();

            if name == ".git" || name == "node_modules" || name == "dist" || name == "target" {
                continue;
            }

            let Ok(file_type) = entry.file_type() else { continue };
            if file_type.is_symlink() {
                continue; // avoid loops through symlinked directories
            }
            if file_type.is_dir() {
                search_local_content_rec(path, matcher, results);
            } else if path.is_file() {
                if let Ok(meta) = entry.metadata() {
                    if meta.len() > 10 * 1024 * 1024 {
                        continue;
                    }

                    if is_binary_file(&path) {
                        continue;
                    }

                    if let Ok(file) = File::open(&path) {
                        let reader = BufReader::new(file);
                        let mut matches = Vec::new();
                        let mut line_num = 1;

                        for line_res in reader.lines() {
                            if let Ok(line) = line_res {
                                if matcher.is_match(&line) {
                                    matches.push(ContentMatch {
                                        line_number: line_num,
                                        content: line.trim().to_string(),
                                    });
                                }
                            }
                            line_num += 1;
                        }

                        if !matches.is_empty() {
                            let modified_time = meta.modified()
                                .ok()
                                .and_then(|t| t.duration_since(std::time::SystemTime::UNIX_EPOCH).ok())
                                .map(|d| d.as_secs())
                                .unwrap_or(0);

                            results.push(ContentSearchResult {
                                path: path.to_string_lossy().to_string(),
                                name,
                                is_dir: false,
                                matches,
                                size: meta.len(),
                                modified: modified_time,
                            });
                        }
                    }
                }
            }
        }
    }
}

#[tauri::command]
pub async fn search_file_contents(
    state: State<'_, AppState>,
    connection_id: String,
    credentials: Option<crate::commands::ssh::SshCredentials>,
    base_path: String,
    query: String,
    is_regex: bool,
    case_insensitive: bool,
) -> Result<Vec<ContentSearchResult>, String> {
    if connection_id == "local" {
        let matcher = LineMatcher::new(&query, is_regex, case_insensitive)?;
        let mut results = Vec::new();
        let path_buf = PathBuf::from(&base_path);

        tokio::task::spawn_blocking(move || {
            search_local_content_rec(path_buf, &matcher, &mut results);
            results
        })
        .await
        .map_err(|e| e.to_string())
    } else {
        let creds = credentials.ok_or_else(|| "SSH credentials required for remote search".to_string())?;
        
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let mut flags = String::from("-rnI");
        flags.push(if is_regex { 'E' } else { 'F' });
        if case_insensitive {
            flags.push('i');
        }
        // Every user value is single-quoted so it cannot run shell code.
        let cmd = format!(
            "grep {} --exclude-dir=.git --exclude-dir=node_modules -e {} -- {} 2>/dev/null | head -n 5000",
            flags,
            crate::shell::quote(&query),
            crate::shell::quote_path(&base_path)
        );

        let output = crate::commands::ssh::execute_ssh_command(
            state,
            creds,
            cmd,
        )
        .await?;

        let mut results_map: std::collections::HashMap<String, Vec<ContentMatch>> = std::collections::HashMap::new();

        for line in output.lines() {
            let parts: Vec<&str> = line.splitn(3, ':').collect();
            if parts.len() == 3 {
                let filepath = parts[0].to_string();
                if let Ok(line_num) = parts[1].parse::<usize>() {
                    let match_content = parts[2].trim().to_string();
                    results_map.entry(filepath)
                        .or_insert_with(Vec::new)
                        .push(ContentMatch {
                            line_number: line_num,
                            content: match_content,
                        });
                }
            }
        }

        let mut results = Vec::new();
        for (filepath, matches) in results_map {
            let name = filepath.split('/').last().unwrap_or(&filepath).to_string();
            results.push(ContentSearchResult {
                path: filepath,
                name,
                is_dir: false,
                matches,
                size: 0,
                modified: 0,
            });
        }

        Ok(results)
    }
}

#[derive(serde::Serialize)]
pub struct FileMetadata {
    pub name: String,
    pub path: String,
    pub size: Option<u64>,
    pub modified: Option<String>,
}

#[tauri::command]
pub async fn get_file_metadata(
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
) -> Result<FileMetadata, String> {
    if connection_id == "local" {
        let meta = tokio::fs::metadata(&path).await.map_err(|e| e.to_string())?;
        let name = std::path::Path::new(&path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        let modified = meta.modified().ok().map(|t| {
            let datetime: chrono::DateTime<chrono::Utc> = t.into();
            datetime.to_rfc3339()
        });
        Ok(FileMetadata {
            name,
            path,
            size: Some(meta.len()),
            modified,
        })
    } else {
        // Clone the handle so the connection map is not locked for the
        // whole operation (that would stall connects and disconnects).
        let active_conn = state
            .connections
            .read()
            .await
            .get(&connection_id)
            .cloned()
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;
        let entry = provider.stat(&path).await.map_err(|e| e.to_string())?;
        Ok(FileMetadata {
            name: entry.name,
            path: entry.path,
            size: entry.size,
            modified: entry.modified.map(|m| m.to_rfc3339()),
        })
    }
}

pub async fn is_profile_suspended(pool: &sqlx::SqlitePool, tags: &[String]) -> bool {
    let vaults_str_opt: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'corporate_vaults'")
        .fetch_optional(pool)
        .await
        .unwrap_or_default();
    if let Some((vaults_json,)) = vaults_str_opt {
        if let Ok(vaults_list) = serde_json::from_str::<Vec<serde_json::Value>>(&vaults_json) {
            for t in tags {
                if t.starts_with("vault:") {
                    let vault_id = &t[6..];
                    for v in &vaults_list {
                        if v.get("id").and_then(|id| id.as_str()) == Some(vault_id) {
                            if v.get("suspended").and_then(|s| s.as_bool()) == Some(true) {
                                    return true;
                            }
                        }
                    }
                }
            }
        }
    }
    false
}

pub async fn check_write_freeze(state: &AppState, connection_id: &str) -> Result<(), String> {
    if connection_id == "local" {
        return Ok(());
    }
    let active_conn = match state.connections.read().await.get(connection_id).cloned() {
        Some(c) => c,
        None => return Ok(()),
    };
    if let Some(ref profile_id) = active_conn.profile_id {
        let pool = state.get_db().await?;
        if let Ok(profile) = filepilot_core::db::connection_profiles::get_profile(&pool, profile_id).await {
            if is_profile_suspended(&pool, &profile.tags).await {
                return Err("Operation Blocked: Connection is suspended by Admin.".to_string());
            }
            if profile.options.get("legal_hold_freeze_writes").map(|s| s.as_str()) == Some("true") {
                return Err("Operation Blocked: Connection is frozen under Legal Hold.".to_string());
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn backup_revert_file(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
) -> Result<String, String> {
    emit_log(&app_handle, LogLevel::Command, &format!("creating revert backup for: {}", path));
    
    let bytes = if connection_id == "local" {
        tokio::fs::read(&path).await.map_err(|e| e.to_string())?
    } else {
        // Clone the handle so the connection map is not locked for the
        // whole operation (that would stall connects and disconnects).
        let active_conn = state
            .connections
            .read()
            .await
            .get(&connection_id)
            .cloned()
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;
        
        let mut reader = provider.read_file(&path, 0).await.map_err(|e| e.to_string())?;
        let mut b_buffer = Vec::new();
        tokio::io::copy(&mut reader, &mut b_buffer).await.map_err(|e| e.to_string())?;
        b_buffer
    };
    
    // Keep backups in the app data folder, not wherever the app was started.
    let backup_dir = filepilot_core::paths::backups_dir().join("revert");
    tokio::fs::create_dir_all(&backup_dir).await.map_err(|e| e.to_string())?;

    let timestamp = chrono::Utc::now().format("%Y%m%d-%H%M%S");
    let sanitized_filename = filepilot_core::paths::sanitize_for_filename(&path);
    let backup_path = backup_dir
        .join(format!("{}_{}.bak", sanitized_filename, timestamp))
        .to_string_lossy()
        .to_string();

    tokio::fs::write(&backup_path, bytes).await.map_err(|e| e.to_string())?;
    
    emit_log(&app_handle, LogLevel::Response, &format!("Successfully created revert backup: {}", backup_path));
    Ok(backup_path)
}

/// SHA-256 of a local file, read in chunks (works for any file size).
#[tauri::command]
pub async fn local_file_sha256(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        use sha2::Digest;
        use std::io::Read;
        let mut file = std::fs::File::open(&path).map_err(|e| format!("{}: {}", path, e))?;
        let mut hasher = sha2::Sha256::new();
        let mut buf = vec![0u8; 1024 * 1024];
        loop {
            let n = file.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        Ok(format!("{:X}", hasher.finalize()))
    })
    .await
    .map_err(|e| e.to_string())?
}
