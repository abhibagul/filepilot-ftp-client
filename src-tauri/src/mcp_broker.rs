//! The app's end of the link with agents' FilePilot processes (see
//! `filepilot_core::mcp::broker`): it asks the user to allow changes on
//! "ask me" connections, gives agent sessions the user allowed the saved
//! passwords of connections agents may use, and runs workflows for agents
//! (the window has the workflow engine: see src/lib/workflows/agentBridge.ts).

use crate::state::AppState;
use filepilot_core::mcp::broker::{self, BrokerInfo, Envelope, Reply, Request};
use filepilot_core::mcp::policy::{self, Access, Policy};
use filepilot_core::mcp::policy::RunAccess;
use filepilot_core::mcp::workflows;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, watch, Mutex};
use tokio::time::Instant;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Once,
    Session,
    Deny,
}

/// What the approval dialog shows.
#[derive(Debug, Clone, Serialize)]
pub struct Question {
    pub id: String,
    /// "change", "secrets" or "workflow".
    pub kind: &'static str,
    pub client: String,
    /// The connection, or for "workflow" the workflow's name.
    pub connection: String,
    pub tool: Option<String>,
    pub target: Option<String>,
    /// "workflow": what it is asked to run.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workflow: Option<WorkflowQuestion>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowQuestion {
    pub id: String,
    pub description: Option<String>,
    pub test_run: bool,
    pub inputs: HashMap<String, String>,
    /// It may change production servers: asked every time.
    pub production: bool,
}

#[derive(Default)]
pub struct Broker {
    token: String,
    pending: Mutex<HashMap<String, oneshot::Sender<Answer>>>,
    /// (session, connection id): changes allowed for the rest of the session.
    allowed_changes: Mutex<HashSet<(String, String)>>,
    /// Sessions allowed to open password-protected connections.
    allowed_secrets: Mutex<HashSet<String>>,
    /// Sessions the user refused them to (not asked again).
    denied_secrets: Mutex<HashSet<String>>,
    /// (session, workflow id): runs allowed for the rest of the session.
    allowed_workflows: Mutex<HashSet<(String, String)>>,
    /// Requests the window is working on, by id.
    window_waits: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    /// Runs agents asked for, by run id, from the question to the window.
    agent_runs: Mutex<HashMap<String, AgentRunEntry>>,
}

impl Broker {
    /// The user's answer from the dialog.
    pub async fn answer(&self, id: &str, answer: Answer) -> bool {
        match self.pending.lock().await.remove(id) {
            Some(tx) => tx.send(answer).is_ok(),
            None => false,
        }
    }

    /// The window's reply to a request it was sent (`mcp_workflow_reply`).
    pub async fn window_reply(&self, id: &str, reply: Value) -> bool {
        match self.window_waits.lock().await.remove(id) {
            Some(tx) => tx.send(reply).is_ok(),
            None => false,
        }
    }

    /// Ask the window to do something with workflows; its reply
    /// (`{ ok, run?, error? }`).
    async fn ask_window(&self, app: &AppHandle, mut request: Value, timeout: Duration) -> Result<Value, String> {
        let id = uuid::Uuid::new_v4().to_string();
        request["id"] = json!(id);
        let (tx, rx) = oneshot::channel();
        self.window_waits.lock().await.insert(id.clone(), tx);
        let sent = app.emit("mcp-workflow", &request);
        let reply = match sent {
            Err(e) => Err(e.to_string()),
            Ok(()) => match tokio::time::timeout(timeout, rx).await {
                Ok(Ok(v)) => Ok(v),
                _ => Err("FilePilot's window did not answer in time; it may still be starting".to_string()),
            },
        };
        self.window_waits.lock().await.remove(&id);
        let reply = reply?;
        if reply.get("ok").and_then(Value::as_bool) == Some(true) {
            Ok(reply)
        } else {
            Err(reply.get("error").and_then(Value::as_str).unwrap_or("FilePilot could not do it").to_string())
        }
    }

