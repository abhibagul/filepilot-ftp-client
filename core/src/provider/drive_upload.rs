//! Streaming, resumable uploads to Google Drive, Dropbox and OneDrive.
//!
//! OpenDAL's writers for these services buffer the whole file in memory and
//! use single-request uploads (Dropbox caps those at 150 MB). For larger files
//! FilePilot uses each service's upload-session API instead, sending fixed
//! size chunks read from a pipe, so memory stays bounded and files of any size
//! work:
//!
//! * Google Drive — resumable upload (`uploadType=resumable`), chunks are
//!   multiples of 256 KiB; partially accepted chunks are resent.
//! * Dropbox — `upload_session/start` → `append_v2` → `finish`.
//! * OneDrive — `createUploadSession`, chunks are multiples of 320 KiB.
//!
//! Transient failures (network errors, 429, 5xx) are retried; after a
//! failure the server is asked how many bytes it already has.

use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::oneshot;

use super::completion::CompletionWriter;
use super::oauth::{OAuthService, OAuthSession};
use super::WriteStream;

/// Files up to this size go through OpenDAL's single-request writer.
pub const SESSION_THRESHOLD: u64 = 4 * 1024 * 1024;

const MAX_ATTEMPTS: u32 = 6;

fn chunk_size(service: OAuthService) -> usize {
    match service {
        // 32 × 320 KiB (OneDrive requires multiples of 320 KiB, ≤ 60 MiB).
        OAuthService::OneDrive => 32 * 320 * 1024,
        // 32 × 256 KiB (Google requires multiples of 256 KiB).
        _ => 8 * 1024 * 1024,
    }
}

fn client() -> reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(20))
                // Per request; a chunk on a slow link can take a while.
                .timeout(Duration::from_secs(600))
                .user_agent(concat!("FilePilot/", env!("CARGO_PKG_VERSION")))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new())
        })
        .clone()
}

/// Start a streaming upload of `total` bytes to `path` (absolute within the
/// drive, `/`-separated). Data written to the returned stream is uploaded;
/// `shutdown()` completes once the service has stored the whole file.
pub fn spawn_upload(session: Arc<OAuthSession>, path: String, total: u64) -> WriteStream {
    let (writer, mut reader) = tokio::io::duplex(1024 * 1024);
    let (tx, rx) = oneshot::channel();
    let service = session.service();
    tokio::spawn(async move {
        let result = run(&session, &path, total, &mut reader).await;
        if let Err(ref e) = result {
            tracing::warn!("{} upload of {} failed: {}", service.label(), path, e);
        }
        let _ = tx.send(result);
    });
    Box::pin(CompletionWriter::new(writer, rx, service.label()))
}

/// Where the chunks go.
enum Sink {
    Google { session_uri: String },
    Dropbox { session_id: Option<String>, path: String },
    OneDrive { upload_url: String },
}

async fn run(
    session: &OAuthSession,
    path: &str,
    total: u64,
    reader: &mut (impl AsyncRead + Unpin),
) -> Result<(), String> {
    let service = session.service();
    let chunk = chunk_size(service);
    let mut sink = match service {
        OAuthService::GoogleDrive => Sink::Google {
            session_uri: google_create_session(session, path, total).await?,
        },
        OAuthService::Dropbox => Sink::Dropbox {
            session_id: None,
            path: path.to_string(),
        },
        OAuthService::OneDrive => Sink::OneDrive {
            upload_url: onedrive_create_session(session, path).await?,
        },
    };

    let mut pending: Vec<u8> = Vec::with_capacity(chunk);
    let mut offset: u64 = 0; // bytes the service has committed
    let mut eof = false;
    loop {
        if !eof && pending.len() < chunk {
            let want = (chunk - pending.len()) as u64;
            let before = pending.len();
            (&mut *reader)
                .take(want)
                .read_to_end(&mut pending)
                .await
                .map_err(|e| format!("Reading upload data failed: {}", e))?;
            if ((pending.len() - before) as u64) < want {
                eof = true;
            }
        }
        let end = offset + pending.len() as u64;
        if end > total {
            return Err(format!("More data than the announced {} bytes", total));
        }
        if eof && end < total {
            return Err(format!("Upload data ended after {} of {} bytes", end, total));
        }
        let last = end == total;

        let committed = send_chunk(session, &mut sink, &pending, offset, total, last).await?;
        if last && committed >= total {
            return Ok(());
        }
        if committed < offset || committed > end {
            return Err(format!(
                "{} reported an unexpected upload position ({}, expected {}..={})",
                service.label(),
                committed,
                offset,
                end
            ));
        }
        pending.drain(..(committed - offset) as usize);
        offset = committed;
    }
}

