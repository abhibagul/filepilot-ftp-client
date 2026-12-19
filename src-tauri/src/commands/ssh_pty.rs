//! The SSH terminal: an interactive shell on a server, on the same SSH
//! library (russh) and connection settings as the file browser: the same
//! key formats (OpenSSH, PEM, PuTTY .ppk), algorithms, host-key checks, jump
//! hosts and proxies. (It used libssh2, which failed on some servers:
//! "Unable to exchange encryption keys".)

use crate::AppState;
use crate::commands::ssh::SshCredentials;
use crate::state::SshPtySession;
use filepilot_core::provider::TransferProvider;
use russh::ChannelMsg;
use tauri::{AppHandle, Emitter, Manager, State};
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex};
use tracing::{info, error};

#[tauri::command]
pub async fn start_ssh_pty_session(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    credentials: SshCredentials,
    cols: u32,
    rows: u32,
    // SSH keepalives are sent every 30 s by the connection itself.
    #[allow(unused_variables)] keepalive_secs: Option<u32>,
) -> Result<(), String> {
    info!("Starting SSH PTY session for tab {} targeting {}", tab_id, credentials.host);

    // Reconnecting a tab: stop its previous loop first, or both would emit
    // to the same event and the output would appear twice.
    close_pty_entry(&state, &tab_id).await;

    let cols = if cols == 0 { 80 } else { cols };
    let rows = if rows == 0 { 24 } else { rows };

    // A private connection for this tab, so tabs never contend for one channel.
    let provider = crate::commands::ssh::connect_ssh(&state, &credentials).await?;
    let mut channel = provider.open_shell(cols, rows).await.map_err(|e| e.to_string())?;

    let (input_tx, mut input_rx) = mpsc::channel::<Vec<u8>>(1024);
    let (resize_tx, mut resize_rx) = mpsc::channel::<(u32, u32)>(16);
    let (cancel_tx, mut cancel_rx) = mpsc::channel::<()>(1);

    let app = app_handle.clone();
    let tab = tab_id.clone();
    tokio::spawn(async move {
        let event = format!("ssh-stdout:{}", tab);
        loop {
            tokio::select! {
                msg = channel.wait() => match msg {
                    Some(ChannelMsg::Data { data }) => {
                        let _ = app.emit(&event, data.to_vec());
                    }
                    Some(ChannelMsg::ExtendedData { data, .. }) => {
                        let _ = app.emit(&event, data.to_vec());
                    }
                    Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => {
                        info!("SSH PTY ended for tab {}", tab);
                        break;
                    }
                    _ => {}
                },
                Some(input) = input_rx.recv() => {
                    if let Err(e) = channel.data(&input[..]).await {
                        error!("SSH PTY writer error for tab {}: {}", tab, e);
                        break;
                    }
                }
                Some((c, r)) = resize_rx.recv() => {
                    let _ = channel.window_change(c, r, 0, 0).await;
                }
                _ = cancel_rx.recv() => {
                    info!("SSH PTY loop exit for tab {}", tab);
                    break;
                }
            }
        }
        let _ = channel.close().await;
        let mut provider = provider;
        let _ = provider.disconnect().await;
        let _ = app.emit(&format!("ssh-closed:{}", tab), ());

        // The shell ended on its own (exit, network loss): drop the session
        // unless the tab has already been reconnected with a new one.
        drop(input_rx); // marks this session's sender as closed
        let state = app.state::<AppState>();
        let mut sessions = state.ssh_pty_sessions.write().await;
        let finished = match sessions.get(&tab) {
            Some(s) => s.lock().await.input_tx.is_closed(),
            None => false,
        };
        if finished {
            sessions.remove(&tab);
        }
    });

    let pty_session = SshPtySession { input_tx, resize_tx, cancel_tx: Some(cancel_tx) };
    state.ssh_pty_sessions.write().await.insert(tab_id, Arc::new(Mutex::new(pty_session)));
    Ok(())
}

#[tauri::command]
pub async fn write_ssh_input(
    state: State<'_, AppState>,
    tab_id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    let pty_sessions = state.ssh_pty_sessions.read().await;
    if let Some(sess_arc) = pty_sessions.get(&tab_id) {
        let lock = sess_arc.lock().await;
        lock.input_tx.send(data).await
            .map_err(|e| format!("Failed to send data to PTY writer loop: {}", e))?;
        Ok(())
    } else {
        Err(format!("PTY session for tab {} not found", tab_id))
    }
}

#[tauri::command]
pub async fn resize_ssh_pty(
    state: State<'_, AppState>,
    tab_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    let pty_sessions = state.ssh_pty_sessions.read().await;
    let sess_arc = pty_sessions.get(&tab_id).ok_or_else(|| format!("PTY session for tab {} not found", tab_id))?;
    let lock = sess_arc.lock().await;
    lock.resize_tx
        .send((cols, rows))
        .await
        .map_err(|e| format!("Failed to resize PTY: {}", e))
}

#[tauri::command]
pub async fn close_ssh_pty(
    state: State<'_, AppState>,
    tab_id: String,
) -> Result<(), String> {
    info!("Closing SSH PTY session for tab {}", tab_id);
    close_pty_entry(&state, &tab_id).await;
    Ok(())
}

/// Remove a tab's PTY session and stop its reader loop.
async fn close_pty_entry(state: &AppState, tab_id: &str) {
    let removed = state.ssh_pty_sessions.write().await.remove(tab_id);
    if let Some(sess_arc) = removed {
        let mut lock = sess_arc.lock().await;
        if let Some(cancel) = lock.cancel_tx.take() {
            let _ = cancel.try_send(());
        }
    }
}
