//! MongoDB for plugins ("database" permission), with the official driver.
//! A plugin opens a deployment (a mongodb:// or mongodb+srv:// address, or a
//! host), directly or through a saved SSH connection (port forwarding, a
//! direct connection to the server the SSH server sees), and reads and
//! changes documents. Exports, imports, backups and restores are written and
//! read here, to files the user picked, never by the plugin.
//!
//! As for SQL databases (commands/database), the frontend checks what a
//! plugin may open and passes the plugin's id as `owner`: a deployment a
//! plugin opened is used by that plugin only. Documents go both ways as
//! extended JSON: canonical out (every type kept: Int32, Int64, Double,
//! Decimal128, ObjectId, Date…), canonical or relaxed in.

pub mod files;
#[cfg(test)]
mod tests;

use crate::commands::database::{open_tunnel, Tunnel};
use crate::commands::ssh::SshCredentials;
use crate::AppState;
use futures::TryStreamExt;
use mongodb::bson::{doc, Bson, Document};
use mongodb::options::{ClientOptions, ServerAddress, Tls, TlsOptions};
use mongodb::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tauri::State;
use tracing::info;

/// What to open, as the frontend passes it (password already looked up).
#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct MongoSpec {
    /// mongodb:// or mongodb+srv:// (Atlas).
    pub uri: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub user: Option<String>,
    pub password: Option<String>,
    /// The database the user is defined in (default: admin).
    pub auth_source: Option<String>,
    /// off | on | insecure (no certificate check); the address decides when not given.
    pub tls: Option<String>,
    pub read_only: Option<bool>,
}

impl std::fmt::Debug for MongoSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MongoSpec")
            .field("uri", &self.uri.as_deref().map(hide_password))
            .field("host", &self.host)
            .field("port", &self.port)
            .field("user", &self.user)
            .field("password", &self.password.as_ref().map(|_| "…"))
            .field("tls", &self.tls)
            .finish()
    }
}

/// A connection string with its password left out (for logs and messages).
pub fn hide_password(uri: &str) -> String {
    let Some(scheme_end) = uri.find("://") else { return uri.to_string() };
    let rest = &uri[scheme_end + 3..];
    let host_start = rest.find('/').unwrap_or(rest.len());
    let auth_end = rest[..host_start].rfind('@');
    match auth_end {
        Some(at) => {
            let userinfo = &rest[..at];
            let user = userinfo.split(':').next().unwrap_or("");
            format!("{}{}:…@{}", &uri[..scheme_end + 3], user, &rest[at + 1..])
        }
        None => uri.to_string(),
    }
}

/// The driver's error in words people act on.
pub fn explain(e: &mongodb::error::Error) -> String {
    let text = e.to_string();
    let low = text.to_ascii_lowercase();
    if low.contains("authentication failed") || low.contains("auth error") || low.contains("scram failure") {
        "MongoDB did not accept the user name or password (authentication failed). Check them, and the database the user is defined in (authSource, often admin).".into()
    } else if low.contains("server selection timeout") || low.contains("no available servers") {
        if low.contains("ssl") || low.contains("tls") || low.contains("certificate") {
            format!("Could not connect securely (TLS): {}", text)
        } else {
            "Could not reach the MongoDB server. Check the address and port; for Atlas, that this computer's address is on the project's IP access list; for a server that listens only on 127.0.0.1, connect through its SSH connection.".into()
        }
    } else if low.contains("not authorized") || low.contains("unauthorized") {
        format!("This user may not do that: {}", text)
    } else if low.contains("dns") || low.contains("srv") {
        format!("Could not look up the cluster's address (mongodb+srv): {}", text)
    } else {
        text
    }
}