    /// Ask the user; `question.id` is kept when set (to withdraw it later).
    async fn ask_user(&self, app: &AppHandle, mut question: Question) -> Answer {
        if question.id.is_empty() {
            question.id = uuid::Uuid::new_v4().to_string();
        }
        let id = question.id.clone();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id.clone(), tx);
        let _ = app.emit("mcp-approval", &question);
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
        let answer = match tokio::time::timeout(broker::ANSWER_TIMEOUT, rx).await {
            Ok(Ok(a)) => a,
            _ => Answer::Deny,
        };
        self.pending.lock().await.remove(&id);
        let _ = app.emit("mcp-approval-closed", &id);
        answer
    }
}

/// Start listening, and tell agents where. Runs for the life of the app.
pub fn start(app: AppHandle) {
    let broker = Arc::new(Broker {
        token: format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple()),
        ..Default::default()
    });
    app.manage(broker.clone());
    tauri::async_runtime::spawn(async move {
        if let Err(e) = run(app, broker).await {
            tracing::warn!("AI agent link not available: {}", e);
        }
    });
}

/// Remove the link file when the app quits, so agents know it is closed.
pub fn stop() {
    let path = broker::info_file(&policy::data_dir());
    if let Ok(text) = std::fs::read_to_string(&path) {
        // Only our own (another copy of FilePilot may have started since).
        if serde_json::from_str::<BrokerInfo>(&text).map(|i| i.pid == std::process::id()).unwrap_or(false) {
            let _ = std::fs::remove_file(path);
        }
    }
}

async fn run(app: AppHandle, broker: Arc<Broker>) -> Result<(), String> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    write_info(&BrokerInfo {
        port,
        token: broker.token.clone(),
        pid: std::process::id(),
    })?;

    loop {
        let Ok((stream, _)) = listener.accept().await else { continue };
        let (app, broker) = (app.clone(), broker.clone());
        tauri::async_runtime::spawn(async move {
            let (read, mut write) = stream.into_split();
            let mut reader = BufReader::new(read).take(broker::MAX_MESSAGE as u64);
            let mut line = String::new();
            if reader.read_line(&mut line).await.unwrap_or(0) == 0 {
                return;
            }
            let reply = match serde_json::from_str::<Envelope>(&line) {
                Ok(env) if same(&env.token, &broker.token) => handle(&app, &broker, env.request).await,
                _ => Reply::deny("Not allowed"),
            };
            if let Ok(mut text) = serde_json::to_string(&reply) {
                text.push('\n');
                let _ = write.write_all(text.as_bytes()).await;
                let _ = write.flush().await;
            }
        });
    }
}

/// Compare tokens without stopping at the first difference.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn write_info(info: &BrokerInfo) -> Result<(), String> {
    let dir = policy::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = broker::info_file(&dir);
    let text = serde_json::to_string(info).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&path)
            .map_err(|e| e.to_string())?;
        f.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(())
}