/// Send `data` (starting at `offset`) and return how many bytes the service
/// has committed in total afterwards.
async fn send_chunk(
    session: &OAuthSession,
    sink: &mut Sink,
    data: &[u8],
    offset: u64,
    total: u64,
    last: bool,
) -> Result<u64, String> {
    let mut attempt = 0;
    loop {
        attempt += 1;
        let result = match sink {
            Sink::Google { session_uri } => google_put(session_uri, data, offset, total).await,
            Sink::OneDrive { upload_url } => onedrive_put(upload_url, data, offset, total).await,
            Sink::Dropbox { session_id, path } => dropbox_send(session, session_id, path, data, offset, last).await,
        };
        match result {
            Ok(committed) => return Ok(committed),
            Err(Failure::Fatal(msg)) => return Err(msg),
            Err(Failure::Unauthorized) if attempt < MAX_ATTEMPTS => {
                session.invalidate().await;
            }
            Err(Failure::Retry { msg, after }) if attempt < MAX_ATTEMPTS => {
                let wait = after.unwrap_or_else(|| Duration::from_millis(500 * 2u64.pow(attempt.min(6))));
                tracing::debug!("Upload chunk failed ({}); retrying in {:?}", msg, wait);
                tokio::time::sleep(wait).await;
                // Ask where the service actually is before resending.
                let probed = match sink {
                    Sink::Google { session_uri } => google_status(session_uri, total).await.ok(),
                    Sink::OneDrive { upload_url } => onedrive_status(upload_url).await.ok(),
                    Sink::Dropbox { .. } => None,
                };
                if let Some(committed) = probed {
                    if committed != offset {
                        return Ok(committed);
                    }
                }
            }
            Err(Failure::Retry { msg, .. }) => return Err(format!("Upload failed after {} attempts: {}", attempt, msg)),
            Err(Failure::Unauthorized) => return Err("The service kept rejecting the access token".to_string()),
        }
    }
}

enum Failure {
    Retry { msg: String, after: Option<Duration> },
    Unauthorized,
    Fatal(String),
}

fn classify(status: reqwest::StatusCode, body: &str, retry_after: Option<Duration>) -> Failure {
    let msg = format!("HTTP {}: {}", status, body.chars().take(300).collect::<String>());
    if status == reqwest::StatusCode::UNAUTHORIZED {
        Failure::Unauthorized
    } else if status == reqwest::StatusCode::TOO_MANY_REQUESTS || status.is_server_error() {
        Failure::Retry { msg, after: retry_after }
    } else {
        Failure::Fatal(msg)
    }
}

fn net_failure(e: reqwest::Error) -> Failure {
    Failure::Retry {
        msg: e.to_string(),
        after: None,
    }
}

fn retry_after(resp: &reqwest::Response) -> Option<Duration> {
    resp.headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(|s| Duration::from_secs(s.min(120)))
}

async fn bearer(session: &OAuthSession) -> Result<String, String> {
    session.token().await.map(|(t, _)| t)
}

// ── Google Drive ───────────────────────────────────────────────────────

const FOLDER_MIME: &str = "application/vnd.google-apps.folder";

fn drive_query_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('\'', "\\'")
}

