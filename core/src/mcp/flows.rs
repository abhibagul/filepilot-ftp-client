//! The workflow tools (list_workflows, run_workflow, get_workflow_run,
//! stop_workflow_run). They need no open connection, so the server runs them
//! beside the agent's other calls (see `serve`).
//!
//! Waiting: a call answers within 45 s, because many agent apps give up on a
//! call after 60 s. An app that sends a progress token (MCP
//! `_meta.progressToken`) gets `notifications/progress` about every 10 s
//! instead, which keeps such apps waiting, so its calls may wait up to
//! 10 minutes for a run to end.

use super::policy::{self, Activity, Policy, RunAccess};
use super::{broker, workflows};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc::UnboundedSender;

pub const NAMES: &[&str] = &["list_workflows", "run_workflow", "get_workflow_run", "stop_workflow_run"];

/// Longest wait for an agent app that follows progress.
pub const WAIT_FOLLOWED_MAX: u64 = 600;
/// How long each round with the app lasts while progress is reported.
const ROUND: u64 = 10;

/// What the workflow tools need from the server, without its connections.
#[derive(Clone)]
pub struct Flows {
    pub(super) pool: SqlitePool,
    pub(super) data_dir: PathBuf,
    pub(super) client: Arc<Mutex<String>>,
    pub(super) session: String,
    /// Messages to the agent (notifications); none when not serving stdio.
    pub(super) out: Option<UnboundedSender<Value>>,
}

/// Progress notifications for one call.
struct Progress {
    out: UnboundedSender<Value>,
    token: Value,
    count: u64,
}

impl Progress {
    fn send(&mut self, message: String) {
        self.count += 1;
        let _ = self.out.send(json!({
            "jsonrpc": "2.0",
            "method": "notifications/progress",
            "params": { "progressToken": self.token, "progress": self.count, "message": message },
        }));
    }
}

fn arg<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    opt_arg(args, key).ok_or_else(|| format!("'{}' is required", key))
}

fn opt_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

/// The app's answer about a workflow: the run (JSON), or why not.
fn reply_text(reply: broker::Reply) -> Result<String, String> {
    if !reply.ok {
        return Err(reply.error.unwrap_or_else(|| "FilePilot refused".into()));
    }
    let value = reply.value.unwrap_or_default();
    // Pretty, for people reading along in the agent app.
    Ok(serde_json::from_str::<Value>(&value)
        .ok()
        .and_then(|v| serde_json::to_string_pretty(&v).ok())
        .unwrap_or(value))
}

fn status_of(text: &str) -> (String, Value) {
    let run = serde_json::from_str::<Value>(text).unwrap_or(Value::Null);
    (run.get("status").and_then(Value::as_str).unwrap_or_default().to_string(), run)
}

/// A run that is not over: worth waiting for.
fn going_on(status: &str) -> bool {
    matches!(status, "waiting" | "running")
}

/// How a run is doing, in one line for the agent app.
fn progress_line(run: &Value) -> String {
    let message = run.get("message").and_then(Value::as_str).unwrap_or("Running…");
    match run.get("steps").and_then(Value::as_array).filter(|s| !s.is_empty()) {
        Some(steps) => {
            let last = steps.last().and_then(|s| s.get("step")).and_then(Value::as_str).unwrap_or("");
            format!("{} ({} step{} so far, last: {})", message, steps.len(), if steps.len() == 1 { "" } else { "s" }, last)
        }
        None => message.to_string(),
    }
}

impl Flows {
    fn client_name(&self) -> String {
        self.client.lock().map(|c| c.clone()).unwrap_or_default()
    }

    fn progress(&self, token: Option<Value>) -> Option<Progress> {
        match (&self.out, token) {
            (Some(out), Some(token)) if !token.is_null() => Some(Progress { out: out.clone(), token, count: 0 }),
            _ => None,
        }
    }