async fn handle(app: &AppHandle, broker: &Arc<Broker>, request: Request) -> Reply {
    let state = app.state::<AppState>();
    let Some(pool) = state.db.read().await.clone() else {
        return Reply::deny("FilePilot is still starting; try again in a moment");
    };
    let policy = Policy::load(&pool).await;
    if !policy.enabled {
        return Reply::deny("AI agent access is turned off in FilePilot (Settings → AI agents)");
    }

    match request {
        Request::Approve { client, session, connection_id, connection, tool, target } => {
            // The agent's process checked this too; the app has the final say.
            let profile = filepilot_core::saved::find_profile(&pool, &connection_id).await.ok();
            if profile.map(|p| policy.access_for(&p)) != Some(Access::Ask) {
                return Reply::deny(format!("Changes on '{}' are not allowed", connection));
            }
            let key = (session, connection_id);
            if broker.allowed_changes.lock().await.contains(&key) {
                return Reply::allow(None);
            }
            let question = Question {
                id: String::new(),
                kind: "change",
                client,
                connection,
                tool: Some(tool),
                target: Some(target),
                workflow: None,
            };
            match broker.ask_user(app, question).await {
                Answer::Once => Reply::allow(None),
                Answer::Session => {
                    broker.allowed_changes.lock().await.insert(key);
                    Reply::allow(None)
                }
                Answer::Deny => Reply::deny("The user did not allow this change"),
            }
        }
        Request::Secret { client, session, credential_id } => {
            let Some(profile) = owner_of(&pool, &credential_id).await else {
                return Reply::deny("Unknown saved password");
            };
            if policy.access_for(&profile) == Access::None {
                return Reply::deny(format!("Agents may not use '{}'", profile.name));
            }
            if broker.denied_secrets.lock().await.contains(&session) {
                return Reply::deny("The user did not let this agent session open password-protected connections");
            }
            if !broker.allowed_secrets.lock().await.contains(&session) {
                let question = Question {
                    id: String::new(),
                    kind: "secrets",
                    client,
                    connection: profile.name.clone(),
                    tool: None,
                    target: None,
                    workflow: None,
                };
                match broker.ask_user(app, question).await {
                    Answer::Deny => {
                        broker.denied_secrets.lock().await.insert(session);
                        return Reply::deny("The user did not let this agent session open password-protected connections");
                    }
                    _ => {
                        broker.allowed_secrets.lock().await.insert(session);
                    }
                }
            }
            match crate::secrets::read_stored_secret(&state, &pool, &credential_id).await {
                Ok(Some(v)) => Reply::allow(Some(v)),
                Ok(None) => Reply::deny(format!("'{}' has no saved password", profile.name)),
                Err(e) if e == crate::secrets::LOCKED_MESSAGE => Reply::deny(
                    "FilePilot is locked. Ask the user to unlock it (the lock button in FilePilot's sidebar), then try again.",
                ),
                Err(e) => Reply::deny(e),
            }
        }
        Request::RunWorkflow { client, session, run_id, workflow_id, workflow: _, inputs, test_run, wait_seconds } => {
            // The agent's process checked this too; the app has the final say.
            let all = workflows::load(&pool).await;
            let Some(wf) = all.into_iter().find(|w| w.id == workflow_id) else {
                return Reply::deny("This workflow no longer exists");
            };
            let access = wf.access(&policy);
            if access == RunAccess::None {
                return Reply::deny(format!("Agents may not run '{}'", wf.name));
            }
            let ask = access != RunAccess::Run
                && (wf.allow_production || !broker.allowed_workflows.lock().await.contains(&(session.clone(), wf.id.clone())));
            let deadline = Instant::now() + Duration::from_secs(wait_seconds.min(workflows::WAIT_MAX));
            let state = Arc::new(watch::channel(AgentRun::Starting).0);
            {
                let mut runs = broker.agent_runs.lock().await;
                if runs.contains_key(&run_id) {
                    return Reply::deny("This run id was used already");
                }
                // Forget runs from long ago.
                runs.retain(|_, r| r.at.elapsed() < Duration::from_secs(24 * 3600));
                runs.insert(
                    run_id.clone(),
                    AgentRunEntry {
                        session: session.clone(),
                        workflow_id: wf.id.clone(),
                        workflow: wf.name.clone(),
                        at: Instant::now(),
                        state: state.clone(),
                    },
                );
            }
            let name = wf.name.clone();
            let start = StartRun { run_id: run_id.clone(), client, session, wf, inputs, test_run, ask, deadline };
            tauri::async_runtime::spawn(start_run(app.clone(), broker.clone(), start, state.clone()));
            // Answer by the deadline, whether the user answered or not: the
            // run goes on in the app, and the agent follows it by its id.
            let mut rx = state.subscribe();
            let _ = tokio::time::timeout_at(deadline.into(), rx.wait_for(AgentRun::settled)).await;
            if matches!(*rx.borrow(), AgentRun::Starting) {
                let _ = tokio::time::timeout(Duration::from_secs(15), rx.wait_for(AgentRun::settled)).await;
            }
            let now = rx.borrow().clone();
            state_reply(&now, &run_id, &name)
        }
        Request::WorkflowRun { client: _, session: _, run_id, workflow_id, wait_seconds } => {
            let deadline = Instant::now() + Duration::from_secs(wait_seconds.min(workflows::WAIT_MAX));
            // A run an agent asked for: maybe still waiting for the user.
            let tracked = match &run_id {
                Some(id) => broker.agent_runs.lock().await.get(id).map(|r| (r.state.subscribe(), r.workflow.clone())),
                None => None,
            };
            if let (Some((mut rx, name)), Some(id)) = (tracked, &run_id) {
                let _ = tokio::time::timeout_at(deadline.into(), rx.wait_for(|s| !matches!(s, AgentRun::Asking(_)))).await;
                if matches!(*rx.borrow(), AgentRun::Starting) {
                    let _ = tokio::time::timeout(Duration::from_secs(15), rx.wait_for(AgentRun::settled)).await;
                }
                let now = rx.borrow().clone();
                if !matches!(now, AgentRun::Started(_)) {
                    return state_reply(&now, id, &name);
                }
            }
            let left = deadline.saturating_duration_since(Instant::now());
            let request = json!({
                "action": "get",
                "runId": run_id,
                "workflowId": workflow_id,
                "waitMs": left.as_millis() as u64,
            });
            let reply = broker.ask_window(app, request, left + Duration::from_secs(20)).await;
            // Only runs of workflows agents may see.
            if let Ok(r) = &reply {
                let owner = r.pointer("/run/workflowId").and_then(Value::as_str).unwrap_or_default();
                let all = workflows::load(&pool).await;
                if !all.iter().any(|w| w.id == owner && w.access(&policy) != RunAccess::None) {
                    return Reply::deny("That run is of a workflow agents may not use");
                }
            }
            run_reply(reply)
        }
        Request::StopWorkflowRun { client: _, session, run_id } => {
            let entry = broker
                .agent_runs
                .lock()
                .await
                .get(&run_id)
                .filter(|r| r.session == session)
                .map(|r| (r.state.clone(), r.workflow_id.clone(), r.workflow.clone()));
            let Some((state, workflow_id, name)) = entry else {
                return Reply::deny("You did not start a run with this id (agents may only stop their own runs)");
            };
            let now = state.borrow().clone();
            match now {
                AgentRun::Asking(question) => {
                    // Withdrawn: the dialog closes, and the run never starts.
                    state.send_replace(AgentRun::Refused("Withdrawn by the agent before the user answered".into()));
                    broker.answer(&question, Answer::Deny).await;
                    state_reply(&AgentRun::Withdrawn, &run_id, &name)
                }
                AgentRun::Refused(_) | AgentRun::Withdrawn => state_reply(&now, &run_id, &name),
                AgentRun::Starting | AgentRun::Started(_) => {
                    let mut rx = state.subscribe();
                    let _ = tokio::time::timeout(Duration::from_secs(15), rx.wait_for(AgentRun::settled)).await;
                    let request = json!({ "action": "stop", "runId": run_id, "workflowId": workflow_id });
                    run_reply(broker.ask_window(app, request, Duration::from_secs(30)).await)
                }
            }
        }
    }
}

