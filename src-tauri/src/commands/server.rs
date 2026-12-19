//! Small helpers that ask the server itself: user and group names, links,
//! recently changed files and packed folder downloads.

use crate::state::{ActiveConnection, AppState};
use filepilot_core::provider::{parse_id_names, ID_NAMES_COMMAND};
use serde::Serialize;
use std::collections::HashMap;
use std::time::Duration;
use tauri::State;

async fn connection(state: &AppState, connection_id: &str) -> Result<ActiveConnection, String> {
    state
        .connections
        .read()
        .await
        .get(connection_id)
        .cloned()
        .ok_or_else(|| format!("Connection {} not found", connection_id))
}

#[derive(Debug, Serialize, Default)]
pub struct IdNames {
    pub users: HashMap<String, String>,
    pub groups: HashMap<String, String>,
}

/// User and group names by id, for the Owner and Group columns (SFTP lists
/// ids). Empty where the server runs no commands (FTP, cloud, SFTP-only
/// accounts) or does not answer within a few seconds.
#[tauri::command]
pub async fn id_names(state: State<'_, AppState>, connection_id: String) -> Result<IdNames, String> {
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    // An account limited to SFTP may never answer a command: do not wait long.
    let out = match tokio::time::timeout(Duration::from_secs(4), provider.exec(ID_NAMES_COMMAND, None)).await {
        Ok(Ok(Some(out))) => out,
        _ => return Ok(IdNames::default()),
    };
    let (users, groups) = parse_id_names(&out.stdout);
    Ok(IdNames { users, groups })
}