/// The client options for `spec`; through a tunnel (`tunnel_port`) a direct
/// connection to 127.0.0.1:<port> (the servers' own names are not reachable from here).
pub async fn client_options(spec: &MongoSpec, tunnel_port: Option<u16>) -> Result<ClientOptions, String> {
    let uri = spec.uri.as_deref().map(str::trim).filter(|u| !u.is_empty());
    let mut o = match uri {
        Some(u) => {
            if !(u.starts_with("mongodb://") || u.starts_with("mongodb+srv://")) {
                return Err("Give a mongodb:// or mongodb+srv:// address".into());
            }
            if tunnel_port.is_some() && u.starts_with("mongodb+srv://") {
                return Err("A mongodb+srv:// address (Atlas) is reached directly, not through an SSH server".into());
            }
            ClientOptions::parse(u).await.map_err(|e| explain(&e))?
        }
        None => {
            let host = spec.host.as_deref().map(str::trim).filter(|h| !h.is_empty()).unwrap_or("127.0.0.1");
            let mut o = ClientOptions::default();
            o.hosts = vec![address(host, spec.port.unwrap_or(27017))?];
            o
        }
    };
    if let Some(user) = spec.user.as_deref().filter(|u| !u.is_empty()) {
        let mut c = o.credential.take().unwrap_or_default();
        c.username = Some(user.to_string());
        o.credential = Some(c);
    }
    if let Some(pw) = spec.password.as_deref().filter(|p| !p.is_empty()) {
        let mut c = o.credential.take().unwrap_or_default();
        c.password = Some(pw.to_string());
        o.credential = Some(c);
    }
    if let Some(src) = spec.auth_source.as_deref().filter(|s| !s.is_empty()) {
        if let Some(c) = o.credential.as_mut() {
            c.source = Some(src.to_string());
        }
    }
    // A password with no user name: nothing to sign in with.
    if o.credential.as_ref().is_some_and(|c| c.username.is_none() && c.mechanism.is_none()) {
        o.credential = None;
    }
    match spec.tls.as_deref() {
        Some("off") => o.tls = Some(Tls::Disabled),
        Some("on") => o.tls = Some(Tls::Enabled(TlsOptions::default())),
        Some("insecure") => {
            let mut t = TlsOptions::default();
            t.allow_invalid_certificates = Some(true);
            o.tls = Some(Tls::Enabled(t));
        }
        _ => {}
    }
    if let Some(port) = tunnel_port {
        o.hosts = vec![address("127.0.0.1", port)?];
        o.direct_connection = Some(true);
        o.repl_set_name = None;
        // The certificate names the server, not 127.0.0.1; SSH already carries and checks the way there.
        if let Some(Tls::Enabled(t)) = o.tls.as_mut() {
            t.allow_invalid_certificates = Some(true);
        }
    }
    o.app_name = Some("FilePilot".into());
    o.connect_timeout = Some(Duration::from_secs(15));
    o.server_selection_timeout = Some(Duration::from_secs(20));
    Ok(o)
}

fn address(host: &str, port: u16) -> Result<ServerAddress, String> {
    let h = if host.contains(':') && !host.starts_with('[') { format!("[{}]", host) } else { host.to_string() };
    ServerAddress::parse(format!("{}:{}", h, port)).map_err(|e| format!("Not a server address ({}): {}", host, e))
}

/// Where a connection string leads (its first host), to forward to through SSH.
pub async fn first_host(spec: &MongoSpec) -> Result<(String, u16), String> {
    let o = client_options(spec, None).await?;
    match o.hosts.first() {
        Some(ServerAddress::Tcp { host, port, .. }) => Ok((host.clone(), port.unwrap_or(27017))),
        _ => Err("The address has no host to reach through the SSH server".into()),
    }
}

/// An open deployment.
struct Open {
    owner: String,
    client: Client,
    read_only: bool,
    /// The database the address names (a user may only see that one).
    default_db: Option<String>,
    /// Set by Stop: exports, imports, backups and copies end at the next document.
    stop: AtomicBool,
    /// Ends the port forwarding when the deployment is closed.
    tunnel: std::sync::Mutex<Option<Tunnel>>,
}

fn opened() -> &'static std::sync::Mutex<HashMap<String, Arc<Open>>> {
    static OPENED: OnceLock<std::sync::Mutex<HashMap<String, Arc<Open>>>> = OnceLock::new();
    OPENED.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

fn get(owner: &str, handle: &str) -> Result<Arc<Open>, String> {
    let map = opened().lock().map_err(|_| "busy".to_string())?;
    match map.get(handle) {
        Some(o) if o.owner == owner => Ok(o.clone()),
        _ => Err("That MongoDB connection is not open (open it again)".into()),
    }
}

