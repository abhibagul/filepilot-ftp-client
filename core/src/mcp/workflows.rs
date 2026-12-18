//! Workflows for agents: the ones saved in the app, what agents may do with
//! each (Settings → AI agents → Workflows), and their runs in words.
//!
//! The app keeps workflows and their past runs in its database (mirrored
//! from the window, see src/lib/durableStorage.ts), so agents can list them
//! without the app. Runs happen in the open app, which has the engine: the
//! MCP server asks it through the broker.

use super::policy::{Policy, RunAccess};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sqlx::SqlitePool;
use std::collections::HashMap;

/// Where the app keeps them (`ui:` + the window's storage key).
pub const KEY_SAVED: &str = "ui:filepilot_workflows";
pub const KEY_RUNS: &str = "ui:filepilot_workflow_runs";

/// Log lines an agent gets with a run.
pub const LOG_LINES: usize = 40;
/// Longest wait in one call, in seconds. Many agent apps give up on a call
/// after 60 s; a call that outlives them leaves the agent without the run's
/// id, and it may start the workflow again. Longer runs are followed with
/// get_workflow_run.
pub const WAIT_MAX: u64 = 45;
pub const WAIT_DEFAULT: u64 = 30;

/// A new run's id, given to the app so the agent has it before the run starts.
pub fn new_run_id() -> String {
    format!("run-{}-{}", chrono::Utc::now().timestamp_millis(), &uuid::Uuid::new_v4().simple().to_string()[..6])
}

