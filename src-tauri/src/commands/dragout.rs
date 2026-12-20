//! Dragging a server file out of FilePilot onto Explorer or the desktop.
//!
//! The page marks the drag with Chromium's `DownloadURL` type, pointing at a
//! one-off address on this computer (127.0.0.1, a random port). When the
//! file is dropped outside, Windows asks for it and the web view downloads
//! it from there; this streams it from the server. Each address carries a
//! random token the page registered for that one file, valid ten minutes,
//! and nothing else is served.

use crate::state::AppState;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

const VALID: Duration = Duration::from_secs(600);

#[derive(Default)]
pub struct DragOut {
    port: tokio::sync::OnceCell<u16>,
    files: Mutex<HashMap<String, (String, String, Instant)>>,
}

/// The port of the address (starting it the first time).
#[tauri::command]
pub async fn drag_out_port(app: AppHandle, state: State<'_, DragOut>) -> Result<u16, String> {
    // Only Windows (WebView2) turns a DownloadURL drag into a file; elsewhere
    // the address is never started.
    if !cfg!(windows) {
        return Err("Dragging files out works on Windows only".into());
    }
    state
        .port
        .get_or_try_init(|| async {
            let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| e.to_string())?;
            let port = listener.local_addr().map_err(|e| e.to_string())?.port();
            tauri::async_runtime::spawn(serve(app.clone(), listener));
            Ok::<u16, String>(port)
        })
        .await
        .copied()
}

/// Allow `token` to fetch `path` on `connection_id` for the next ten minutes.
#[tauri::command]
pub fn drag_out_register(state: State<'_, DragOut>, token: String, connection_id: String, path: String) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("Dragging files out works on Windows only".into());
    }
    if token.len() < 32 || !token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Bad token".into());
    }
    let mut files = state.files.lock().map_err(|e| e.to_string())?;
    files.retain(|_, (_, _, at)| at.elapsed() < VALID);
    files.insert(token, (connection_id, path, Instant::now()));
    Ok(())
}

/// The token in a request line `GET /<token>/<name> HTTP/1.1`.
pub fn token_of(request_line: &str) -> Option<&str> {
    let mut parts = request_line.split_whitespace();
    if parts.next()? != "GET" {
        return None;
    }
    let target = parts.next()?;
    let token = target.strip_prefix('/')?.split('/').next()?;
    (!token.is_empty()).then_some(token)
}

async fn serve(app: AppHandle, listener: TcpListener) {
    loop {
        let Ok((stream, peer)) = listener.accept().await else { continue };
        if !peer.ip().is_loopback() {
            continue;
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = answer(app, stream).await;
        });
    }
}

async fn answer(app: AppHandle, stream: tokio::net::TcpStream) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).await?;
    // Skip the headers.
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h).await? == 0 || h.trim().is_empty() {
            break;
        }
    }
    let mut stream = reader.into_inner();
    let found = token_of(&line).and_then(|t| {
        let files = app.state::<DragOut>().files.lock().ok()?.clone();
        files.get(t).filter(|(_, _, at)| at.elapsed() < VALID).map(|(c, p, _)| (c.clone(), p.clone()))
    });
    let Some((connection_id, path)) = found else {
        return stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
    };
    let conn = app.state::<AppState>().connections.read().await.get(&connection_id).cloned();
    let Some(conn) = conn else {
        return stream.write_all(b"HTTP/1.1 410 Gone\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
    };
    let (size, mut body) = {
        let provider = conn.provider.read().await;
        let size = provider.stat(&path).await.ok().and_then(|e| e.size);
        match provider.read_file(&path, 0).await {
            Ok(body) => (size, body),
            Err(_) => return stream.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await,
        }
    };
    let length = size.map(|s| format!("Content-Length: {}\r\n", s)).unwrap_or_default();
    stream
        .write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n{}Cache-Control: no-store\r\nConnection: close\r\n\r\n", length).as_bytes())
        .await?;
    tokio::io::copy(&mut body, &mut stream).await?;
    stream.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_token() {
        assert_eq!(token_of("GET /abc-123/index.php HTTP/1.1\r\n"), Some("abc-123"));
        assert_eq!(token_of("POST /abc/x HTTP/1.1"), None);
        assert_eq!(token_of("GET / HTTP/1.1"), None);
    }
}
