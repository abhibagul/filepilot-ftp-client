//! The server driven the way an agent drives it (JSON-RPC lines), against a
//! throwaway database and "this computer" connections in temporary folders.

use super::Server;
use crate::db::connection_profiles::{create_profile, ConnectionProfile};
use crate::provider::Protocol;
use serde_json::{json, Value};
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

struct Env {
    base: PathBuf,
    remote: PathBuf,
    allowed: PathBuf,
    outside: PathBuf,
    log: PathBuf,
    pool: SqlitePool,
    server: Server,
    next_id: u64,
}

fn s(p: &Path) -> String {
    p.to_string_lossy().to_string()
}

fn profile(id: &str, name: &str, production: bool) -> ConnectionProfile {
    let mut options = HashMap::new();
    if production {
        options.insert("ui_production".to_string(), "true".to_string());
    }
    ConnectionProfile {
        id: id.into(),
        name: name.into(),
        protocol: Protocol::Local,
        host: String::new(),
        port: None,
        username: None,
        credential_id: None,
        options,
        folder: None,
        tags: vec![],
        created_at: None,
        updated_at: None,
    }
}

impl Env {
    async fn new() -> Self {
        let base = std::env::temp_dir().join(format!("fp-mcp-e2e-{}", uuid::Uuid::new_v4()));
        let remote = base.join("remote");
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        for d in [&remote.join("sub"), &allowed, &outside] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(remote.join("hello.txt"), "hello world").unwrap();
        std::fs::write(remote.join("sub").join("deep.txt"), "deep").unwrap();
        std::fs::write(remote.join("data.bin"), [0u8, 1, 2, 0, 3]).unwrap();
        std::fs::write(allowed.join("local.txt"), "from this computer").unwrap();
        std::fs::write(outside.join("secret.txt"), "keep out").unwrap();

        let pool = crate::db::init_db(&base.join("filepilot.db")).await.unwrap();
        create_profile(&pool, &profile("p-local", "Local files", false)).await.unwrap();
        create_profile(&pool, &profile("p-prod", "Live site", true)).await.unwrap();
        let log = super::policy::activity_file_in(&base);
        let server = Server::new_in(pool.clone(), base.clone());
        Self {
            base,
            remote,
            allowed,
            outside,
            log,
            pool,
            server,
            next_id: 1,
        }
    }

    async fn set(&self, key: &str, value: &str) {
        sqlx::query("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)")
            .bind(key)
            .bind(value)
            .execute(&self.pool)
            .await
            .unwrap();
    }

