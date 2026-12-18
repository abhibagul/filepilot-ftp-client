//! The link between an agent's FilePilot process (the MCP server) and the
//! FilePilot app the user has open.
//!
//! The app listens on 127.0.0.1 and writes the port and a random token to
//! `<data>/mcp-broker.json`, which only this user can read. The MCP server
//! connects for each question, sends the token and one request, and reads
//! one reply. The app asks the user to:
//!
//! * allow a change on a connection set to "Ask me";
//! * let an agent session open connections whose saved passwords are
//!   protected by the master password (the app then sends those passwords,
//!   and only for connections agents may use);
//! * run a workflow (asking first unless the user lets agents run it without
//!   asking), and tell how a run went. Workflows run in the app.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

/// How long the user has to answer.
pub const ANSWER_TIMEOUT: Duration = Duration::from_secs(300);
/// Largest message either side accepts.
pub const MAX_MESSAGE: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrokerInfo {
    pub port: u16,
    pub token: String,
    pub pid: u32,
}

pub fn info_file(data_dir: &Path) -> PathBuf {
    data_dir.join("mcp-broker.json")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Request {
    /// May the agent make this change?
    Approve {
        client: String,
        session: String,
        connection_id: String,
        connection: String,
        tool: String,
        target: String,
    },
    /// The saved secret with this keychain id, decrypted.
    Secret { client: String, session: String, credential_id: String },
    /// Run a workflow, as run `run_id`, asking the user first when needed.
    /// The reply's value is the run (JSON) when it ended or after
    /// `wait_seconds`, whichever is first: then still waiting for the user,
    /// or running. Either way it carries on in the app.
    RunWorkflow {
        client: String,
        session: String,
        run_id: String,
        workflow_id: String,
        workflow: String,
        inputs: std::collections::HashMap<String, String>,
        test_run: bool,
        wait_seconds: u64,
    },
    /// A run (JSON) by id, or a workflow's latest one, after waiting up to
    /// `wait_seconds` for it to end.
    WorkflowRun {
        client: String,
        session: String,
        run_id: Option<String>,
        workflow_id: Option<String>,
        wait_seconds: u64,
    },
    /// Stop a run this agent session started (or stop waiting for the user).
    StopWorkflowRun { client: String, session: String, run_id: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Envelope {
    pub token: String,
    pub request: Request,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Reply {
    pub ok: bool,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

impl Reply {
    pub fn allow(value: Option<String>) -> Self {
        Self { ok: true, value, error: None }
    }
    pub fn deny(error: impl Into<String>) -> Self {
        Self { ok: false, value: None, error: Some(error.into()) }
    }
}

pub const NOT_RUNNING: &str = "FilePilot is not open. Ask the user to open the FilePilot app, then try again.";

/// Ask the open app. `Err` when it cannot be reached (not open) or does not
/// answer in time.
pub async fn ask(data_dir: &Path, request: Request) -> Result<Reply, String> {
    ask_within(data_dir, request, ANSWER_TIMEOUT).await
}

/// [`ask`], for requests that may take up to `timeout` in the app.
pub async fn ask_within(data_dir: &Path, request: Request, timeout: Duration) -> Result<Reply, String> {
    let text = std::fs::read_to_string(info_file(data_dir)).map_err(|_| NOT_RUNNING.to_string())?;
    let info: BrokerInfo = serde_json::from_str(&text).map_err(|_| NOT_RUNNING.to_string())?;
    let stream = tokio::time::timeout(
        Duration::from_secs(3),
        tokio::net::TcpStream::connect(("127.0.0.1", info.port)),
    )
    .await
    .map_err(|_| NOT_RUNNING.to_string())?
    .map_err(|_| NOT_RUNNING.to_string())?;
    let (read, mut write) = stream.into_split();
    let mut line = serde_json::to_string(&Envelope { token: info.token, request }).map_err(|e| e.to_string())?;
    line.push('\n');
    write.write_all(line.as_bytes()).await.map_err(|e| e.to_string())?;
    write.flush().await.map_err(|e| e.to_string())?;

    let mut reader = BufReader::new(read).take(MAX_MESSAGE as u64);
    let mut answer = String::new();
    // A little longer than the app waits, so its own "no answer" arrives first.
    match tokio::time::timeout(timeout + Duration::from_secs(10), reader.read_line(&mut answer)).await {
        Err(_) => Err("No answer from FilePilot in time".into()),
        Ok(Err(e)) => Err(format!("Asking FilePilot failed: {}", e)),
        Ok(Ok(0)) => Err("FilePilot closed the request".into()),
        Ok(Ok(_)) => serde_json::from_str(&answer).map_err(|e| format!("Unexpected answer from FilePilot: {}", e)),
    }
}

/// Keychain secrets from the open app, for an agent session.
pub struct AppSecrets {
    pub data_dir: PathBuf,
    pub session: String,
    pub client: std::sync::Arc<std::sync::Mutex<String>>,
}

#[async_trait::async_trait]
impl crate::saved::SecretSource for AppSecrets {
    async fn secret(&self, credential_id: &str) -> anyhow::Result<Option<String>> {
        let client = self.client.lock().map(|c| c.clone()).unwrap_or_default();
        let reply = ask(
            &self.data_dir,
            Request::Secret {
                client,
                session: self.session.clone(),
                credential_id: credential_id.to_string(),
            },
        )
        .await
        .map_err(|e| anyhow::anyhow!("This connection's password is protected by FilePilot's master password. {}", e))?;
        if reply.ok {
            Ok(reply.value)
        } else {
            Err(anyhow::anyhow!(reply.error.unwrap_or_else(|| "FilePilot did not give the password".into())))
        }
    }
}
