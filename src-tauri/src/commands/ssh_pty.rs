use crate::AppState;
use crate::commands::ssh::SshCredentials;
use crate::state::SshPtySession;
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
    keepalive_secs: Option<u32>,
) -> Result<(), String> {
    info!("Starting SSH PTY session for tab {} targeting {}", tab_id, credentials.host);

    // Reconnecting a tab: stop its previous reader loop first, or both would
    // emit to the same event and the output would appear twice.
    close_pty_entry(&state, &tab_id).await;

    let cols = if cols == 0 { 80 } else { cols };
    let rows = if rows == 0 { 24 } else { rows };

    // A private, dedicated TCP socket and SSH session for this tab, so tabs
    // never contend for one channel. Connecting runs off the async runtime.
    let (sess, tcp) = crate::commands::ssh::open_ssh2_session(&state, &credentials).await?;

    // Open channel session
    let mut channel = sess.channel_session().map_err(|e| format!("Failed to open channel: {}", e))?;

    // Request PTY
    channel.request_pty("xterm-256color", None, Some((cols, rows, 0, 0)))
        .map_err(|e| format!("Failed to request PTY: {}", e))?;

    // Start shell
    channel.shell().map_err(|e| format!("Failed to start shell: {}", e))?;

    // SSH-level keepalive (an ignored protocol message), so idle shells are
    // not dropped by NAT or the server without anything being typed into them.
    let keepalive = keepalive_secs.unwrap_or(30);
    if keepalive > 0 {
        sess.set_keepalive(false, keepalive);
    }
    let keepalive_sess = sess.clone();

    // Set underlying session to non-blocking mode to support single-threaded PTY loop
    sess.set_blocking(false);

    let (input_tx, mut input_rx) = mpsc::channel::<Vec<u8>>(1024);
    let (cancel_tx, mut cancel_rx) = mpsc::channel::<()>(1);

    // Spawn unified non-blocking reader/writer task
    let app_handle_clone = app_handle.clone();
    let tab_id_clone = tab_id.clone();
    let mut channel_reader = channel.clone();
    let mut channel_writer = channel.clone();
    
    tokio::task::spawn_blocking(move || {
        use std::io::{Read, Write};
        let mut buf = [0u8; 8192];
        loop {
            let mut active = false;

            // 1. Read from PTY channel
            match channel_reader.read(&mut buf) {
                Ok(0) => {
                    info!("SSH PTY reader EOF for tab {}", tab_id_clone);
                    break;
                }
                Ok(n) => {
                    let packet = buf[..n].to_vec();
                    let _ = app_handle_clone.emit(&format!("ssh-stdout:{}", tab_id_clone), packet);
                    active = true;
                }
                Err(e) => {
                    if e.kind() != std::io::ErrorKind::WouldBlock && e.kind() != std::io::ErrorKind::TimedOut {
                        error!("SSH PTY reader error for tab {}: {}", tab_id_clone, e);
                        break;
                    }
                }
            }

            // 2. Read from inputs and write to channel
            while let Ok(data) = input_rx.try_recv() {
                active = true;
                let mut written = 0;
                while written < data.len() {
                    match channel_writer.write(&data[written..]) {
                        Ok(n) => {
                            written += n;
                        }
                        Err(e) => {
                            if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut {
                                std::thread::sleep(std::time::Duration::from_millis(5));
                                continue;
                            }
                            error!("SSH PTY writer error for tab {}: {}", tab_id_clone, e);
                            break;
                        }
                    }
                }
                let _ = channel_writer.flush();
            }

            // 3. Check cancellation
            match cancel_rx.try_recv() {
                Ok(_) | Err(tokio::sync::mpsc::error::TryRecvError::Disconnected) => {
                    info!("SSH PTY loop exit for tab {}", tab_id_clone);
                    break;
                }
                Err(tokio::sync::mpsc::error::TryRecvError::Empty) => {}
            }

            // 4. Keepalive: sends only when due; errors (WouldBlock) are retried
            //    on the next pass.
            if keepalive > 0 {
                let _ = keepalive_sess.keepalive_send();
            }

            // 5. Sleep if inactive to prevent CPU spinning
            if !active {
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
        }
        
        let _ = channel_reader.close();
        let _ = channel_reader.wait_close();
        let _ = app_handle_clone.emit(&format!("ssh-closed:{}", tab_id_clone), ());

        // The shell ended on its own (exit, network loss): drop the session
        // unless the tab has already been reconnected with a new one.
        drop(input_rx); // marks this session's sender as closed
        let handle = app_handle_clone.clone();
        tauri::async_runtime::spawn(async move {
            let state = handle.state::<AppState>();
            let mut sessions = state.ssh_pty_sessions.write().await;
            let finished = match sessions.get(&tab_id_clone) {
                Some(s) => s.lock().await.input_tx.is_closed(),
                None => false,
            };
            if finished {
                sessions.remove(&tab_id_clone);
            }
        });
    });

    let pty_session = SshPtySession {
        session: sess,
        tcp,
        channel,
        input_tx,
        cancel_tx: Some(cancel_tx),
    };

    let mut pty_sessions = state.ssh_pty_sessions.write().await;
    pty_sessions.insert(tab_id, Arc::new(Mutex::new(pty_session)));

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
    if let Some(sess_arc) = pty_sessions.get(&tab_id) {
        let lock = sess_arc.lock().await;
        let mut ch = lock.channel.clone();
        tokio::task::spawn_blocking(move || {
            ch.request_pty_size(cols, rows, None, None)
                .map_err(|e| format!("Failed to resize PTY: {}", e))
        }).await
          .map_err(|e| format!("Blocking task failed: {}", e))?
    } else {
        Err(format!("PTY session for tab {} not found", tab_id))
    }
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