    async fn request(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        let line = json!({ "jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params }).to_string();
        let reply = self.server.handle_line(&line).await.expect("a reply");
        assert_eq!(reply["id"], json!(self.next_id));
        reply
    }

    /// Call a tool; (failed, text).
    async fn call(&mut self, tool: &str, args: Value) -> (bool, String) {
        let reply = self.request("tools/call", json!({ "name": tool, "arguments": args })).await;
        let result = &reply["result"];
        let text = result["content"][0]["text"].as_str().unwrap_or_default().to_string();
        (result["isError"].as_bool().unwrap_or(false), text)
    }
}

impl Drop for Env {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

#[tokio::test]
async fn agent_session() {
    let mut env = Env::new().await;

    // Handshake.
    let init = env
        .request(
            "initialize",
            json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test-agent", "version": "1.0" } }),
        )
        .await;
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(init["result"]["serverInfo"]["name"], "filepilot");
    assert!(init["result"]["capabilities"]["tools"].is_object());
    // Notifications get no reply; unknown versions get ours.
    assert!(env.server.handle_line(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).await.is_none());
    let other = env.request("initialize", json!({ "protocolVersion": "1999-01-01" })).await;
    assert_eq!(other["result"]["protocolVersion"], super::PROTOCOL_VERSIONS[0]);
    assert_eq!(env.request("ping", json!({})).await["result"], json!({}));

    let tools = env.request("tools/list", json!({})).await;
    let names: Vec<&str> = tools["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert!(names.contains(&"list_connections") && names.contains(&"delete"));
    let delete = tools["result"]["tools"].as_array().unwrap().iter().find(|t| t["name"] == "delete").unwrap();
    assert_eq!(delete["annotations"]["destructiveHint"], true);

    // Errors at the protocol level.
    let unknown = env.request("tools/call", json!({ "name": "format_disk", "arguments": {} })).await;
    assert_eq!(unknown["error"]["code"], -32602);
    assert_eq!(env.request("no/such", json!({})).await["error"]["code"], -32601);
    let bad = env.server.handle_line("{not json").await.unwrap();
    assert_eq!(bad["error"]["code"], -32700);

    // Off until turned on in the app.
    let (failed, text) = env.call("list_connections", json!({})).await;
    assert!(failed && text.contains("turned off"), "{}", text);
    env.set("mcp_enabled", "true").await;

    // Default: everything read-only.
    let (failed, text) = env.call("list_connections", json!({})).await;
    assert!(!failed, "{}", text);
    assert!(text.contains("Local files") && text.contains("read only") && text.contains("\"production\": true"), "{}", text);
    assert!(!text.contains("password"));

    let remote = s(&env.remote);
    let (failed, text) = env.call("list_directory", json!({ "connection": "local files", "path": remote })).await;
    assert!(!failed, "{}", text);
    assert!(text.contains("hello.txt") && text.contains("sub/") && text.contains("(3 items)"), "{}", text);

    let hello = s(&env.remote.join("hello.txt"));
    let (failed, text) = env.call("read_text_file", json!({ "connection": "Local files", "path": hello })).await;
    assert!(!failed && text == "hello world", "{}", text);
    let (_, text) = env.call("read_text_file", json!({ "connection": "Local files", "path": hello, "max_bytes": 5 })).await;
    assert!(text.starts_with("hello\n") && text.contains("Only the first 5 B"), "{}", text);
    let (failed, text) = env
        .call("read_text_file", json!({ "connection": "Local files", "path": s(&env.remote.join("data.bin")) }))
        .await;
    assert!(failed && text.contains("binary"), "{}", text);

    let (failed, text) = env.call("get_info", json!({ "connection": "p-local", "path": hello })).await;
    assert!(!failed && text.contains("\"size_bytes\": 11"), "{}", text);

    let (failed, text) = env.call("find_files", json!({ "connection": "Local files", "path": remote, "pattern": "*.TXT" })).await;
    assert!(!failed && text.contains("hello.txt") && text.contains("deep.txt") && text.starts_with("2 matches"), "{}", text);

    // Downloads only into allowed folders.
    let (failed, text) = env
        .call("download", json!({ "connection": "Local files", "remote_path": hello, "local_path": s(&env.allowed) }))
        .await;
    assert!(failed && text.contains("No local folders are allowed"), "{}", text);
    env.set("mcp_folders", &json!([s(&env.allowed)]).to_string()).await;
    let (failed, text) = env
        .call("download", json!({ "connection": "Local files", "remote_path": hello, "local_path": s(&env.allowed) }))
        .await;
    assert!(!failed, "{}", text);
    assert_eq!(std::fs::read_to_string(env.allowed.join("hello.txt")).unwrap(), "hello world");
    let (failed, _) = env
        .call("download", json!({ "connection": "Local files", "remote_path": hello, "local_path": s(&env.outside.join("x.txt")) }))
        .await;
    assert!(failed);
    let sneaky = format!("{}/../outside/x.txt", s(&env.allowed));
    let (failed, _) = env.call("download", json!({ "connection": "Local files", "remote_path": hello, "local_path": sneaky })).await;
    assert!(failed);
    let (failed, _) = env.call("download", json!({ "connection": "Local files", "remote_path": s(&env.remote.join("sub")), "local_path": s(&env.allowed) })).await;
    assert!(!failed);
    assert!(env.allowed.join("sub").join("deep.txt").is_file());

    // Read only: no changes.
    let new_file = s(&env.remote.join("new.txt"));
    let (failed, text) = env.call("write_text_file", json!({ "connection": "Local files", "path": new_file, "content": "hi" })).await;
    assert!(failed && text.contains("may only read"), "{}", text);
    assert!(!env.remote.join("new.txt").exists());

    // Read & write on one connection; production stays read-only.
    env.set("mcp_access", &json!({ "p-local": "write", "p-prod": "write" }).to_string()).await;
    let (failed, text) = env.call("write_text_file", json!({ "connection": "Local files", "path": new_file, "content": "hi ✓" })).await;
    assert!(!failed, "{}", text);
    assert_eq!(std::fs::read_to_string(env.remote.join("new.txt")).unwrap(), "hi ✓");
    let (failed, text) = env.call("write_text_file", json!({ "connection": "Live site", "path": new_file, "content": "x" })).await;
    assert!(failed && text.contains("production"), "{}", text);

    let up = s(&env.remote.join("up"));
    let (failed, text) = env.call("create_folder", json!({ "connection": "Local files", "path": up })).await;
    assert!(!failed, "{}", text);
    let (failed, text) = env
        .call("upload", json!({ "connection": "Local files", "local_path": s(&env.allowed.join("local.txt")), "remote_path": up }))
        .await;
    assert!(!failed, "{}", text);
    assert!(env.remote.join("up").join("local.txt").is_file());
    let (failed, _) = env
        .call("upload", json!({ "connection": "Local files", "local_path": s(&env.outside.join("secret.txt")), "remote_path": up }))
        .await;
    assert!(failed);
    assert!(!env.remote.join("up").join("secret.txt").exists());

    let renamed = s(&env.remote.join("renamed.txt"));
    let (failed, _) = env.call("rename", json!({ "connection": "Local files", "from": new_file, "to": renamed })).await;
    assert!(!failed);
    assert!(env.remote.join("renamed.txt").is_file());

    let (failed, _) = env.call("delete", json!({ "connection": "Local files", "path": renamed })).await;
    assert!(!failed);
    assert!(!env.remote.join("renamed.txt").exists());
    let sub = s(&env.remote.join("sub"));
    let (failed, _) = env.call("delete", json!({ "connection": "Local files", "path": sub })).await;
    assert!(failed);
    assert!(env.remote.join("sub").is_dir());
    let (failed, text) = env.call("delete", json!({ "connection": "Local files", "path": sub, "recursive": true })).await;
    assert!(!failed, "{}", text);
    assert!(!env.remote.join("sub").exists());

    // No access: hidden and refused.
    env.set("mcp_access", &json!({ "p-local": "none" }).to_string()).await;
    let (_, text) = env.call("list_connections", json!({})).await;
    assert!(!text.contains("Local files") && text.contains("Live site"), "{}", text);
    let (failed, text) = env.call("list_directory", json!({ "connection": "Local files", "path": remote })).await;
    assert!(failed && text.contains("may not use"), "{}", text);
    let (failed, text) = env.call("list_directory", json!({ "connection": "Nope", "path": remote })).await;
    assert!(failed && text.contains("No saved connection"), "{}", text);

    // Everything was recorded, including what was refused.
    let log = std::fs::read_to_string(&env.log).unwrap();
    let lines: Vec<Value> = log.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert!(lines.len() > 20);
    assert!(lines.iter().all(|l| l["client"] == "test-agent 1.0"));
    assert!(lines.iter().any(|l| l["tool"] == "delete" && l["ok"] == true));
    assert!(lines.iter().any(|l| l["tool"] == "write_text_file" && l["ok"] == false && l["connection"] == "Live site"));
}

/// The id of the newest logged change.
fn last_change(env: &Env) -> (String, Value) {
    let log = std::fs::read_to_string(&env.log).unwrap();
    let last: Value = serde_json::from_str(log.lines().last().unwrap()).unwrap();
    (last["id"].as_str().expect("an id").to_string(), last)
}

async fn undo(env: &mut Env, id: &str) {
    let entry = super::policy::find_in(&env.base, id).unwrap();
    let remote = crate::provider::local::LocalProvider::new();
    super::undo::run(&remote, entry.undo.as_ref().unwrap(), &env.base, id).await.unwrap();
}

#[tokio::test]
async fn folder_limit_and_undo() {
    let mut env = Env::new().await;
    env.set("mcp_enabled", "true").await;
    env.set("mcp_access", &json!({ "p-local": "write" }).to_string()).await;
    let sub = s(&env.remote.join("sub"));
    env.set("mcp_roots", &json!({ "p-local": sub }).to_string()).await;

    // Kept inside the folder; relative paths start there.
    let (failed, text) = env.call("list_directory", json!({ "connection": "Local files" })).await;
    assert!(!failed && text.contains("deep.txt"), "{}", text);
    let (failed, text) = env.call("read_text_file", json!({ "connection": "Local files", "path": "deep.txt" })).await;
    assert!(!failed && text == "deep", "{}", text);
    let hello = s(&env.remote.join("hello.txt"));
    let (failed, text) = env.call("read_text_file", json!({ "connection": "Local files", "path": hello })).await;
    assert!(failed && text.contains("outside the folder"), "{}", text);
    let (failed, _) = env.call("read_text_file", json!({ "connection": "Local files", "path": "../hello.txt" })).await;
    assert!(failed);
    let (failed, text) = env.call("delete", json!({ "connection": "Local files", "path": sub, "recursive": true })).await;
    assert!(failed && text.contains("not allowed"), "{}", text);
    let (_, text) = env.call("list_connections", json!({})).await;
    assert!(text.contains("\"folder\""), "{}", text);

    // Undo an overwrite.
    let deep = env.remote.join("sub").join("deep.txt");
    let (failed, _) = env.call("write_text_file", json!({ "connection": "Local files", "path": "deep.txt", "content": "changed" })).await;
    assert!(!failed);
    assert_eq!(std::fs::read_to_string(&deep).unwrap(), "changed");
    let (id, entry) = last_change(&env);
    assert_eq!(entry["undo"]["kind"], "restore");
    undo(&mut env, &id).await;
    assert_eq!(std::fs::read_to_string(&deep).unwrap(), "deep");
    assert!(super::policy::recent_in(&env.base, 1)[0].undone);
    let again = super::undo::run(
        &crate::provider::local::LocalProvider::new(),
        super::policy::find_in(&env.base, &id).unwrap().undo.as_ref().unwrap(),
        &env.base,
        &id,
    )
    .await;
    assert!(again.is_err());

    // Undo a new file.
    let (failed, _) = env.call("write_text_file", json!({ "connection": "Local files", "path": "new.txt", "content": "x" })).await;
    assert!(!failed);
    let (id, _) = last_change(&env);
    undo(&mut env, &id).await;
    assert!(!env.remote.join("sub").join("new.txt").exists());

    // Undo a delete, and a rename that replaced a file.
    let (failed, _) = env.call("delete", json!({ "connection": "Local files", "path": "deep.txt" })).await;
    assert!(!failed);
    assert!(!deep.exists());
    let (id, _) = last_change(&env);
    undo(&mut env, &id).await;
    assert_eq!(std::fs::read_to_string(&deep).unwrap(), "deep");

    std::fs::write(env.remote.join("sub").join("other.txt"), "other").unwrap();
    let (failed, text) = env.call("rename", json!({ "connection": "Local files", "from": "other.txt", "to": "deep.txt" })).await;
    assert!(!failed, "{}", text);
    assert_eq!(std::fs::read_to_string(&deep).unwrap(), "other");
    let (id, _) = last_change(&env);
    undo(&mut env, &id).await;
    assert_eq!(std::fs::read_to_string(&deep).unwrap(), "deep");
    assert_eq!(std::fs::read_to_string(env.remote.join("sub").join("other.txt")).unwrap(), "other");

    // Undo a folder delete: it comes back with its files.
    let (failed, _) = env.call("create_folder", json!({ "connection": "Local files", "path": "box/inner" })).await;
    assert!(!failed);
    std::fs::write(env.remote.join("sub").join("box").join("inner").join("f.txt"), "f").unwrap();
    let (failed, _) = env.call("delete", json!({ "connection": "Local files", "path": "box", "recursive": true })).await;
    assert!(!failed);
    let (id, _) = last_change(&env);
    undo(&mut env, &id).await;
    assert!(env.remote.join("sub").join("box").join("inner").join("f.txt").is_file());

    // A failed change keeps no copy and offers no undo.
    let (failed, _) = env.call("rename", json!({ "connection": "Local files", "from": "missing.txt", "to": "x.txt" })).await;
    assert!(failed);
    let log = std::fs::read_to_string(&env.log).unwrap();
    let last: Value = serde_json::from_str(log.lines().last().unwrap()).unwrap();
    assert!(last["undo"].is_null());
    let id = last["id"].as_str().unwrap();
    assert!(!super::undo::undo_root(&env.base).join(id).exists());
}

/// A stand-in for the open app: answers every request with `answer`.
async fn fake_app(base: &Path, answer: super::broker::Reply) -> tokio::task::JoinHandle<Vec<super::broker::Request>> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let info = super::broker::BrokerInfo { port: listener.local_addr().unwrap().port(), token: "secret-token".into(), pid: 1 };
    std::fs::write(super::broker::info_file(base), serde_json::to_string(&info).unwrap()).unwrap();
    tokio::spawn(async move {
        let mut seen = Vec::new();
        while let Ok(Ok((stream, _))) = tokio::time::timeout(std::time::Duration::from_secs(2), listener.accept()).await {
            let (r, mut w) = stream.into_split();
            let mut line = String::new();
            BufReader::new(r).read_line(&mut line).await.unwrap();
            let env: super::broker::Envelope = serde_json::from_str(&line).unwrap();
            assert_eq!(env.token, "secret-token");
            seen.push(env.request);
            let mut reply = serde_json::to_string(&answer).unwrap();
            reply.push('\n');
            w.write_all(reply.as_bytes()).await.unwrap();
        }
        seen
    })
}

#[tokio::test]
async fn ask_me_waits_for_the_app() {
    let mut env = Env::new().await;
    env.set("mcp_enabled", "true").await;
    env.set("mcp_access", &json!({ "p-local": "ask" }).to_string()).await;
    let target = s(&env.remote.join("asked.txt"));

    // App not open: refused, with a hint.
    let (failed, text) = env.call("write_text_file", json!({ "connection": "Local files", "path": target, "content": "x" })).await;
    assert!(failed && text.contains("not open"), "{}", text);
    // Reading needs no approval.
    let (failed, _) = env.call("list_directory", json!({ "connection": "Local files", "path": s(&env.remote) })).await;
    assert!(!failed);

    // The user says no.
    let app = fake_app(&env.base, super::broker::Reply::deny("The user did not allow this change")).await;
    let (failed, text) = env.call("write_text_file", json!({ "connection": "Local files", "path": target, "content": "x" })).await;
    assert!(failed && text.contains("did not allow"), "{}", text);
    assert!(!env.remote.join("asked.txt").exists());
    let seen = app.await.unwrap();
    match &seen[..] {
        [super::broker::Request::Approve { tool, connection, client, .. }] => {
            assert_eq!(tool, "write_text_file");
            assert_eq!(connection, "Local files");
            assert_eq!(client, "unknown agent");
        }
        other => panic!("unexpected requests: {:?}", other),
    }

    // The user says yes.
    let app = fake_app(&env.base, super::broker::Reply::allow(None)).await;
    let (failed, text) = env.call("write_text_file", json!({ "connection": "Local files", "path": target, "content": "x" })).await;
    assert!(!failed, "{}", text);
    assert!(env.remote.join("asked.txt").is_file());
    app.abort();
}

#[tokio::test]
async fn workflows_for_agents() {
    let mut env = Env::new().await;
    env.set("mcp_enabled", "true").await;
    let saved = json!([
        {
            "id": "wf-backup", "name": "Nightly backup", "enabled": true, "mode": "blocks",
            "trigger": { "type": "schedule", "cron": "0 2 * * *" },
            "steps": [{ "id": "s1", "kind": "zip", "enabled": true, "params": {}, "onError": "stop" }],
            "inputs": [{ "key": "folder", "label": "Which folder?", "type": "folder", "default": "/www" }]
        },
        {
            "id": "wf-deploy", "name": "Deploy", "enabled": true, "mode": "blocks", "allowProduction": true,
            "trigger": { "type": "manual" }, "steps": []
        },
        { "id": "wf-secret", "name": "Private", "enabled": true, "mode": "code", "trigger": { "type": "manual" }, "steps": [] }
    ]);
    env.set("ui:filepilot_workflows", &saved.to_string()).await;
    env.set("mcp_workflows", &json!({ "wf-secret": "none", "wf-deploy": "run" }).to_string()).await;
    let finished = json!({
        "id": "run-old", "workflowId": "wf-backup", "workflowName": "Nightly backup", "status": "success",
        "message": "Finished", "trigger": "Every day at 02:00", "testRun": false,
        "startedAt": "2026-12-17T02:00:00Z", "finishedAt": "2026-12-17T02:00:09Z", "steps": [], "log": ["[02:00:09] Finished"]
    });
    env.set("ui:filepilot_workflow_runs", &json!({ "wf-backup": [finished] }).to_string()).await;

    // Listed: hidden ones are not; production ones always need approval.
    let (failed, text) = env.call("list_workflows", json!({})).await;
    assert!(!failed, "{}", text);
    let list: Value = serde_json::from_str(&text).unwrap();
    let names: Vec<&str> = list["workflows"].as_array().unwrap().iter().map(|w| w["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Nightly backup", "Deploy"]);
    assert_eq!(list["workflows"][0]["last_run"]["status"], "success");
    assert_eq!(list["workflows"][1]["changes_production"], true);
    assert!(list["workflows"][1]["runs"].as_str().unwrap().contains("allows"), "{}", text);

    // Hidden or unknown: refused before asking the app.
    let (failed, text) = env.call("run_workflow", json!({ "workflow": "Private" })).await;
    assert!(failed && text.contains("list_workflows"), "{}", text);
    let (failed, text) = env.call("run_workflow", json!({ "workflow": "Nightly backup", "inputs": { "nope": "x" } })).await;
    assert!(failed && text.contains("Its inputs: folder"), "{}", text);

    // App not open: runs need it, past runs do not.
    let (failed, text) = env.call("run_workflow", json!({ "workflow": "nightly backup" })).await;
    assert!(failed && text.contains("not open"), "{}", text);
    let (failed, text) = env.call("get_workflow_run", json!({ "workflow": "Nightly backup" })).await;
    assert!(!failed && text.contains("run-old"), "{}", text);
    let (failed, _) = env.call("get_workflow_run", json!({})).await;
    assert!(failed);

    // The app runs it, with the defaults filled in.
    let run = json!({ "run_id": "run-new", "status": "success", "message": "Test run finished" });
    let app = fake_app(&env.base, super::broker::Reply::allow(Some(run.to_string()))).await;
    let (failed, text) = env
        .call("run_workflow", json!({ "workflow": "Nightly backup", "test_run": true, "wait_seconds": 5 }))
        .await;
    assert!(!failed && text.contains("run-new"), "{}", text);
    let seen = app.await.unwrap();
    match &seen[..] {
        [super::broker::Request::RunWorkflow { run_id, workflow_id, inputs, test_run, wait_seconds, .. }] => {
            assert!(run_id.starts_with("run-"), "{}", run_id);
            assert_eq!(workflow_id, "wf-backup");
            assert_eq!(inputs["folder"], "/www");
            assert!(*test_run);
            assert_eq!(*wait_seconds, 5);
        }
        other => panic!("unexpected requests: {:?}", other),
    }

    // Waits are capped, so agent apps that give up after 60 s get an answer.
    let app = fake_app(&env.base, super::broker::Reply::allow(Some(run.to_string()))).await;
    env.call("run_workflow", json!({ "workflow": "Deploy", "wait_seconds": 600 })).await;
    match &app.await.unwrap()[..] {
        [super::broker::Request::RunWorkflow { wait_seconds, .. }] => assert_eq!(*wait_seconds, super::workflows::WAIT_MAX),
        other => panic!("unexpected requests: {:?}", other),
    }

    // Not answered yet: the agent gets the run's id to follow it.
    let waiting = super::workflows::describe_run(&super::workflows::waiting_run("run-w", "Deploy"));
    let app = fake_app(&env.base, super::broker::Reply::allow(Some(waiting.to_string()))).await;
    let (failed, text) = env.call("run_workflow", json!({ "workflow": "Deploy" })).await;
    assert!(!failed && text.contains("run-w") && text.contains("Do not run it again"), "{}", text);
    app.abort();

    // Stopping goes to the app, for this agent session.
    let app = fake_app(&env.base, super::broker::Reply::allow(Some(json!({ "run_id": "run-w", "status": "stopped" }).to_string()))).await;
    let (failed, text) = env.call("stop_workflow_run", json!({ "run_id": "run-w" })).await;
    assert!(!failed && text.contains("stopped"), "{}", text);
    match &app.await.unwrap()[..] {
        [super::broker::Request::StopWorkflowRun { run_id, .. }] => assert_eq!(run_id, "run-w"),
        other => panic!("unexpected requests: {:?}", other),
    }

    // The user says no.
    let app = fake_app(&env.base, super::broker::Reply::deny("The user did not allow this run")).await;
    let (failed, text) = env.call("run_workflow", json!({ "workflow": "Deploy" })).await;
    assert!(failed && text.contains("did not allow"), "{}", text);
    app.abort();

    // Every call is in the activity log.
    let activity = std::fs::read_to_string(&env.log).unwrap();
    assert!(activity.contains("\"tool\":\"run_workflow\""));
    assert!(activity.contains("Nightly backup (test run)"));
}

/// A stand-in for the open app answering each request with the next reply.
async fn fake_app_seq(base: &Path, answers: Vec<super::broker::Reply>) -> tokio::task::JoinHandle<Vec<super::broker::Request>> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let info = super::broker::BrokerInfo { port: listener.local_addr().unwrap().port(), token: "secret-token".into(), pid: 1 };
    std::fs::write(super::broker::info_file(base), serde_json::to_string(&info).unwrap()).unwrap();
    tokio::spawn(async move {
        let mut seen = Vec::new();
        for answer in answers {
            let Ok(Ok((stream, _))) = tokio::time::timeout(std::time::Duration::from_secs(5), listener.accept()).await else { break };
            let (r, mut w) = stream.into_split();
            let mut line = String::new();
            BufReader::new(r).read_line(&mut line).await.unwrap();
            let env: super::broker::Envelope = serde_json::from_str(&line).unwrap();
            seen.push(env.request);
            let mut reply = serde_json::to_string(&answer).unwrap();
            reply.push('\n');
            w.write_all(reply.as_bytes()).await.unwrap();
        }
        seen
    })
}

#[tokio::test]
async fn long_waits_report_progress() {
    let mut env = Env::new().await;
    env.set("mcp_enabled", "true").await;
    let saved = json!([{ "id": "wf-1", "name": "Backup", "enabled": true, "mode": "blocks", "trigger": { "type": "manual" }, "steps": [] }]);
    env.set("ui:filepilot_workflows", &saved.to_string()).await;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    env.server.notify_to(tx);
    let run = |status: &str, steps: usize| {
        let steps: Vec<Value> = (1..=steps).map(|i| json!({ "step": format!("Step {}", i), "status": "ok" })).collect();
        super::broker::Reply::allow(Some(json!({ "run_id": "run-r", "status": status, "message": "Running…", "steps": steps }).to_string()))
    };
    let app = fake_app_seq(&env.base, vec![run("running", 1), run("running", 2), run("success", 3)]).await;

    // The agent app follows progress: it may wait long, in rounds.
    let reply = env
        .request(
            "tools/call",
            json!({ "name": "run_workflow", "arguments": { "workflow": "Backup", "wait_seconds": 300 }, "_meta": { "progressToken": "tok-1" } }),
        )
        .await;
    let text = reply["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("\"success\""), "{}", text);

    let mut notes = Vec::new();
    while let Ok(n) = rx.try_recv() {
        notes.push(n);
    }
    assert_eq!(notes.len(), 2, "{:?}", notes);
    assert_eq!(notes[0]["method"], "notifications/progress");
    assert_eq!(notes[0]["params"]["progressToken"], "tok-1");
    assert_eq!(notes[1]["params"]["progress"], 2);
    assert!(notes[1]["params"]["message"].as_str().unwrap().contains("2 steps so far, last: Step 2"), "{:?}", notes[1]);

    match &app.await.unwrap()[..] {
        [super::broker::Request::RunWorkflow { wait_seconds: 10, .. }, super::broker::Request::WorkflowRun { run_id: Some(a), wait_seconds: 10, .. }, super::broker::Request::WorkflowRun { run_id: Some(b), .. }] => {
            assert_eq!((a.as_str(), b.as_str()), ("run-r", "run-r"));
        }
        other => panic!("unexpected requests: {:?}", other),
    }

    // Without a progress token, a call never waits more than 45 s.
    let app = fake_app_seq(&env.base, vec![run("running", 1)]).await;
    env.call("run_workflow", json!({ "workflow": "Backup", "wait_seconds": 300 })).await;
    match &app.await.unwrap()[..] {
        [super::broker::Request::RunWorkflow { wait_seconds, .. }] => assert_eq!(*wait_seconds, super::workflows::WAIT_MAX),
        other => panic!("unexpected requests: {:?}", other),
    }
    assert!(rx.try_recv().is_err(), "no progress without a token");
}