/// Canonical extended JSON of a value (every type kept).
pub fn out(b: Bson) -> Value {
    b.into_canonical_extjson()
}

pub fn out_doc(d: Document) -> Value {
    out(Bson::Document(d))
}

/// A document from extended JSON (canonical or relaxed); `what` names it in errors.
pub fn to_doc(v: Value, what: &str) -> Result<Document, String> {
    match Bson::try_from(v) {
        Ok(Bson::Document(d)) => Ok(d),
        Ok(_) => Err(format!("{} must be an object {{ … }}", what)),
        Err(e) => Err(format!("{} is not valid extended JSON: {}", what, e)),
    }
}

fn opt_doc(v: Option<Value>, what: &str) -> Result<Document, String> {
    match v {
        None | Some(Value::Null) => Ok(Document::new()),
        Some(v) => to_doc(v, what),
    }
}

fn pipeline(v: Vec<Value>) -> Result<Vec<Document>, String> {
    v.into_iter().enumerate().map(|(i, s)| to_doc(s, &format!("Stage {}", i + 1))).collect()
}

/// A pipeline that writes ($out, $merge): refused on a read-only connection.
pub fn writes(stages: &[Document]) -> bool {
    stages.iter().any(|s| s.contains_key("$out") || s.contains_key("$merge"))
}

/// Commands a read-only connection may run (lower case).
const READ_COMMANDS: &[&str] = &[
    "ping", "buildinfo", "hello", "ismaster", "serverstatus", "dbstats", "collstats", "datasize", "listindexes", "listcollections", "listdatabases", "count", "distinct",
    "find", "aggregate", "explain", "connectionstatus", "hostinfo", "getparameter", "currentop", "top", "getlog", "replsetgetstatus", "usersinfo", "rolesinfo", "features",
];

/// Never from a plugin, whatever the connection.
const REFUSED_COMMANDS: &[&str] = &["shutdown", "fsync", "fsyncunlock", "setfeaturecompatibilityversion", "replsetreconfig", "replsetstepdown", "logrotate"];