/// A run the user has not allowed yet, as agents read it.
pub fn waiting_run(run_id: &str, workflow: &str) -> Value {
    json!({
        "id": run_id,
        "workflowName": workflow,
        "status": "waiting",
        "message": "Waiting for the user to allow it in FilePilot",
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    pub key: String,
    #[serde(default)]
    pub label: String,
    #[serde(default, rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub default: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub trigger: Value,
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub steps: Vec<Value>,
    #[serde(default)]
    pub inputs: Option<Vec<Input>>,
    /// It may change servers marked production; without it the engine
    /// refuses those changes, for agents as for people.
    #[serde(default)]
    pub allow_production: bool,
}

impl Saved {
    pub fn access(&self, policy: &Policy) -> RunAccess {
        policy.workflow_access(&self.id, self.allow_production)
    }

    fn inputs(&self) -> &[Input] {
        self.inputs.as_deref().unwrap_or_default()
    }
}

async fn setting(pool: &SqlitePool, key: &str) -> Option<String> {
    sqlx::query_as::<_, (String,)>("SELECT value FROM app_settings WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .map(|r| r.0)
}

/// The saved workflows (none when there are none or they cannot be read).
pub async fn load(pool: &SqlitePool) -> Vec<Saved> {
    let Some(text) = setting(pool, KEY_SAVED).await else { return Vec::new() };
    // One broken entry should not hide the others.
    serde_json::from_str::<Vec<Value>>(&text)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| serde_json::from_value::<Saved>(v).ok())
        .collect()
}

/// Past runs by workflow id, newest first.
pub async fn load_runs(pool: &SqlitePool) -> HashMap<String, Vec<Value>> {
    setting(pool, KEY_RUNS)
        .await
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

/// The workflow an agent named (id, or name in any case), among those it may see.
pub fn find<'a>(list: &'a [Saved], policy: &Policy, wanted: &str) -> Result<&'a Saved, String> {
    let wanted = wanted.trim();
    let visible: Vec<&Saved> = list.iter().filter(|w| w.access(policy) != RunAccess::None).collect();
    if let Some(w) = visible.iter().find(|w| w.id == wanted) {
        return Ok(*w);
    }
    let named: Vec<&&Saved> = visible.iter().filter(|w| w.name.trim().eq_ignore_ascii_case(wanted)).collect();
    match named[..] {
        [one] => Ok(*one),
        [] => Err(format!(
            "No workflow called '{}' that agents may use. See list_workflows; the user chooses which ones in FilePilot under Settings → AI agents.",
            wanted
        )),
        _ => Err(format!("More than one workflow is called '{}'; use its id from list_workflows", wanted)),
    }
}

/// The answers for a run: the agent's, then each input's default.
pub fn answers(wf: &Saved, given: Option<&Value>) -> Result<HashMap<String, String>, String> {
    let mut out: HashMap<String, String> = wf
        .inputs()
        .iter()
        .map(|i| (i.key.clone(), i.default.clone().unwrap_or_default()))
        .collect();
    let Some(given) = given.filter(|v| !v.is_null()) else { return Ok(out) };
    let given = given.as_object().ok_or("'inputs' must be an object of input names and values")?;
    for (key, value) in given {
        if !wf.inputs().iter().any(|i| &i.key == key) {
            let known: Vec<&str> = wf.inputs().iter().map(|i| i.key.as_str()).collect();
            return Err(if known.is_empty() {
                format!("'{}' asks no questions, so it takes no inputs", wf.name)
            } else {
                format!("'{}' has no input '{}'. Its inputs: {}", wf.name, key, known.join(", "))
            });
        }
        let text = match value {
            Value::String(s) => s.clone(),
            Value::Number(_) | Value::Bool(_) => value.to_string(),
            _ => return Err(format!("Input '{}' must be text", key)),
        };
        out.insert(key.clone(), text);
    }
    Ok(out)
}

/// "When" in words, from the saved trigger.
fn trigger_text(t: &Value) -> String {
    let s = |k: &str| t.get(k).and_then(Value::as_str).unwrap_or_default();
    match s("type") {
        "schedule" => format!("on a schedule (cron \"{}\")", s("cron")),
        "event" => format!("when an event happens ({})", s("event")),
        "folder" => {
            let path = t.pointer("/folder/path").and_then(Value::as_str).unwrap_or_default();
            format!("when files appear in {}", path)
        }
        _ => "run by hand".into(),
    }
}

/// Step kinds, with the steps inside "For each" and "If".
fn step_kinds(steps: &[Value], out: &mut Vec<String>) {
    for step in steps {
        if step.get("enabled").and_then(Value::as_bool) == Some(false) {
            continue;
        }
        if let Some(kind) = step.get("kind").and_then(Value::as_str) {
            out.push(kind.to_string());
        }
        for inner in ["children", "elseChildren"] {
            if let Some(list) = step.get(inner).and_then(Value::as_array) {
                step_kinds(list, out);
            }
        }
    }
}

/// One workflow as list_workflows shows it.
pub fn describe(wf: &Saved, policy: &Policy, last_run: Option<&Value>) -> Value {
    let mut out = json!({
        "name": wf.name,
        "id": wf.id,
        "starts": trigger_text(&wf.trigger),
        "runs": match wf.access(policy) {
            RunAccess::Run => "when you ask",
            _ => "after the user allows it in FilePilot",
        },
    });
    if let Some(d) = wf.description.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        out["description"] = json!(d);
    }
    if wf.mode == "code" {
        out["steps"] = json!("a script");
    } else {
        let mut kinds = Vec::new();
        step_kinds(&wf.steps, &mut kinds);
        out["steps"] = json!(kinds);
    }
    if !wf.inputs().is_empty() {
        out["inputs"] = wf
            .inputs()
            .iter()
            .map(|i| {
                let mut v = json!({ "name": i.key, "question": if i.label.is_empty() { &i.key } else { &i.label } });
                if i.kind == "folder" {
                    v["type"] = json!("folder");
                }
                if let Some(d) = i.default.as_deref().filter(|d| !d.is_empty()) {
                    v["default"] = json!(d);
                }
                v
            })
            .collect();
    }
    if wf.allow_production {
        out["changes_production"] = json!(true);
    }
    if !wf.enabled && wf.trigger.get("type").and_then(Value::as_str).unwrap_or("manual") != "manual" {
        out["note"] = json!("Its trigger is turned off; it can still be run");
    }
    if let Some(run) = last_run {
        out["last_run"] = json!({
            "run_id": run.get("id"),
            "status": run.get("status"),
            "message": run.get("message"),
            "finished": run.get("finishedAt"),
        });
    }
    out
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_string()
    } else {
        format!("{}…", text.chars().take(max).collect::<String>())
    }
}

