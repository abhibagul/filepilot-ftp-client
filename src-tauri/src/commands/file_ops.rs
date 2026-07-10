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

    let connections = state.connections.read().await;
    let active_conn = connections
        .get(&connection_id)
        .ok_or_else(|| {
            let err = format!("Connection {} not found", connection_id);
            emit_log(&app_handle, LogLevel::Error, &err);
            err
        })?;
    let provider = active_conn.provider.read().await;
    match provider.list_dir(&path).await {
        Ok(entries) => {
            let mut resolved_path = path.clone();
            if !entries.is_empty() {
                let first = entries[0].path.trim_end_matches('/');
                let last_slash = first.rsplit_once('/');
                if let Some((parent, _)) = last_slash {
                    resolved_path = if parent.is_empty() { "/".to_string() } else { parent.to_string() };
                }
            } else if path == "." || path.is_empty() {
                resolved_path = "/".to_string();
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
        
    let mut resolved_path = abs_path;
    if resolved_path.starts_with(r"\\?\") {
        resolved_path = resolved_path[4..].to_string();
    }
    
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
        let connections = state.connections.read().await;
        let active_conn = connections
            .get(&connection_id)
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;
        provider
            .mkdir(&path, recursive)
            .await
            .map_err(|e| e.to_string())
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
        let connections = state.connections.read().await;
        let active_conn = connections
            .get(&connection_id)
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
        let connections = state.connections.read().await;
        let active_conn = connections
            .get(&connection_id)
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
            Ok(())
        }
    } else {
        let connections = state.connections.read().await;
        let active_conn = connections
            .get(&connection_id)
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

    let bytes = if connection_id == "local" {
        tokio::fs::read(&path).await.map_err(|e| e.to_string())?
    } else {
        let connections = state.connections.read().await;
        let active_conn = connections
            .get(&connection_id)
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;

        let mut stream = provider.read_file(&path, 0).await.map_err(|e| e.to_string())?;
        let mut content = Vec::new();
        use tokio::io::AsyncReadExt;
        stream.read_to_end(&mut content).await.map_err(|e| e.to_string())?;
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

    let bytes = if connection_id == "local" {
        tokio::fs::read(&path).await.map_err(|e| e.to_string())?
    } else {
        let connections = state.connections.read().await;
        let active_conn = connections
            .get(&connection_id)
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;

        let mut stream = provider.read_file(&path, 0).await.map_err(|e| e.to_string())?;
        let mut content = Vec::new();
        use tokio::io::AsyncReadExt;
        stream.read_to_end(&mut content).await.map_err(|e| e.to_string())?;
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

    if connection_id == "local" {
        tokio::fs::write(&path, bytes).await.map_err(|e| e.to_string())?;
    } else {
        let connections = state.connections.read().await;
        let active_conn = connections
            .get(&connection_id)
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;

        let mut stream = provider.write_file(&path, 0, Some(size)).await.map_err(|e| e.to_string())?;
        use tokio::io::AsyncWriteExt;
        stream.write_all(&bytes).await.map_err(|e| e.to_string())?;
        stream.flush().await.map_err(|e| e.to_string())?;
        stream.shutdown().await.map_err(|e| e.to_string())?;
    };

    emit_log(&app_handle, LogLevel::Response, &format!("wrote file content successfully to: {}", path));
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
        let connections = state.connections.read().await;
        let active_conn = connections
            .get(&connection_id)
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;
        search_remote_rec(&**provider, base_path, &query, &mut results, 0).await;
    }

    emit_log(&app_handle, LogLevel::Response, &format!("search_files finished: found {} matches", results.len()));
    Ok(results)
}

/// Recursively copy local files and directories to a destination directory.
#[tauri::command]
pub async fn copy_local_files(sources: Vec<String>, dest_dir: String) -> Result<(), String> {
    for src in sources {
        let src_path = std::path::Path::new(&src);
        let name = src_path
            .file_name()
            .ok_or_else(|| format!("Invalid source path filename: {}", src))?
            .to_string_lossy();
        let target = std::path::Path::new(&dest_dir).join(&*name);
        
        if src_path.is_dir() {
            copy_dir_all(src_path, &target).map_err(|e| format!("Copy dir error: {}", e))?;
        } else {
            std::fs::copy(src_path, &target).map_err(|e| format!("Copy file error: {}", e))?;
        }
    }
    Ok(())
}

fn copy_dir_all(src: impl AsRef<std::path::Path>, dst: impl AsRef<std::path::Path>) -> std::io::Result<()> {
    std::fs::create_dir_all(&dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        if ty.is_dir() {
            copy_dir_all(entry.path(), dst.as_ref().join(entry.file_name()))?;
        } else {
            std::fs::copy(entry.path(), dst.as_ref().join(entry.file_name()))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn download_url_to_path(
    state: State<'_, AppState>,
    url: String,
    dest_connection_id: Option<String>,
    dest_path: String,
) -> Result<(), String> {
    let client = reqwest::Client::new();
    let res = client.get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch URL: {}", e))?;
        
    let content_length = res.content_length();
    
    // Resolve filename from URL
    let filename = url.split('/').last().unwrap_or("downloaded_file").to_string();
    let is_windows = dest_path.contains('\\') || dest_path.contains(':');
    let full_dest_path = if is_windows {
        let normalized = dest_path.replace('/', "\\");
        if normalized.ends_with('\\') { format!("{}{}", normalized, filename) } else { format!("{}\\{}", normalized, filename) }
    } else {
        if dest_path.ends_with('/') { format!("{}{}", dest_path, filename) } else { format!("{}/{}", dest_path, filename) }
    };

    let mut writer: std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send + Unpin>> = if let Some(ref conn_id) = dest_connection_id {
        if conn_id.is_empty() {
            let file = tokio::fs::File::create(&full_dest_path)
                .await
                .map_err(|e| format!("Failed to create local file: {}", e))?;
            Box::pin(file)
        } else {
            let connections = state.connections.read().await;
            let active = connections.get(conn_id)
                .ok_or_else(|| "Connection not found".to_string())?;
            let provider = active.provider.read().await;
            
            let write_stream = provider.write_file(&full_dest_path, 0, content_length)
                .await
                .map_err(|e| format!("Failed to open remote writer: {}", e))?;
            write_stream
        }
    } else {
        let file = tokio::fs::File::create(&full_dest_path)
            .await
            .map_err(|e| format!("Failed to create local file: {}", e))?;
        Box::pin(file)
    };

    let mut stream = res.bytes_stream();
    use futures::StreamExt;
    
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Stream chunk error: {}", e))?;
        tokio::io::AsyncWriteExt::write_all(&mut writer, &chunk)
            .await
            .map_err(|e| format!("Write chunk error: {}", e))?;
    }
    
    tokio::io::AsyncWriteExt::flush(&mut writer)
        .await
        .map_err(|e| format!("Flush error: {}", e))?;
    tokio::io::AsyncWriteExt::shutdown(&mut writer)
        .await
        .map_err(|e| format!("Shutdown error: {}", e))?;

    Ok(())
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

fn search_local_content_rec(
    dir: PathBuf,
    query: &str,
    is_regex: bool,
    case_insensitive: bool,
    results: &mut Vec<ContentSearchResult>,
) {
    if let Ok(rd) = std::fs::read_dir(dir) {
        for entry in rd.flatten() {
            let path = entry.path();
            let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();

            if name == ".git" || name == "node_modules" || name == "dist" || name == "target" {
                continue;
            }

            if path.is_dir() {
                search_local_content_rec(path, query, is_regex, case_insensitive, results);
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
                                let matched = if is_regex {
                                    if let Ok(re) = regex::RegexBuilder::new(query)
                                        .case_insensitive(case_insensitive)
                                        .build()
                                    {
                                        re.is_match(&line)
                                    } else {
                                        false
                                    }
                                } else {
                                    if case_insensitive {
                                        line.to_lowercase().contains(&query.to_lowercase())
                                    } else {
                                        line.contains(query)
                                    }
                                };

                                if matched {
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
        let mut results = Vec::new();
        let path_buf = PathBuf::from(&base_path);
        
        tokio::task::spawn_blocking(move || {
            search_local_content_rec(path_buf, &query, is_regex, case_insensitive, &mut results);
            results
        })
        .await
        .map_err(|e| e.to_string())
    } else {
        let creds = credentials.ok_or_else(|| "SSH credentials required for remote search".to_string())?;
        
        let flags = if is_regex {
            if case_insensitive { "-rnE -i" } else { "-rnE" }
        } else {
            if case_insensitive { "-rni" } else { "-rn" }
        };
        
        let escaped_query = query.replace('"', "\\\"");
        let cmd = format!("grep {} -e \"{}\" \"{}\"", flags, escaped_query, base_path);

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
        let connections = state.connections.read().await;
        let active_conn = connections
            .get(&connection_id)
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
    let connections = state.connections.read().await;
    let active_conn = match connections.get(connection_id) {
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
        let connections = state.connections.read().await;
        let active_conn = connections
            .get(&connection_id)
            .ok_or_else(|| format!("Connection {} not found", connection_id))?;
        let provider = active_conn.provider.read().await;
        
        let mut reader = provider.read_file(&path, 0).await.map_err(|e| e.to_string())?;
        let mut b_buffer = Vec::new();
        tokio::io::copy(&mut reader, &mut b_buffer).await.map_err(|e| e.to_string())?;
        b_buffer
    };
    
    let backup_dir = ".filepilot-sync-backups/revert";
    tokio::fs::create_dir_all(backup_dir).await.map_err(|e| e.to_string())?;
    
    let timestamp = chrono::Utc::now().timestamp();
    let sanitized_filename = path.replace(['/', '\\', ':', '*'], "_");
    let backup_path = format!("{}/{}_{}.bak", backup_dir, sanitized_filename, timestamp);
    
    tokio::fs::write(&backup_path, bytes).await.map_err(|e| e.to_string())?;
    
    emit_log(&app_handle, LogLevel::Response, &format!("Successfully created revert backup: {}", backup_path));
    Ok(backup_path)
}