/// Find a child of `parent` by name; folders only when `folder` is true.
async fn google_find(session: &OAuthSession, parent: &str, name: &str, folder: bool) -> Result<Option<String>, String> {
    let mime = if folder {
        format!(" and mimeType = '{}'", FOLDER_MIME)
    } else {
        format!(" and mimeType != '{}'", FOLDER_MIME)
    };
    let q = format!(
        "'{}' in parents and name = '{}' and trashed = false{}",
        drive_query_escape(parent),
        drive_query_escape(name),
        mime
    );
    let resp = client()
        .get("https://www.googleapis.com/drive/v3/files")
        .bearer_auth(bearer(session).await?)
        .query(&[
            ("q", q.as_str()),
            ("fields", "files(id)"),
            ("pageSize", "1"),
            ("supportsAllDrives", "true"),
            ("includeItemsFromAllDrives", "true"),
        ])
        .send()
        .await
        .map_err(|e| format!("Google Drive lookup failed: {}", e))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Google Drive lookup failed (HTTP {}): {}", status, body.chars().take(300).collect::<String>()));
    }
    let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    Ok(v.pointer("/files/0/id").and_then(|x| x.as_str()).map(|s| s.to_string()))
}

async fn google_create_session(session: &OAuthSession, path: &str, total: u64) -> Result<String, String> {
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    let (name, folders) = segments.split_last().ok_or("Missing file name")?;
    let mut parent = "root".to_string();
    for folder in folders {
        parent = google_find(session, &parent, folder, true)
            .await?
            .ok_or_else(|| format!("Google Drive folder '{}' does not exist", folder))?;
    }
    let existing = google_find(session, &parent, name, false).await?;

    let token = bearer(session).await?;
    let req = match existing {
        // Replace the content of the existing file (keeps sharing and history).
        Some(id) => client()
            .patch(format!(
                "https://www.googleapis.com/upload/drive/v3/files/{}?uploadType=resumable&supportsAllDrives=true",
                id
            ))
            .json(&serde_json::json!({})),
        None => client()
            .post("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true")
            .json(&serde_json::json!({ "name": name, "parents": [parent] })),
    };
    let resp = req
        .bearer_auth(token)
        .header("X-Upload-Content-Length", total.to_string())
        .send()
        .await
        .map_err(|e| format!("Starting Google Drive upload failed: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Starting Google Drive upload failed (HTTP {}): {}", status, body.chars().take(300).collect::<String>()));
    }
    resp.headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .ok_or_else(|| "Google Drive did not return an upload session".to_string())
}

/// Committed byte count from a 308 response's `Range: bytes=0-N` header.
fn google_committed(resp: &reqwest::Response) -> u64 {
    resp.headers()
        .get(reqwest::header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.rsplit('-').next())
        .and_then(|n| n.trim().parse::<u64>().ok())
        .map(|last| last + 1)
        .unwrap_or(0)
}

async fn google_put(uri: &str, data: &[u8], offset: u64, total: u64) -> Result<u64, Failure> {
    let range = if data.is_empty() {
        format!("bytes */{}", total)
    } else {
        format!("bytes {}-{}/{}", offset, offset + data.len() as u64 - 1, total)
    };
    let resp = client()
        .put(uri)
        .header(reqwest::header::CONTENT_RANGE, range)
        .body(data.to_vec())
        .send()
        .await
        .map_err(net_failure)?;
    match resp.status().as_u16() {
        200 | 201 => Ok(total),
        308 => Ok(google_committed(&resp)),
        _ => {
            let status = resp.status();
            let after = retry_after(&resp);
            let body = resp.text().await.unwrap_or_default();
            Err(classify(status, &body, after))
        }
    }
}

async fn google_status(uri: &str, total: u64) -> Result<u64, ()> {
    let resp = client()
        .put(uri)
        .header(reqwest::header::CONTENT_RANGE, format!("bytes */{}", total))
        .body(Vec::new())
        .send()
        .await
        .map_err(|_| ())?;
    match resp.status().as_u16() {
        200 | 201 => Ok(total),
        308 => Ok(google_committed(&resp)),
        _ => Err(()),
    }
}

// ── OneDrive ───────────────────────────────────────────────────────────

/// Percent-encode one path segment.
fn pct(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for b in segment.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

async fn onedrive_create_session(session: &OAuthSession, path: &str) -> Result<String, String> {
    let encoded: Vec<String> = path.split('/').filter(|s| !s.is_empty()).map(pct).collect();
    if encoded.is_empty() {
        return Err("Missing file name".to_string());
    }
    let url = format!(
        "https://graph.microsoft.com/v1.0/me/drive/root:/{}:/createUploadSession",
        encoded.join("/")
    );
    let resp = client()
        .post(url)
        .bearer_auth(bearer(session).await?)
        .json(&serde_json::json!({ "item": { "@microsoft.graph.conflictBehavior": "replace" } }))
        .send()
        .await
        .map_err(|e| format!("Starting OneDrive upload failed: {}", e))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Starting OneDrive upload failed (HTTP {}): {}", status, body.chars().take(300).collect::<String>()));
    }
    let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    v.get("uploadUrl")
        .and_then(|u| u.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "OneDrive did not return an upload URL".to_string())
}