fn step_lines(steps: &[Value]) -> Vec<Value> {
    steps
        .iter()
        .map(|s| {
            let mut line = Map::new();
            line.insert("step".into(), s.get("title").cloned().unwrap_or(Value::Null));
            line.insert("status".into(), s.get("status").cloned().unwrap_or(Value::Null));
            if let Some(m) = s.get("message").and_then(Value::as_str).filter(|m| !m.is_empty()) {
                line.insert("message".into(), json!(cut(m, 500)));
            }
            let items = s.get("items").and_then(Value::as_array);
            // The app sends only the problems, with the count.
            let count = s.get("itemCount").and_then(Value::as_u64).or(items.map(|i| i.len() as u64)).unwrap_or(0);
            if count > 0 {
                let bad: Vec<Value> = items
                    .map(Vec::as_slice)
                    .unwrap_or_default()
                    .iter()
                    .filter(|i| matches!(i.get("status").and_then(Value::as_str), Some("failed" | "problems")))
                    .take(10)
                    .map(|i| {
                        json!(format!(
                            "{}: {}",
                            i.get("label").and_then(Value::as_str).unwrap_or("?"),
                            cut(i.get("message").and_then(Value::as_str).unwrap_or("failed"), 200)
                        ))
                    })
                    .collect();
                line.insert("items".into(), json!(count));
                if !bad.is_empty() {
                    line.insert("item_problems".into(), json!(bad));
                }
            }
            if let Some(children) = s.get("children").and_then(Value::as_array).filter(|c| !c.is_empty()) {
                line.insert("inside".into(), json!(step_lines(children)));
            }
            Value::Object(line)
        })
        .collect()
}

/// A run (as the app keeps it) as an agent reads it.
pub fn describe_run(run: &Value) -> Value {
    let status = run.get("status").and_then(Value::as_str).unwrap_or("unknown");
    let log: Vec<Value> = run
        .get("log")
        .and_then(Value::as_array)
        .map(|l| l.iter().skip(l.len().saturating_sub(LOG_LINES)).map(|x| json!(cut(x.as_str().unwrap_or(""), 300))).collect())
        .unwrap_or_default();
    let mut out = json!({
        "run_id": run.get("id"),
        "workflow": run.get("workflowName"),
        "status": status,
        "message": run.get("message"),
        "started": run.get("startedAt"),
        "started_by": run.get("trigger"),
        "steps": step_lines(run.get("steps").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default()),
        "log": log,
    });
    if run.get("testRun").and_then(Value::as_bool) == Some(true) {
        out["test_run"] = json!(true);
    }
    if let Some(f) = run.get("finishedAt").filter(|f| !f.is_null()) {
        out["finished"] = f.clone();
    }
    let id = run.get("id").and_then(Value::as_str).unwrap_or_default();
    match status {
        "running" => {
            out["note"] = json!(format!(
                "Still running. Call get_workflow_run with run_id \"{}\" and wait_seconds to wait for it to finish.",
                id
            ))
        }
        "waiting" => {
            out["note"] = json!(format!(
                "The user has not answered yet; it starts when they allow it. Call get_workflow_run with run_id \"{}\" \
                 and wait_seconds to follow it. Do not run it again meanwhile.",
                id
            ))
        }
        _ => {}
    }
    out
}