    /// Run a workflow tool, checking that agents may and recording it.
    pub async fn call(&self, name: &str, args: &Value, progress_token: Option<Value>) -> Result<String, String> {
        let policy = Policy::load(&self.pool).await;
        let mut log = Activity {
            time: chrono::Utc::now().to_rfc3339(),
            client: self.client_name(),
            tool: name.to_string(),
            connection: None,
            target: None,
            ok: false,
            detail: None,
            id: None,
            connection_id: None,
            undo: None,
            undone: false,
        };
        let mut progress = self.progress(progress_token);
        let result = if !policy.enabled {
            Err("AI agent access is turned off in FilePilot. The user can turn it on in FilePilot under Settings → AI agents.".to_string())
        } else {
            match name {
                "list_workflows" => self.list_workflows(&policy).await,
                "run_workflow" => self.run_workflow(args, &policy, &mut log, progress.as_mut()).await,
                "get_workflow_run" => self.get_workflow_run(args, &policy, &mut log, progress.as_mut()).await,
                "stop_workflow_run" => self.stop_workflow_run(args, &mut log).await,
                _ => Err("Unknown tool".into()),
            }
        };
        log.ok = result.is_ok();
        if let Err(e) = &result {
            log.detail = Some(e.chars().take(300).collect());
        }
        policy::record(&policy::activity_file_in(&self.data_dir), &log);
        result
    }

    /// How long to wait in all: longer when the agent app follows progress.
    fn wait(args: &Value, default: u64, followed: bool) -> u64 {
        let max = if followed { WAIT_FOLLOWED_MAX } else { workflows::WAIT_MAX };
        args.get("wait_seconds").and_then(Value::as_u64).unwrap_or(default).min(max)
    }

    async fn ask(&self, request: broker::Request, within: u64) -> Result<String, String> {
        let reply = broker::ask_within(&self.data_dir, request, Duration::from_secs(within))
            .await
            .map_err(|e| format!("Workflows run in the FilePilot app. {}", e))?;
        reply_text(reply)
    }

    /// While the run goes on and time is left: report it, then ask again.
    async fn follow(&self, mut text: String, wait: u64, started: Instant, progress: Option<&mut Progress>) -> Result<String, String> {
        let Some(progress) = progress else { return Ok(text) };
        loop {
            let (status, run) = status_of(&text);
            let left = wait.saturating_sub(started.elapsed().as_secs());
            if !going_on(&status) || left == 0 {
                return Ok(text);
            }
            progress.send(progress_line(&run));
            let Some(run_id) = run.get("run_id").and_then(Value::as_str).map(str::to_string) else { return Ok(text) };
            let round = ROUND.min(left);
            let request = broker::Request::WorkflowRun {
                client: self.client_name(),
                session: self.session.clone(),
                run_id: Some(run_id),
                workflow_id: None,
                wait_seconds: round,
            };
            text = self.ask(request, round + 45).await?;
        }
    }

    async fn list_workflows(&self, policy: &Policy) -> Result<String, String> {
        let all = workflows::load(&self.pool).await;
        let runs = workflows::load_runs(&self.pool).await;
        let usable: Vec<Value> = all
            .iter()
            .filter(|w| w.access(policy) != RunAccess::None)
            .map(|w| workflows::describe(w, policy, runs.get(&w.id).and_then(|l| l.first())))
            .collect();
        if usable.is_empty() {
            return Ok(format!(
                "No workflows are available to agents{}. The user can choose which ones in FilePilot under Settings → AI agents.",
                if all.is_empty() { " (none are saved in FilePilot yet)" } else { "" }
            ));
        }
        Ok(serde_json::to_string_pretty(&json!({ "workflows": usable })).unwrap_or_default())
    }