/// Where a run an agent asked for is, before the window has it.
#[derive(Debug, Clone)]
pub enum AgentRun {
    /// Waiting for the user to answer this question (its id).
    Asking(String),
    /// Allowed; the window is starting it.
    Starting,
    /// Started; the window's first answer (`{ run }`).
    Started(Value),
    /// It will not run: why.
    Refused(String),
    /// The agent took it back before the user answered.
    Withdrawn,
}

impl AgentRun {
    fn settled(&self) -> bool {
        matches!(self, Self::Started(_) | Self::Refused(_) | Self::Withdrawn)
    }
}

pub struct AgentRunEntry {
    session: String,
    workflow_id: String,
    workflow: String,
    at: Instant,
    state: Arc<watch::Sender<AgentRun>>,
}

struct StartRun {
    run_id: String,
    client: String,
    session: String,
    wf: workflows::Saved,
    inputs: HashMap<String, String>,
    test_run: bool,
    ask: bool,
    /// When the agent wants an answer; the run itself may go on after.
    deadline: Instant,
}

/// Ask the user when needed, then have the window run it.
async fn start_run(app: AppHandle, broker: Arc<Broker>, run: StartRun, state: Arc<watch::Sender<AgentRun>>) {
    let wf = &run.wf;
    if run.ask {
        let id = uuid::Uuid::new_v4().to_string();
        state.send_replace(AgentRun::Asking(id.clone()));
        let question = Question {
            id,
            kind: "workflow",
            client: run.client.clone(),
            connection: wf.name.clone(),
            tool: None,
            target: None,
            workflow: Some(WorkflowQuestion {
                id: wf.id.clone(),
                description: wf.description.clone(),
                test_run: run.test_run,
                inputs: run.inputs.clone(),
                production: wf.allow_production,
            }),
        };
        let answer = broker.ask_user(&app, question).await;
        if matches!(*state.borrow(), AgentRun::Refused(_) | AgentRun::Withdrawn) {
            return;
        }
        match answer {
            Answer::Deny => {
                state.send_replace(AgentRun::Refused("The user did not allow this run".into()));
                return;
            }
            // Never for the session when it may change production servers.
            Answer::Session if !wf.allow_production => {
                broker.allowed_workflows.lock().await.insert((run.session.clone(), wf.id.clone()));
            }
            _ => {}
        }
    }
    state.send_replace(AgentRun::Starting);
    let wait = run.deadline.saturating_duration_since(Instant::now());
    let request = json!({
        "action": "run",
        "runId": run.run_id,
        "workflowId": wf.id,
        "inputs": run.inputs,
        "testRun": run.test_run,
        "waitMs": wait.as_millis() as u64,
        "client": run.client,
    });
    let next = match broker.ask_window(&app, request, wait + Duration::from_secs(20)).await {
        Ok(reply) => AgentRun::Started(reply),
        Err(e) => AgentRun::Refused(e),
    };
    state.send_replace(next);
}