/// A finished run from the database: by run id, or a workflow's latest.
pub fn find_run<'a>(runs: &'a HashMap<String, Vec<Value>>, run_id: Option<&str>, workflow_id: Option<&str>) -> Option<&'a Value> {
    match (run_id, workflow_id) {
        (Some(id), _) => runs.values().flatten().find(|r| r.get("id").and_then(Value::as_str) == Some(id)),
        (None, Some(wf)) => runs.get(wf).and_then(|l| l.first()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy() -> Policy {
        Policy {
            enabled: true,
            default_access: super::super::policy::Access::Read,
            access: HashMap::new(),
            folders: vec![],
            roots: HashMap::new(),
            workflow_default: RunAccess::Ask,
            workflows: HashMap::new(),
        }
    }

    fn wf(id: &str, name: &str) -> Saved {
        serde_json::from_value(json!({
            "id": id, "name": name, "enabled": true, "mode": "blocks",
            "trigger": { "type": "schedule", "cron": "0 2 * * *" },
            "steps": [
                { "id": "s1", "kind": "for-each", "enabled": true, "children": [{ "id": "s2", "kind": "copy", "enabled": true }] },
                { "id": "s3", "kind": "notify", "enabled": false }
            ],
            "inputs": [{ "key": "folder", "label": "Which folder?", "type": "folder", "default": "/www" }]
        }))
        .unwrap()
    }

    #[test]
    fn finding_by_name_or_id() {
        let mut p = policy();
        let list = vec![wf("w1", "Nightly backup"), wf("w2", "Deploy"), wf("w3", "deploy")];
        assert_eq!(find(&list, &p, "nightly BACKUP").unwrap().id, "w1");
        assert_eq!(find(&list, &p, "w2").unwrap().id, "w2");
        assert!(find(&list, &p, "Deploy").unwrap_err().contains("More than one"));
        assert!(find(&list, &p, "nothing").unwrap_err().contains("list_workflows"));
        // Hidden ones cannot be found, by name or id.
        p.workflows.insert("w1".into(), RunAccess::None);
        assert!(find(&list, &p, "Nightly backup").is_err());
        assert!(find(&list, &p, "w1").is_err());
        // Hiding one of two same names makes the other one unambiguous.
        p.workflows.insert("w3".into(), RunAccess::None);
        assert_eq!(find(&list, &p, "deploy").unwrap().id, "w2");
    }

    #[test]
    fn inputs_get_defaults_and_are_checked() {
        let w = wf("w1", "Backup");
        assert_eq!(answers(&w, None).unwrap()["folder"], "/www");
        assert_eq!(answers(&w, Some(&json!({ "folder": "/srv" }))).unwrap()["folder"], "/srv");
        assert_eq!(answers(&w, Some(&json!({ "folder": 3 }))).unwrap()["folder"], "3");
        assert!(answers(&w, Some(&json!({ "other": "x" }))).unwrap_err().contains("Its inputs: folder"));
        assert!(answers(&w, Some(&json!("x"))).is_err());
    }

    #[test]
    fn described_for_agents() {
        let p = policy();
        let d = describe(&wf("w1", "Backup"), &p, None);
        assert_eq!(d["steps"], json!(["for-each", "copy"]));
        assert_eq!(d["starts"], "on a schedule (cron \"0 2 * * *\")");
        assert_eq!(d["inputs"][0]["name"], "folder");
        assert!(d["runs"].as_str().unwrap().contains("allows"));

        let run = json!({
            "id": "run-1", "workflowName": "Backup", "status": "running", "message": "Running…",
            "steps": [{ "title": "Copy", "status": "problems", "items": [
                { "label": "a.txt", "status": "ok" }, { "label": "b.txt", "status": "failed", "message": "denied" }
            ] }],
            "log": (0..100).map(|i| format!("line {}", i)).collect::<Vec<_>>()
        });
        let r = describe_run(&run);
        assert_eq!(r["log"].as_array().unwrap().len(), LOG_LINES);
        assert_eq!(r["log"][0], "line 60");
        assert_eq!(r["steps"][0]["items"], 2);
        assert_eq!(r["steps"][0]["item_problems"][0], "b.txt: denied");
        assert!(r["note"].as_str().unwrap().contains("run-1"));
    }
}