/// Move or rename an item (file or folder), replacing an existing target.
/// OpenDAL's OneDrive service has no rename, so this calls Graph directly.
pub async fn onedrive_move(session: &OAuthSession, from: &str, to: &str) -> Result<(), String> {
    let from_enc: Vec<String> = from.split('/').filter(|s| !s.is_empty()).map(pct).collect();
    let to_segments: Vec<&str> = to.split('/').filter(|s| !s.is_empty()).collect();
    let (Some((name, parent)), false) = (to_segments.split_last(), from_enc.is_empty()) else {
        return Err("Invalid OneDrive path".to_string());
    };
    let parent_path = if parent.is_empty() {
        "/drive/root:".to_string()
    } else {
        format!("/drive/root:/{}", parent.join("/"))
    };
    let url = format!(
        "https://graph.microsoft.com/v1.0/me/drive/root:/{}?@microsoft.graph.conflictBehavior=replace",
        from_enc.join("/")
    );
    let mut attempt = 0;
    loop {
        attempt += 1;
        let resp = client()
            .patch(&url)
            .bearer_auth(bearer(session).await?)
            .json(&serde_json::json!({ "name": name, "parentReference": { "path": parent_path } }))
            .send()
            .await
            .map_err(|e| format!("OneDrive move failed: {}", e))?;
        let status = resp.status();
        if status.is_success() {
            return Ok(());
        }
        let after = retry_after(&resp);
        let body = resp.text().await.unwrap_or_default();
        match classify(status, &body, after) {
            Failure::Unauthorized if attempt < 3 => session.invalidate().await,
            Failure::Retry { after, .. } if attempt < 4 => {
                tokio::time::sleep(after.unwrap_or(Duration::from_secs(attempt as u64))).await
            }
            _ if status == reqwest::StatusCode::NOT_FOUND => return Err(format!("Not found: {}", from)),
            _ => return Err(format!("OneDrive move failed (HTTP {}): {}", status, body.chars().take(300).collect::<String>())),
        }
    }
}

fn onedrive_next_expected(v: &serde_json::Value) -> Option<u64> {
    v.get("nextExpectedRanges")?
        .as_array()?
        .first()?
        .as_str()?
        .split('-')
        .next()?
        .parse()
        .ok()
}

async fn onedrive_put(url: &str, data: &[u8], offset: u64, total: u64) -> Result<u64, Failure> {
    if data.is_empty() {
        return Err(Failure::Fatal("Empty OneDrive upload chunk".to_string()));
    }
    // The upload URL is pre-authenticated: it must be sent without a token.
    let resp = client()
        .put(url)
        .header(
            reqwest::header::CONTENT_RANGE,
            format!("bytes {}-{}/{}", offset, offset + data.len() as u64 - 1, total),
        )
        .body(data.to_vec())
        .send()
        .await
        .map_err(net_failure)?;
    let status = resp.status();
    match status.as_u16() {
        200 | 201 => Ok(total),
        202 => {
            let v: serde_json::Value = resp.json().await.map_err(net_failure)?;
            Ok(onedrive_next_expected(&v).unwrap_or(offset + data.len() as u64))
        }
        416 => Err(Failure::Retry {
            msg: "range not satisfiable".to_string(),
            after: Some(Duration::from_millis(200)),
        }),
        _ => {
            let after = retry_after(&resp);
            let body = resp.text().await.unwrap_or_default();
            // The session URL does not use bearer auth, so a 401 is fatal.
            if status == reqwest::StatusCode::UNAUTHORIZED {
                return Err(Failure::Fatal(format!("OneDrive upload session rejected: {}", body)));
            }
            Err(classify(status, &body, after))
        }
    }
}