/// May `cmd` run? (read-only connections: only reading commands; never shutting the server down).
pub fn command_allowed(cmd: &Document, read_only: bool) -> Result<(), String> {
    let name = cmd.keys().next().map(|k| k.to_ascii_lowercase()).ok_or("An empty command")?;
    if REFUSED_COMMANDS.contains(&name.as_str()) {
        return Err(format!("FilePilot does not run {} for plugins", cmd.keys().next().unwrap()));
    }
    if read_only {
        if !READ_COMMANDS.contains(&name.as_str()) {
            return Err(format!("This connection is read only: {} changes the deployment", cmd.keys().next().unwrap()));
        }
        if name == "aggregate" {
            if let Ok(stages) = cmd.get_array("pipeline") {
                let docs: Vec<Document> = stages.iter().filter_map(|s| s.as_document().cloned()).collect();
                if writes(&docs) {
                    return Err("This connection is read only: the pipeline writes ($out / $merge)".into());
                }
            }
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MongoInfo {
    pub handle: String,
    /// "MongoDB 8.0.4".
    pub server: String,
    pub version: String,
    /// standalone | replica set | sharded cluster
    pub topology: String,
    /// The database the address names, if any.
    pub database: Option<String>,
    pub atlas: bool,
    pub tunnel: bool,
    pub read_only: bool,
}

fn new_handle() -> String {
    format!("mongo-{}", uuid::Uuid::new_v4().simple())
}

/// Open a deployment, through `ssh` (port forwarding) when given.
#[tauri::command]
pub async fn mongo_connect(state: State<'_, AppState>, owner: String, spec: MongoSpec, ssh: Option<SshCredentials>) -> Result<MongoInfo, String> {
    let tunnel = match &ssh {
        Some(creds) => {
            let (host, port) = first_host(&spec).await?;
            Some(open_tunnel(&state, creds, &host, port).await?)
        }
        None => None,
    };
    let options = client_options(&spec, tunnel.as_ref().map(|t| t.port)).await?;
    let atlas = options.hosts.iter().any(|h| h.to_string().contains(".mongodb.net")) || spec.uri.as_deref().is_some_and(|u| u.contains(".mongodb.net"));
    let default_db = options.default_database.clone();
    let client = Client::with_options(options).map_err(|e| explain(&e))?;
    let admin = client.database("admin");
    admin.run_command(doc! { "ping": 1 }).await.map_err(|e| explain(&e))?;
    let build = admin.run_command(doc! { "buildInfo": 1 }).await.map_err(|e| explain(&e))?;
    let version = build.get_str("version").unwrap_or("").to_string();
    let hello = admin.run_command(doc! { "hello": 1 }).await.unwrap_or_default();
    let topology = if hello.get_str("msg").ok() == Some("isdbgrid") {
        "sharded cluster"
    } else if hello.contains_key("setName") && tunnel.is_none() {
        "replica set"
    } else if hello.contains_key("setName") {
        "replica set member"
    } else {
        "standalone"
    }
    .to_string();
    let handle = new_handle();
    info!("MongoDB {} opened for {} ({}{})", version, owner, topology, if tunnel.is_some() { ", through SSH" } else { "" });
    let read_only = spec.read_only.unwrap_or(false);
    let info = MongoInfo { handle: handle.clone(), server: format!("MongoDB {}", version), version, topology, database: default_db.clone(), atlas, tunnel: tunnel.is_some(), read_only };
    let open = Open { owner, client, read_only, default_db, stop: AtomicBool::new(false), tunnel: std::sync::Mutex::new(tunnel) };
    opened().lock().map_err(|_| "busy".to_string())?.insert(handle, Arc::new(open));
    Ok(info)
}

/// The databases the user may see: [{ name, sizeOnDisk, empty }].
#[tauri::command]
pub async fn mongo_databases(owner: String, handle: String) -> Result<Vec<Value>, String> {
    let o = get(&owner, &handle)?;
    match o.client.list_databases().authorized_databases(true).await {
        Ok(list) => Ok(list.into_iter().map(|d| json!({ "name": d.name, "sizeOnDisk": d.size_on_disk, "empty": d.empty })).collect()),
        // A user who may only use the database of the address.
        Err(e) => match &o.default_db {
            Some(db) => Ok(vec![json!({ "name": db, "sizeOnDisk": null, "empty": false })]),
            None => Err(explain(&e)),
        },
    }
}

/// The collections and views of `db`, as listCollections gives them: [{ name, type, options, info }].
#[tauri::command]
pub async fn mongo_collections(owner: String, handle: String, db: String) -> Result<Vec<Value>, String> {
    let o = get(&owner, &handle)?;
    let r = o
        .client
        .database(&db)
        .run_command(doc! { "listCollections": 1, "authorizedCollections": true, "nameOnly": false, "cursor": { "batchSize": 10000 } })
        .await
        .map_err(|e| explain(&e))?;
    let batch = r.get_document("cursor").and_then(|c| c.get_array("firstBatch")).cloned().unwrap_or_default();
    Ok(batch.into_iter().map(out).collect())
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FindOptions {
    pub sort: Option<Value>,
    pub projection: Option<Value>,
    pub skip: Option<u64>,
    pub limit: Option<i64>,
    pub max_time_ms: Option<u64>,
    pub hint: Option<Value>,
}

const MAX_DOCS: i64 = 1000;

fn max_time(ms: Option<u64>) -> Duration {
    Duration::from_millis(ms.unwrap_or(30_000).clamp(100, 600_000))
}

/// Documents of a collection: at most 1000 (limit, default 20).
#[tauri::command]
pub async fn mongo_find(owner: String, handle: String, db: String, collection: String, filter: Option<Value>, options: Option<FindOptions>) -> Result<Vec<Value>, String> {
    let o = get(&owner, &handle)?;
    let opts = options.unwrap_or_default();
    let coll = o.client.database(&db).collection::<Document>(&collection);
    let limit = opts.limit.unwrap_or(20).clamp(1, MAX_DOCS);
    let mut find = coll.find(opt_doc(filter, "The filter")?).limit(limit).max_time(max_time(opts.max_time_ms));
    if let Some(s) = opts.sort.filter(|v| !v.is_null()) {
        find = find.sort(to_doc(s, "The sort")?);
    }
    if let Some(p) = opts.projection.filter(|v| !v.is_null()) {
        find = find.projection(to_doc(p, "The projection")?);
    }
    if let Some(n) = opts.skip.filter(|n| *n > 0) {
        find = find.skip(n);
    }
    if let Some(h) = opts.hint.filter(|v| !v.is_null()) {
        let hint = match h {
            Value::String(name) => mongodb::options::Hint::Name(name),
            other => mongodb::options::Hint::Keys(to_doc(other, "The hint")?),
        };
        find = find.hint(hint);
    }
    let mut cursor = find.await.map_err(|e| explain(&e))?;
    let mut docs = Vec::new();
    while let Some(d) = cursor.try_next().await.map_err(|e| explain(&e))? {
        docs.push(out_doc(d));
        if docs.len() as i64 >= limit {
            break;
        }
    }
    Ok(docs)
}

/// How many documents match (`estimate`: the collection's count from its metadata, at once).
#[tauri::command]
pub async fn mongo_count(owner: String, handle: String, db: String, collection: String, filter: Option<Value>, estimate: Option<bool>, max_time_ms: Option<u64>) -> Result<u64, String> {
    let o = get(&owner, &handle)?;
    let coll = o.client.database(&db).collection::<Document>(&collection);
    if estimate == Some(true) {
        return coll.estimated_document_count().max_time(max_time(max_time_ms)).await.map_err(|e| explain(&e));
    }
    coll.count_documents(opt_doc(filter, "The filter")?).max_time(max_time(max_time_ms)).await.map_err(|e| explain(&e))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AggregateOptions {
    pub limit: Option<i64>,
    pub max_time_ms: Option<u64>,
}

/// Run a pipeline on a collection (or on the database, collection empty): at most 1000 results.
#[tauri::command]
pub async fn mongo_aggregate(owner: String, handle: String, db: String, collection: Option<String>, pipeline: Vec<Value>, options: Option<AggregateOptions>) -> Result<Vec<Value>, String> {
    let o = get(&owner, &handle)?;
    let opts = options.unwrap_or_default();
    let stages = self::pipeline(pipeline)?;
    if o.read_only && writes(&stages) {
        return Err("This connection is read only: the pipeline writes ($out / $merge)".into());
    }
    let limit = opts.limit.unwrap_or(MAX_DOCS).clamp(1, MAX_DOCS);
    let database = o.client.database(&db);
    let mut cursor = match collection.filter(|c| !c.is_empty()) {
        Some(c) => database.collection::<Document>(&c).aggregate(stages).allow_disk_use(true).max_time(max_time(opts.max_time_ms)).await,
        None => database.aggregate(stages).allow_disk_use(true).max_time(max_time(opts.max_time_ms)).await,
    }
    .map_err(|e| explain(&e))?;
    let mut docs = Vec::new();
    while let Some(d) = cursor.try_next().await.map_err(|e| explain(&e))? {
        docs.push(out_doc(d));
        if docs.len() as i64 >= limit {
            break;
        }
    }
    Ok(docs)
}

/// Change documents: insertOne, insertMany, updateOne, updateMany, replaceOne, deleteOne, deleteMany.
/// `args`: { document } / { documents } / { filter, update, upsert } / { filter, replacement, upsert } / { filter }.
#[tauri::command]
pub async fn mongo_write(owner: String, handle: String, db: String, collection: String, op: String, args: Value) -> Result<Value, String> {
    let o = get(&owner, &handle)?;
    if o.read_only {
        return Err("This connection is read only".into());
    }
    let coll = o.client.database(&db).collection::<Document>(&collection);
    let mut a = match args {
        Value::Object(m) => m,
        _ => return Err("Give the write's arguments as an object".into()),
    };
    let filter = || -> Result<Document, String> { opt_doc(a.get("filter").cloned(), "The filter") };
    let upsert = a.get("upsert").and_then(Value::as_bool).unwrap_or(false);
    match op.as_str() {
        "insertOne" => {
            let d = to_doc(a.remove("document").unwrap_or(Value::Null), "The document")?;
            let r = coll.insert_one(d).await.map_err(|e| explain(&e))?;
            Ok(json!({ "insertedId": out(r.inserted_id) }))
        }
        "insertMany" => {
            let docs = match a.remove("documents") {
                Some(Value::Array(list)) => list.into_iter().map(|d| to_doc(d, "A document")).collect::<Result<Vec<_>, _>>()?,
                _ => return Err("Give documents: [ … ]".into()),
            };
            if docs.is_empty() {
                return Ok(json!({ "insertedCount": 0 }));
            }
            let r = coll.insert_many(docs).ordered(false).await.map_err(|e| explain(&e))?;
            Ok(json!({ "insertedCount": r.inserted_ids.len() }))
        }
        "updateOne" | "updateMany" => {
            let f = filter()?;
            let update = a.remove("update").unwrap_or(Value::Null);
            let r = match update {
                Value::Array(stages) => {
                    let p = pipeline(stages)?;
                    if op == "updateOne" { coll.update_one(f, p).upsert(upsert).await } else { coll.update_many(f, p).upsert(upsert).await }
                }
                other => {
                    let u = to_doc(other, "The update")?;
                    if !u.keys().all(|k| k.starts_with('$')) {
                        return Err("An update needs operators such as $set (to put a whole document in place, use replaceOne)".into());
                    }
                    if op == "updateOne" { coll.update_one(f, u).upsert(upsert).await } else { coll.update_many(f, u).upsert(upsert).await }
                }
            }
            .map_err(|e| explain(&e))?;
            Ok(json!({ "matched": r.matched_count, "modified": r.modified_count, "upsertedId": r.upserted_id.map(out) }))
        }
        "replaceOne" => {
            let f = filter()?;
            let d = to_doc(a.remove("replacement").unwrap_or(Value::Null), "The replacement")?;
            if d.keys().any(|k| k.starts_with('$')) {
                return Err("A replacement is a whole document, without operators such as $set".into());
            }
            let r = coll.replace_one(f, d).upsert(upsert).await.map_err(|e| explain(&e))?;
            Ok(json!({ "matched": r.matched_count, "modified": r.modified_count, "upsertedId": r.upserted_id.map(out) }))
        }
        "deleteOne" | "deleteMany" => {
            let f = filter()?;
            let r = if op == "deleteOne" { coll.delete_one(f).await } else { coll.delete_many(f).await }.map_err(|e| explain(&e))?;
            Ok(json!({ "deleted": r.deleted_count }))
        }
        other => Err(format!("Unknown write {} (insertOne, insertMany, updateOne, updateMany, replaceOne, deleteOne, deleteMany)", other)),
    }
}

/// Run a database command (createIndexes, collStats, explain, …): its answer as extended JSON.
#[tauri::command]
pub async fn mongo_command(owner: String, handle: String, db: String, command: Value) -> Result<Value, String> {
    let o = get(&owner, &handle)?;
    let cmd = to_doc(command, "The command")?;
    command_allowed(&cmd, o.read_only)?;
    let r = o.client.database(&db).run_command(cmd).await.map_err(|e| explain(&e))?;
    Ok(out_doc(r))
}

/// Stop what runs for this connection (an export, import, backup or copy) at its next document.
#[tauri::command]
pub async fn mongo_cancel(owner: String, handle: String) -> Result<bool, String> {
    let o = get(&owner, &handle)?;
    o.stop.store(true, Ordering::Relaxed);
    Ok(true)
}

async fn close_open(open: Arc<Open>) {
    if let Ok(mut t) = open.tunnel.lock() {
        t.take();
    }
    open.client.clone().shutdown().await;
}

#[tauri::command]
pub async fn mongo_close(owner: String, handle: String) -> Result<(), String> {
    let open = {
        let mut map = opened().lock().map_err(|_| "busy".to_string())?;
        match map.get(&handle) {
            Some(o) if o.owner == owner => map.remove(&handle),
            _ => None,
        }
    };
    if let Some(o) = open {
        close_open(o).await;
    }
    Ok(())
}

/// A plugin turned off or removed: its connections close.
#[tauri::command]
pub async fn mongo_close_owner(owner: String) -> Result<(), String> {
    let mine: Vec<Arc<Open>> = {
        let mut map = opened().lock().map_err(|_| "busy".to_string())?;
        let keys: Vec<String> = map.iter().filter(|(_, o)| o.owner == owner).map(|(k, _)| k.clone()).collect();
        keys.into_iter().filter_map(|k| map.remove(&k)).collect()
    };
    for o in mine {
        close_open(o).await;
    }
    Ok(())
}