    async fn run_workflow(&self, args: &Value, policy: &Policy, log: &mut Activity, progress: Option<&mut Progress>) -> Result<String, String> {
        let all = workflows::load(&self.pool).await;
        let wf = workflows::find(&all, policy, arg(args, "workflow")?)?;
        let test_run = args.get("test_run").and_then(Value::as_bool).unwrap_or(false);
        log.target = Some(format!("{}{}", wf.name, if test_run { " (test run)" } else { "" }));
        let inputs = workflows::answers(wf, args.get("inputs"))?;
        let started = Instant::now();
        let wait = Self::wait(args, workflows::WAIT_DEFAULT, progress.is_some());
        // Followed: short rounds, each reported.
        let first = if progress.is_some() { ROUND.min(wait) } else { wait };
        let request = broker::Request::RunWorkflow {
            client: self.client_name(),
            session: self.session.clone(),
            run_id: workflows::new_run_id(),
            workflow_id: wf.id.clone(),
            workflow: wf.name.clone(),
            inputs,
            test_run,
            wait_seconds: first,
        };
        // The app answers after `first` even when the user has not.
        let text = self.ask(request, first + 30).await?;
        let text = self.follow(text, wait, started, progress).await?;
        let (status, run) = status_of(&text);
        log.detail = run.get("message").and_then(Value::as_str).map(str::to_string);
        if status == "failed" {
            return Err(text);
        }
        Ok(text)
    }

    async fn get_workflow_run(&self, args: &Value, policy: &Policy, log: &mut Activity, progress: Option<&mut Progress>) -> Result<String, String> {
        let run_id = opt_arg(args, "run_id").map(str::to_string);
        let workflow_id = match opt_arg(args, "workflow") {
            Some(w) => {
                let all = workflows::load(&self.pool).await;
                let wf = workflows::find(&all, policy, w)?;
                log.target = Some(wf.name.clone());
                Some(wf.id.clone())
            }
            None => None,
        };
        if run_id.is_none() && workflow_id.is_none() {
            return Err("Give run_id (from run_workflow) or workflow".into());
        }
        if let Some(id) = &run_id {
            log.target = Some(id.clone());
        }
        let started = Instant::now();
        let wait = Self::wait(args, 0, progress.is_some());
        let first = if progress.is_some() { ROUND.min(wait) } else { wait };
        let request = broker::Request::WorkflowRun {
            client: self.client_name(),
            session: self.session.clone(),
            run_id: run_id.clone(),
            workflow_id: workflow_id.clone(),
            wait_seconds: first,
        };
        // The app may wait for the user, then for the window: a little more.
        match broker::ask_within(&self.data_dir, request, Duration::from_secs(first + 45)).await {
            Ok(reply) => {
                let text = reply_text(reply)?;
                self.follow(text, wait, started, progress).await
            }
            // FilePilot is closed: finished runs are in its database.
            Err(e) if e == broker::NOT_RUNNING => {
                let runs = workflows::load_runs(&self.pool).await;
                let run = workflows::find_run(&runs, run_id.as_deref(), workflow_id.as_deref())
                    .ok_or_else(|| format!("No such run. {}", broker::NOT_RUNNING))?;
                let owner = run.get("workflowId").and_then(Value::as_str).unwrap_or_default();
                let all = workflows::load(&self.pool).await;
                if !all.iter().any(|w| w.id == owner && w.access(policy) != RunAccess::None) {
                    return Err("That run is of a workflow agents may not use".into());
                }
                Ok(serde_json::to_string_pretty(&workflows::describe_run(run)).unwrap_or_default())
            }
            Err(e) => Err(e),
        }
    }

    async fn stop_workflow_run(&self, args: &Value, log: &mut Activity) -> Result<String, String> {
        let run_id = arg(args, "run_id")?.to_string();
        log.target = Some(run_id.clone());
        let request = broker::Request::StopWorkflowRun {
            client: self.client_name(),
            session: self.session.clone(),
            run_id,
        };
        let text = self.ask(request, 60).await?;
        if let Ok(run) = serde_json::from_str::<Value>(&text) {
            log.detail = run.get("message").and_then(Value::as_str).map(str::to_string);
        }
        Ok(text)
    }
}