async fn onedrive_status(url: &str) -> Result<u64, ()> {
    let v: serde_json::Value = client()
        .get(url)
        .send()
        .await
        .map_err(|_| ())?
        .error_for_status()
        .map_err(|_| ())?
        .json()
        .await
        .map_err(|_| ())?;
    onedrive_next_expected(&v).ok_or(())
}

// ── Dropbox ────────────────────────────────────────────────────────────

/// JSON for the `Dropbox-API-Arg` header: HTTP headers must be ASCII, so
/// every non-ASCII character is escaped as `\uXXXX`.
fn header_json(v: &serde_json::Value) -> String {
    let s = v.to_string();
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if c.is_ascii() {
            out.push(c);
        } else {
            let mut buf = [0u16; 2];
            for unit in c.encode_utf16(&mut buf) {
                out.push_str(&format!("\\u{:04x}", unit));
            }
        }
    }
    out
}

async fn dropbox_send(
    session: &OAuthSession,
    session_id: &mut Option<String>,
    path: &str,
    data: &[u8],
    offset: u64,
    last: bool,
) -> Result<u64, Failure> {
    let token = bearer(session).await.map_err(Failure::Fatal)?;
    let end = offset + data.len() as u64;

    let (url, arg) = match session_id.as_ref() {
        None => (
            "https://content.dropboxapi.com/2/files/upload_session/start",
            serde_json::json!({ "close": false }),
        ),
        Some(id) if last => (
            "https://content.dropboxapi.com/2/files/upload_session/finish",
            serde_json::json!({
                "cursor": { "session_id": id, "offset": offset },
                "commit": { "path": path, "mode": "overwrite", "autorename": false, "mute": true }
            }),
        ),
        Some(id) => (
            "https://content.dropboxapi.com/2/files/upload_session/append_v2",
            serde_json::json!({ "cursor": { "session_id": id, "offset": offset }, "close": false }),
        ),
    };
    let resp = client()
        .post(url)
        .bearer_auth(token)
        .header("Dropbox-API-Arg", header_json(&arg))
        .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
        .body(data.to_vec())
        .send()
        .await
        .map_err(net_failure)?;
    let status = resp.status();
    let after = retry_after(&resp);
    let body = resp.text().await.unwrap_or_default();

    if status.is_success() {
        if session_id.is_none() {
            let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| Failure::Fatal(e.to_string()))?;
            let id = v
                .get("session_id")
                .and_then(|s| s.as_str())
                .ok_or_else(|| Failure::Fatal("Dropbox did not return an upload session".to_string()))?;
            *session_id = Some(id.to_string());
            // A file that fit in the first chunk still needs `finish`.
            if last {
                return Box::pin(dropbox_send(session, session_id, path, &[], end, true)).await;
            }
            return Ok(end);
        }
        return Ok(if last { u64::MAX } else { end });
    }

    // A retried append that had in fact succeeded: continue from the
    // position Dropbox reports.
    if status == reqwest::StatusCode::CONFLICT && body.contains("incorrect_offset") {
        if let Some(correct) = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| v.pointer("/error/correct_offset").and_then(|x| x.as_u64()))
        {
            return Ok(correct);
        }
    }
    Err(classify(status, &body, after))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dropbox_header_is_ascii() {
        let h = header_json(&serde_json::json!({ "path": "/Fotos/Café ☕.jpg" }));
        assert!(h.is_ascii());
        assert!(h.contains("Caf\\u00e9"));
        assert_eq!(serde_json::from_str::<serde_json::Value>(&h).unwrap()["path"], "/Fotos/Café ☕.jpg");
    }

    #[test]
    fn path_segments_are_encoded() {
        assert_eq!(pct("a b#c"), "a%20b%23c");
        assert_eq!(pct("ü"), "%C3%BC");
    }

    #[test]
    fn chunk_sizes_follow_service_rules() {
        assert_eq!(chunk_size(OAuthService::OneDrive) % (320 * 1024), 0);
        assert_eq!(chunk_size(OAuthService::GoogleDrive) % (256 * 1024), 0);
    }

    #[test]
    fn drive_query_escaping() {
        assert_eq!(drive_query_escape("it's"), "it\\'s");
    }
}