/// An agent's run as it is now, before or after the window has it.
fn state_reply(state: &AgentRun, run_id: &str, workflow: &str) -> Reply {
    match state {
        AgentRun::Asking(_) => run_reply(Ok(json!({ "run": workflows::waiting_run(run_id, workflow) }))),
        AgentRun::Starting => run_reply(Ok(json!({ "run": {
            "id": run_id, "workflowName": workflow, "status": "running", "message": "Starting…"
        } }))),
        AgentRun::Started(reply) => run_reply(Ok(reply.clone())),
        AgentRun::Refused(why) => Reply::deny(why.clone()),
        AgentRun::Withdrawn => run_reply(Ok(json!({ "run": {
            "id": run_id, "workflowName": workflow, "status": "stopped", "message": "Withdrawn before it started"
        } }))),
    }
}

/// The run the window sent, as agents read it.
fn run_reply(reply: Result<Value, String>) -> Reply {
    match reply {
        Err(e) => Reply::deny(e),
        Ok(r) => {
            let mut run = workflows::describe_run(r.get("run").unwrap_or(&Value::Null));
            let mut text = run.to_string();
            // Within one broker message, escaped as it is there: the log goes
            // first, then the details.
            for field in ["log", "steps"] {
                if text.len() <= broker::MAX_MESSAGE / 2 {
                    break;
                }
                run[field] = json!("(left out: too long; see the run in FilePilot)");
                text = run.to_string();
            }
            Reply::allow(Some(text))
        }
    }
}

/// The saved connection a keychain id belongs to (its password, or one of
/// its other secrets, stored as "<profile id>#<name>").
async fn owner_of(
    pool: &sqlx::SqlitePool,
    credential_id: &str,
) -> Option<filepilot_core::db::connection_profiles::ConnectionProfile> {
    let profiles = filepilot_core::saved::list_profiles(pool).await.ok()?;
    profiles.into_iter().find(|p| {
        p.credential_id.as_deref() == Some(credential_id)
            || credential_id.split_once('#').map(|(id, _)| id == p.id).unwrap_or(false)
    })
}
