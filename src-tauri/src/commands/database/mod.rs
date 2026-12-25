//! Databases for plugins ("database" permission): MySQL / MariaDB,
//! PostgreSQL and SQLite files. A plugin opens a database, through a saved
//! SSH connection (port forwarding: the database need not be reachable from
//! here) or directly, and runs SQL on it. Exports, dumps and imports are
//! written and read here, to files the user picked, never by the plugin.
//!
//! The frontend checks what a plugin may open (its permission, the user's
//! consent for a server, the files it was given) and passes the plugin's id
//! as `owner`: a database a plugin opened is used by that plugin only.

pub mod dump;
pub mod sql;
pub mod values;
#[cfg(test)]
mod tests;

use crate::commands::ssh::SshCredentials;
use crate::AppState;
use filepilot_core::provider::TransferProvider;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::mysql::{MySqlConnectOptions, MySqlConnection, MySqlSslMode};
use sqlx::postgres::{PgConnectOptions, PgConnection, PgSslMode};
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::{ConnectOptions, Connection, Either};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{oneshot, Mutex};
use tracing::{info, warn};
use values::{cell_of, columns_of, to_json, DbColumn};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    #[serde(rename = "mysql")]
    MySql,
    Postgres,
    Sqlite,
}

impl Engine {
    fn parse(s: &str) -> Result<Engine, String> {
        match s.to_ascii_lowercase().as_str() {
            "mysql" | "mariadb" => Ok(Engine::MySql),
            "postgres" | "postgresql" | "pg" | "cockroach" | "cockroachdb" => Ok(Engine::Postgres),
            "sqlite" | "sqlite3" => Ok(Engine::Sqlite),
            other => Err(format!("FilePilot does not open {} databases (it opens mysql, mariadb, postgres and sqlite)", other)),
        }
    }

    fn default_port(self) -> u16 {
        match self {
            Engine::MySql => 3306,
            Engine::Postgres => 5432,
            Engine::Sqlite => 0,
        }
    }
}

/// What to open, as the frontend passes it (password already looked up).
#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct DbSpec {
    pub engine: String,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub user: Option<String>,
    pub password: Option<String>,
    pub database: Option<String>,
    /// off | prefer (default) | require | verify
    pub tls: Option<String>,
    /// SQLite: the file on this computer (a copy, for a file on a server).
    pub file: Option<String>,
    /// SQLite file from a server: where it came from (save back there).
    pub remote_connection: Option<String>,
    pub remote_path: Option<String>,
    pub read_only: Option<bool>,
}

impl std::fmt::Debug for DbSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DbSpec")
            .field("engine", &self.engine)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("user", &self.user)
            .field("password", &self.password.as_ref().map(|_| "…"))
            .field("database", &self.database)
            .field("file", &self.file)
            .finish()
    }
}

enum Conn {
    My(MySqlConnection),
    Pg(PgConnection),
    Lite(SqliteConnection),
}

impl Conn {
    async fn ping(&mut self) -> Result<(), sqlx::Error> {
        match self {
            Conn::My(c) => c.ping().await,
            Conn::Pg(c) => c.ping().await,
            Conn::Lite(c) => c.ping().await,
        }
    }

    async fn close(self) {
        let _ = match self {
            Conn::My(c) => c.close().await,
            Conn::Pg(c) => c.close().await,
            Conn::Lite(c) => c.close().await,
        };
    }
}

/// Port forwarding through an SSH connection: a port on 127.0.0.1 that
/// leads to the database as the server sees it. Ends when dropped.
pub(crate) struct Tunnel {
    pub(crate) port: u16,
    stop: Option<oneshot::Sender<()>>,
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        if let Some(s) = self.stop.take() {
            let _ = s.send(());
        }
    }
}

/// Why the server would not forward, in words.
pub(crate) fn forwarding_reason(err: &str, host: &str, port: u16) -> String {
    let e = err.to_ascii_lowercase();
    if e.contains("prohibited") {
        "The server does not allow forwarding connections (its SSH setting AllowTcpForwarding is off). Ask your host to allow it, or connect to the database directly if your host offers remote database access.".to_string()
    } else if e.contains("connect") && e.contains("fail") || e.contains("connectfailed") {
        format!("The server could not reach the database at {}:{}. Is the database running, and is that its address as the server sees it (often localhost or 127.0.0.1)?", host, port)
    } else {
        format!("Could not reach the database through the server: {}", err)
    }
}

pub(crate) async fn open_tunnel(state: &AppState, creds: &SshCredentials, host: &str, port: u16) -> Result<Tunnel, String> {
    let mut provider = crate::commands::ssh::connect_ssh(state, creds).await?;
    // The first forwarded connection now: if the server refuses, say why
    // (the database driver would only see a closed connection).
    let first = match provider.open_direct_tcpip(host, port).await {
        Ok(c) => c,
        Err(e) => {
            let _ = provider.disconnect().await;
            return Err(forwarding_reason(&e.to_string(), host, port));
        }
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.map_err(|e| e.to_string())?;
    let local = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (stop_tx, mut stop_rx) = oneshot::channel::<()>();
    let host = host.to_string();
    tokio::spawn(async move {
        let mut first = Some(first);
        loop {
            tokio::select! {
                _ = &mut stop_rx => break,
                accepted = listener.accept() => {
                    let Ok((mut sock, from)) = accepted else { break };
                    // Only this computer, and in practice only FilePilot itself.
                    if !from.ip().is_loopback() { continue; }
                    let channel = match first.take() {
                        Some(c) => Ok(c),
                        None => provider.open_direct_tcpip(&host, port).await,
                    };
                    match channel {
                        Ok(mut ch) => {
                            tokio::spawn(async move {
                                let _ = tokio::io::copy_bidirectional(&mut sock, &mut ch).await;
                            });
                        }
                        Err(e) => warn!("Database forwarding: {}", e),
                    }
                }
            }
        }
        let _ = provider.disconnect().await;
    });
    Ok(Tunnel { port: local, stop: Some(stop_tx) })
}

/// An open database.
struct Open {
    owner: String,
    engine: Engine,
    spec: DbSpec,
    ssh: Option<SshCredentials>,
    tunnel: Mutex<Option<Tunnel>>,
    conn: Mutex<Option<Conn>>,
    /// The server's id of the connection (to stop a query from another one).
    backend: std::sync::Mutex<Option<i64>>,
    /// Set by Stop: exports, dumps and imports end at the next row or statement.
    stop: AtomicBool,
    /// When the connection was last used: one idle a while is checked first.
    last_used: std::sync::Mutex<std::time::Instant>,
}

/// Idle longer than this, a connection is checked before use: hosting
/// servers end idle database connections after a short while.
const CHECK_AFTER: Duration = Duration::from_secs(15);

/// The connection was lost (closed by the server or the network), not an error of the SQL.
fn lost(e: &sqlx::Error) -> bool {
    match e {
        sqlx::Error::Io(_) | sqlx::Error::Protocol(_) | sqlx::Error::WorkerCrashed | sqlx::Error::PoolClosed => true,
        sqlx::Error::Database(d) => {
            let m = d.message().to_ascii_lowercase();
            m.contains("server has gone away") || m.contains("lost connection") || m.contains("terminating connection") || matches!(d.code().as_deref(), Some("2006" | "2013" | "57P01" | "08006"))
        }
        _ => false,
    }
}

/// Every statement only reads (or sets the session up): safe to run again
/// after the connection was lost while it ran.
fn only_reads(engine: Engine, text: &str) -> bool {
    let mut split = sql::Splitter::new(engine);
    let mut stmts = Vec::new();
    for line in text.lines() {
        stmts.extend(split.line(line));
    }
    stmts.extend(split.end());
    !stmts.is_empty()
        && stmts.iter().all(|st| {
            let word = st.sql.trim_start_matches(|c: char| c == '(' || c.is_whitespace()).split(|c: char| !c.is_ascii_alphabetic()).next().unwrap_or("").to_ascii_lowercase();
            matches!(word.as_str(), "select" | "show" | "describe" | "desc" | "explain" | "use" | "values")
                || (word == "set" && !st.sql.to_ascii_lowercase().contains("password"))
        })
}

/// A connection idle a while is checked first, and made again if the server closed it.
async fn fresh(state: &AppState, open: &Open, conn: &mut Option<Conn>) -> Result<(), String> {
    let idle = open.last_used.lock().unwrap_or_else(|e| e.into_inner()).elapsed();
    if idle > CHECK_AFTER {
        if let Some(c) = conn.as_mut() {
            let ok = matches!(tokio::time::timeout(Duration::from_secs(8), c.ping()).await, Ok(Ok(())));
            if !ok {
                conn.take();
            }
        }
    }
    ensure(state, open, conn).await
}

fn touch(open: &Open) {
    *open.last_used.lock().unwrap_or_else(|e| e.into_inner()) = std::time::Instant::now();
}

fn opened() -> &'static std::sync::Mutex<HashMap<String, Arc<Open>>> {
    static OPEN: OnceLock<std::sync::Mutex<HashMap<String, Arc<Open>>>> = OnceLock::new();
    OPEN.get_or_init(Default::default)
}

fn get(owner: &str, handle: &str) -> Result<Arc<Open>, String> {
    let map = opened().lock().unwrap_or_else(|e| e.into_inner());
    match map.get(handle) {
        Some(o) if o.owner == owner => Ok(o.clone()),
        _ => Err("That database is not open (open it again)".into()),
    }
}

const CONNECT_TIMEOUT: Duration = Duration::from_secs(25);

fn mysql_ssl(tls: Option<&str>) -> MySqlSslMode {
    match tls.unwrap_or("prefer") {
        "off" | "disable" => MySqlSslMode::Disabled,
        "require" => MySqlSslMode::Required,
        "verify" => MySqlSslMode::VerifyIdentity,
        _ => MySqlSslMode::Preferred,
    }
}

fn pg_ssl(tls: Option<&str>) -> PgSslMode {
    match tls.unwrap_or("prefer") {
        "off" | "disable" => PgSslMode::Disable,
        "require" => PgSslMode::Require,
        "verify" => PgSslMode::VerifyFull,
        _ => PgSslMode::Prefer,
    }
}

/// Connect to the database of `spec` (`port` of a tunnel: through it).
async fn connect(engine: Engine, spec: &DbSpec, tunnel_port: Option<u16>) -> Result<Conn, String> {
    let (host, port) = match tunnel_port {
        Some(p) => ("127.0.0.1".to_string(), p),
        None => (
            spec.host.clone().filter(|h| !h.trim().is_empty()).unwrap_or_else(|| "localhost".into()),
            spec.port.unwrap_or(engine.default_port()),
        ),
    };
    let user = spec.user.clone().unwrap_or_default();
    let password = spec.password.clone().unwrap_or_default();
    let database = spec.database.clone().filter(|d| !d.is_empty());
    let fut = async {
        match engine {
            Engine::MySql => {
                let mut o = MySqlConnectOptions::new()
                    .host(&host)
                    .port(port)
                    .username(&user)
                    .password(&password)
                    .ssl_mode(mysql_ssl(spec.tls.as_deref()))
                    .charset("utf8mb4")
                    // As the database is: no changes to the session's sql_mode or time zone.
                    .pipes_as_concat(false)
                    .no_engine_substitution(false)
                    .timezone(None)
                    .statement_cache_capacity(0);
                if let Some(db) = &database {
                    o = o.database(db);
                }
                o.disable_statement_logging().connect().await.map(Conn::My)
            }
            Engine::Postgres => {
                let mut o = PgConnectOptions::new_without_pgpass()
                    .host(&host)
                    .port(port)
                    .username(&user)
                    .password(&password)
                    .ssl_mode(pg_ssl(spec.tls.as_deref()))
                    .application_name("FilePilot")
                    .statement_cache_capacity(0);
                if let Some(db) = &database {
                    o = o.database(db);
                }
                o.disable_statement_logging().connect().await.map(Conn::Pg)
            }
            Engine::Sqlite => {
                let file = spec.file.clone().ok_or_else(|| sqlx::Error::Configuration("no file".into()))?;
                SqliteConnectOptions::new()
                    .filename(&file)
                    .create_if_missing(false)
                    .read_only(spec.read_only.unwrap_or(false))
                    // As the sqlite3 tool does.
                    .foreign_keys(false)
                    .busy_timeout(Duration::from_secs(5))
                    .disable_statement_logging()
                    .connect()
                    .await
                    .map(Conn::Lite)
            }
        }
    };
    let mut conn = match tokio::time::timeout(CONNECT_TIMEOUT, fut).await {
        Err(_) => return Err(format!("The database at {}:{} did not answer in {} seconds", host, port, CONNECT_TIMEOUT.as_secs())),
        Ok(Err(e)) => return Err(explain(engine, &e)),
        Ok(Ok(c)) => c,
    };
    // Read only: the server itself refuses changes on this connection.
    if spec.read_only.unwrap_or(false) && engine != Engine::Sqlite {
        let never = AtomicBool::new(false);
        let set = if engine == Engine::MySql { "SET SESSION TRANSACTION READ ONLY" } else { "SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY" };
        run_sql(engine, &mut conn, set, 1, &never).await.map_err(|e| format!("Could not make the connection read only: {}", explain(engine, &e)))?;
    }
    Ok(conn)
}

/// A database error in words.
fn explain(engine: Engine, e: &sqlx::Error) -> String {
    match e {
        sqlx::Error::Database(d) => d.message().to_string(),
        sqlx::Error::Io(io) if io.kind() == std::io::ErrorKind::ConnectionRefused => "Nothing answers at that address and port: is the database running there?".into(),
        sqlx::Error::Io(io) if matches!(io.kind(), std::io::ErrorKind::UnexpectedEof | std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted | std::io::ErrorKind::BrokenPipe) => {
            "The database closed the connection (servers end idle ones). FilePilot connects again: try once more.".into()
        }
        sqlx::Error::Protocol(p) if p.contains("expected to read") || p.contains("EOF") => "The database closed the connection (servers end idle ones). FilePilot connects again: try once more.".into(),
        sqlx::Error::Io(io) => format!("Connection: {}", io),
        sqlx::Error::Tls(t) => format!("Encrypted connection (TLS): {}. Try TLS “off” for a database reached through SSH.", t),
        sqlx::Error::Configuration(c) if engine == Engine::Sqlite => format!("SQLite: {}", c),
        other => other.to_string(),
    }
}

/// A database the plugin opened.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbInfo {
    pub handle: String,
    pub engine: Engine,
    /// "MySQL", "MariaDB", "PostgreSQL" or "SQLite", with the version.
    pub server: String,
    pub version: String,
    pub database: Option<String>,
    /// Reached through an SSH connection.
    pub tunnel: bool,
}

/// One statement's result: its rows (at most the limit asked for) or what it changed.
#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DbResult {
    pub columns: Vec<DbColumn>,
    pub rows: Vec<Vec<Value>>,
    /// Rows the statement gave, also those past the limit.
    pub row_count: u64,
    pub truncated: bool,
    pub rows_affected: u64,
    pub last_insert_id: Option<i64>,
}

struct Collect {
    engine: Engine,
    max_rows: usize,
    results: Vec<DbResult>,
    cur: DbResult,
    has_rows: bool,
    /// Left before the end (Stop, or far too many rows): the connection is not reused.
    abandoned: bool,
}

impl Collect {
    fn new(engine: Engine, max_rows: usize) -> Self {
        Self { engine, max_rows, results: Vec::new(), cur: DbResult::default(), has_rows: false, abandoned: false }
    }

    fn row<R: sqlx::Row>(&mut self, row: &R)
    where
        usize: sqlx::ColumnIndex<R>,
        for<'r> &'r [u8]: sqlx::Decode<'r, R::Database>,
        for<'r> &'r str: sqlx::Decode<'r, R::Database>,
        for<'r> i64: sqlx::Decode<'r, R::Database>,
        for<'r> f64: sqlx::Decode<'r, R::Database>,
    {
        if !self.has_rows {
            self.cur.columns = columns_of(row);
            self.has_rows = true;
        }
        self.cur.row_count += 1;
        if self.cur.rows.len() < self.max_rows {
            let n = row.len();
            self.cur.rows.push((0..n).map(|i| to_json(&cell_of(self.engine, row, i))).collect());
        } else {
            self.cur.truncated = true;
        }
    }

    fn done(&mut self, affected: u64, last_id: Option<i64>) {
        let mut r = std::mem::take(&mut self.cur);
        r.rows_affected = affected;
        r.last_insert_id = last_id.filter(|id| *id != 0);
        self.results.push(r);
        self.has_rows = false;
    }

    fn finish(mut self) -> Vec<DbResult> {
        if self.has_rows {
            self.done(0, None);
        }
        self.results
    }
}

async fn run_sql(engine: Engine, conn: &mut Conn, sql_text: &str, max_rows: usize, stop: &AtomicBool) -> Result<Vec<DbResult>, sqlx::Error> {
    run_sql_full(engine, conn, sql_text, max_rows, stop).await.map(|(r, _)| r)
}

/// The results, and whether the statements were left before their end.
async fn run_sql_full(engine: Engine, conn: &mut Conn, sql_text: &str, max_rows: usize, stop: &AtomicBool) -> Result<(Vec<DbResult>, bool), sqlx::Error> {
    use futures::TryStreamExt;
    let mut c = Collect::new(engine, max_rows);
    macro_rules! drain {
        ($conn:expr, $last:expr) => {{
            let mut s = sqlx::raw_sql(sql_text).fetch_many($conn);
            while let Some(item) = s.try_next().await? {
                match item {
                    Either::Left(done) => c.done(done.rows_affected(), $last(&done)),
                    Either::Right(row) => c.row(&row),
                }
                if stop.load(Ordering::Relaxed) {
                    c.abandoned = true;
                    break;
                }
                // Far past the limit: stop counting (the connection is made again).
                if c.cur.row_count > (c.max_rows as u64).max(1000) * 20 {
                    c.abandoned = true;
                    break;
                }
            }
        }};
    }
    match conn {
        Conn::My(x) => drain!(&mut *x, |d: &sqlx::mysql::MySqlQueryResult| Some(d.last_insert_id() as i64)),
        Conn::Pg(x) => drain!(&mut *x, |_d: &sqlx::postgres::PgQueryResult| None),
        Conn::Lite(x) => drain!(&mut *x, |d: &sqlx::sqlite::SqliteQueryResult| Some(d.last_insert_rowid())),
    }
    let abandoned = c.abandoned;
    Ok((c.finish(), abandoned))
}

/// The server's name and version, and the id of this connection.
async fn describe(engine: Engine, conn: &mut Conn) -> (String, String, Option<i64>) {
    let stop = AtomicBool::new(false);
    let text = |r: &Vec<DbResult>, row: usize, col: usize| -> Option<String> {
        r.first()?.rows.get(row)?.get(col).map(|v| match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        })
    };
    match engine {
        Engine::MySql => {
            let r = run_sql(engine, conn, "SELECT VERSION(), CONNECTION_ID()", 1, &stop).await.unwrap_or_default();
            let v = text(&r, 0, 0).unwrap_or_default();
            let id = text(&r, 0, 1).and_then(|s| s.parse().ok());
            let name = if v.to_ascii_lowercase().contains("mariadb") { "MariaDB" } else { "MySQL" };
            (format!("{} {}", name, v.split('-').next().unwrap_or(&v)), v, id)
        }
        Engine::Postgres => {
            let r = run_sql(engine, conn, "SELECT current_setting('server_version'), pg_backend_pid(), version()", 1, &stop).await.unwrap_or_default();
            let v = text(&r, 0, 0).unwrap_or_default();
            let id = text(&r, 0, 1).and_then(|s| s.parse().ok());
            let full = text(&r, 0, 2).unwrap_or_default();
            let name = if full.contains("CockroachDB") { "CockroachDB" } else { "PostgreSQL" };
            (format!("{} {}", name, v.split_whitespace().next().unwrap_or(&v)), v, id)
        }
        Engine::Sqlite => {
            let r = run_sql(engine, conn, "SELECT sqlite_version()", 1, &stop).await.unwrap_or_default();
            let v = text(&r, 0, 0).unwrap_or_default();
            (format!("SQLite {}", v), v, None)
        }
    }
}

fn new_handle() -> String {
    format!("db-{}", uuid::Uuid::new_v4().simple())
}

/// Open a database for plugin `owner`. `ssh`: reach it through that SSH
/// connection (the host and port are then as the server sees them).
#[tauri::command]
pub async fn db_connect(state: State<'_, AppState>, owner: String, spec: DbSpec, ssh: Option<SshCredentials>) -> Result<DbInfo, String> {
    let engine = Engine::parse(&spec.engine)?;
    if engine == Engine::Sqlite {
        let file = spec.file.as_deref().unwrap_or_default();
        if file.is_empty() || !std::path::Path::new(file).is_file() {
            return Err("That SQLite file is not there".into());
        }
    }
    let ssh = if engine == Engine::Sqlite { None } else { ssh };
    let tunnel = match &ssh {
        Some(creds) => {
            let host = spec.host.clone().filter(|h| !h.trim().is_empty()).unwrap_or_else(|| "127.0.0.1".into());
            // "localhost" on the server may mean its socket to MySQL; forwarding needs an address.
            let host = if host.eq_ignore_ascii_case("localhost") { "127.0.0.1".to_string() } else { host };
            Some(open_tunnel(&state, creds, &host, spec.port.unwrap_or(engine.default_port())).await?)
        }
        None => None,
    };
    let mut conn = connect(engine, &spec, tunnel.as_ref().map(|t| t.port)).await?;
    let (server, version, backend) = describe(engine, &mut conn).await;
    let handle = new_handle();
    info!("Plugin {} opened a {:?} database ({})", owner, engine, server);
    let open = Arc::new(Open {
        owner: owner.clone(),
        engine,
        spec: spec.clone(),
        ssh: ssh.clone(),
        tunnel: Mutex::new(tunnel),
        conn: Mutex::new(Some(conn)),
        backend: std::sync::Mutex::new(backend),
        stop: AtomicBool::new(false),
        last_used: std::sync::Mutex::new(std::time::Instant::now()),
    });
    opened().lock().unwrap_or_else(|e| e.into_inner()).insert(handle.clone(), open);
    Ok(DbInfo {
        handle,
        engine,
        server,
        version,
        database: if engine == Engine::Sqlite { spec.file.clone() } else { spec.database.clone().filter(|d| !d.is_empty()) },
        tunnel: ssh.is_some(),
    })
}

/// The connection of `open`, connected again if it was lost or stopped.
async fn ensure(state: &AppState, open: &Open, conn: &mut Option<Conn>) -> Result<(), String> {
    if conn.is_some() {
        return Ok(());
    }
    let port = open.tunnel.lock().await.as_ref().map(|t| t.port);
    let c = match connect(open.engine, &open.spec, port).await {
        Ok(c) => c,
        Err(e) if open.ssh.is_some() => {
            // The SSH connection may have gone: forward again, once.
            let creds = open.ssh.as_ref().unwrap();
            let host = open.spec.host.clone().filter(|h| !h.trim().is_empty() && !h.eq_ignore_ascii_case("localhost")).unwrap_or_else(|| "127.0.0.1".into());
            let t = open_tunnel(state, creds, &host, open.spec.port.unwrap_or(open.engine.default_port())).await.map_err(|e2| format!("{} ({})", e, e2))?;
            let port = t.port;
            *open.tunnel.lock().await = Some(t);
            connect(open.engine, &open.spec, Some(port)).await?
        }
        Err(e) => return Err(e),
    };
    let mut c = c;
    let (_, _, backend) = describe(open.engine, &mut c).await;
    *open.backend.lock().unwrap_or_else(|e| e.into_inner()) = backend;
    *conn = Some(c);
    Ok(())
}

/// Run `sql` (one or more statements). `params`: values for each `?`,
/// written in as literals. Each statement gives a result; rows past
/// `max_rows` (default 1000, at most 50 000) are counted, not returned.
#[tauri::command]
pub async fn db_query(state: State<'_, AppState>, owner: String, handle: String, sql: String, params: Option<Vec<Value>>, max_rows: Option<usize>) -> Result<Vec<DbResult>, String> {
    let open = get(&owner, &handle)?;
    let text = sql::bind(open.engine, &sql, params.as_deref().unwrap_or(&[]))?;
    let mut guard = open.conn.lock().await;
    fresh(&state, &open, &mut guard).await?;
    open.stop.store(false, Ordering::Relaxed);
    let max = max_rows.unwrap_or(1000).min(50_000);
    let mut result = run_sql_full(open.engine, guard.as_mut().unwrap(), &text, max, &open.stop).await;
    // Lost while it ran: a query that only reads runs again on a new connection, once.
    if let Err(e) = &result {
        if lost(e) && !open.stop.load(Ordering::Relaxed) {
            guard.take();
            if only_reads(open.engine, &text) {
                ensure(&state, &open, &mut guard).await?;
                result = run_sql_full(open.engine, guard.as_mut().unwrap(), &text, max, &open.stop).await;
            }
        }
    }
    touch(&open);
    match result {
        Ok((r, abandoned)) => {
            if abandoned {
                guard.take();
            }
            if open.stop.swap(false, Ordering::Relaxed) {
                return Err("Stopped".into());
            }
            Ok(r)
        }
        Err(e) => {
            let stopped = open.stop.swap(false, Ordering::Relaxed);
            // A lost connection is made again on the next query.
            if lost(&e) || stopped {
                guard.take();
            }
            if stopped {
                Err("Stopped".into())
            } else {
                Err(explain(open.engine, &e))
            }
        }
    }
}

/// Stop what the database is doing (a query, an export, a dump or an import).
#[tauri::command]
pub async fn db_cancel(owner: String, handle: String) -> Result<bool, String> {
    let open = get(&owner, &handle)?;
    open.stop.store(true, Ordering::Relaxed);
    let backend = *open.backend.lock().unwrap_or_else(|e| e.into_inner());
    let Some(id) = backend else { return Ok(false) };
    let kill = match open.engine {
        Engine::MySql => format!("KILL QUERY {}", id),
        Engine::Postgres => format!("SELECT pg_cancel_backend({})", id),
        Engine::Sqlite => return Ok(false),
    };
    // From a second connection: the first is busy with the query.
    let port = open.tunnel.lock().await.as_ref().map(|t| t.port);
    let mut other = connect(open.engine, &open.spec, port).await?;
    let never = AtomicBool::new(false);
    let r = run_sql(open.engine, &mut other, &kill, 1, &never).await;
    other.close().await;
    Ok(r.is_ok())
}

async fn close_open(open: Arc<Open>) {
    open.stop.store(true, Ordering::Relaxed);
    if let Some(c) = open.conn.lock().await.take() {
        c.close().await;
    }
    open.tunnel.lock().await.take();
}

#[tauri::command]
pub async fn db_close(owner: String, handle: String) -> Result<(), String> {
    let open = {
        let mut map = opened().lock().unwrap_or_else(|e| e.into_inner());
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

/// Close every database of a plugin (turned off or removed).
#[tauri::command]
pub async fn db_close_owner(owner: String) -> Result<(), String> {
    let all: Vec<Arc<Open>> = {
        let mut map = opened().lock().unwrap_or_else(|e| e.into_inner());
        let keys: Vec<String> = map.iter().filter(|(_, o)| o.owner == owner).map(|(k, _)| k.clone()).collect();
        keys.into_iter().filter_map(|k| map.remove(&k)).collect()
    };
    for o in all {
        close_open(o).await;
    }
    Ok(())
}

/// What an export, dump or import has done so far (event "db-progress").
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DbProgress {
    pub handle: String,
    pub done: u64,
    pub total: Option<u64>,
    pub text: String,
}

/// Progress of `handle` as "db-progress" events.
pub(crate) fn reporter(app: &AppHandle, handle: &str) -> impl Fn(u64, Option<u64>, String) + Send + Sync {
    let app = app.clone();
    let handle = handle.to_string();
    move |done, total, text| {
        let _ = app.emit("db-progress", DbProgress { handle: handle.clone(), done, total, text });
    }
}

/// Export the rows of `sql` (its ? filled with `params`) to `path` (picked
/// by the user) as csv, json, or sql (INSERT statements into `table`). A
/// path ending in .gz is gzipped.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn db_export(app: AppHandle, state: State<'_, AppState>, owner: String, handle: String, sql: String, params: Option<Vec<Value>>, format: String, path: String, table: Option<String>) -> Result<u64, String> {
    let open = get(&owner, &handle)?;
    let sql = sql::bind(open.engine, &sql, params.as_deref().unwrap_or(&[]))?;
    let mut guard = open.conn.lock().await;
    fresh(&state, &open, &mut guard).await?;
    open.stop.store(false, Ordering::Relaxed);
    let r = dump::export(&reporter(&app, &handle), open.engine, guard.as_mut().unwrap(), &sql, &format, std::path::Path::new(&path), table.as_deref(), &open.stop).await;
    if r.is_err() && open.stop.load(Ordering::Relaxed) {
        guard.take();
    }
    r
}

/// Write the whole database (or `tables`) to `path` as SQL: structure, and data unless `data` is false.
#[tauri::command]
pub async fn db_dump(app: AppHandle, state: State<'_, AppState>, owner: String, handle: String, path: String, tables: Option<Vec<String>>, data: Option<bool>) -> Result<dump::DumpSummary, String> {
    let open = get(&owner, &handle)?;
    let mut guard = open.conn.lock().await;
    fresh(&state, &open, &mut guard).await?;
    open.stop.store(false, Ordering::Relaxed);
    let r = dump::dump(&reporter(&app, &handle), open.engine, guard.as_mut().unwrap(), std::path::Path::new(&path), tables, data.unwrap_or(true), &open.stop).await;
    if r.is_err() && open.stop.load(Ordering::Relaxed) {
        guard.take();
    }
    r
}

/// Run the statements of a .sql (or .sql.gz) file the user picked.
#[tauri::command]
pub async fn db_import(app: AppHandle, state: State<'_, AppState>, owner: String, handle: String, path: String, keep_going: Option<bool>) -> Result<dump::ImportSummary, String> {
    let open = get(&owner, &handle)?;
    let mut guard = open.conn.lock().await;
    fresh(&state, &open, &mut guard).await?;
    open.stop.store(false, Ordering::Relaxed);
    let r = dump::import(&reporter(&app, &handle), open.engine, guard.as_mut().unwrap(), std::path::Path::new(&path), keep_going.unwrap_or(false), &open.stop).await;
    new_session(&mut guard).await;
    r
}

/// After a file was read in: the session it changed (FOREIGN_KEY_CHECKS, SQL_MODE without strict mode,
/// search_path, foreign_keys…) ends, so nothing changed later works by its settings. The next query opens a new one.
async fn new_session(conn: &mut Option<Conn>) {
    if let Some(c) = conn.take() {
        c.close().await;
    }
}

/// A SQLite file copied from a server: put it back there (after closing
/// it, so everything written is in the file), then open it again.
#[tauri::command]
pub async fn db_save_back(app: AppHandle, state: State<'_, AppState>, owner: String, handle: String) -> Result<String, String> {
    let open = get(&owner, &handle)?;
    let (Some(conn_id), Some(remote), Some(local)) = (open.spec.remote_connection.clone(), open.spec.remote_path.clone(), open.spec.file.clone()) else {
        return Err("This database is not a copy of a file on a server".into());
    };
    let mut guard = open.conn.lock().await;
    if let Some(c) = guard.take() {
        c.close().await;
    }
    crate::commands::external_edit::upload(&app, &conn_id, &remote, std::path::Path::new(&local)).await?;
    ensure(&state, &open, &mut guard).await?;
    Ok(remote)
}

// ── Snapshots: backups FilePilot keeps by itself (before a risky change) ──

pub(crate) const KEEP_SNAPSHOTS: usize = 20;

pub(crate) fn safe_part(s: &str) -> String {
    let out: String = s.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' }).collect();
    let out = out.trim_matches('.').to_string();
    if out.is_empty() { "database".into() } else { out.chars().take(80).collect() }
}

/// The folder of a plugin's snapshots of one database (`name`).
pub(crate) fn snapshot_dir(owner: &str, name: &str) -> std::path::PathBuf {
    filepilot_core::paths::app_data_dir().join("db-snapshots").join(safe_part(owner)).join(safe_part(name))
}

/// A snapshot: a file in the snapshots folder.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub file: String,
    pub path: String,
    pub size: u64,
    /// Seconds since 1970.
    pub made: u64,
    pub label: String,
}

fn list_snapshots(dir: &std::path::Path) -> Vec<Snapshot> {
    list_snapshots_ending(dir, ".sql.gz")
}

/// The snapshots in `dir` whose files end with `ending` (".sql.gz", ".mongo.gz"), newest first.
pub(crate) fn list_snapshots_ending(dir: &std::path::Path, ending: &str) -> Vec<Snapshot> {
    let mut out: Vec<Snapshot> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.file_name().to_string_lossy().ends_with(ending))
                .filter_map(|e| {
                    let meta = e.metadata().ok()?;
                    let file = e.file_name().to_string_lossy().to_string();
                    let made = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
                    let label = file.trim_end_matches(ending).splitn(2, "--").nth(1).unwrap_or("").replace('_', " ");
                    Some(Snapshot { path: e.path().to_string_lossy().to_string(), file, size: meta.len(), made, label })
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| b.made.cmp(&a.made));
    out
}

/// Back the database up into FilePilot's own folder (no question asked),
/// e.g. before an import or a find and replace; the newest 20 are kept.
#[tauri::command]
pub async fn db_snapshot(app: AppHandle, state: State<'_, AppState>, owner: String, handle: String, name: String, label: Option<String>, tables: Option<Vec<String>>) -> Result<Snapshot, String> {
    let open = get(&owner, &handle)?;
    let dir = snapshot_dir(&owner, &name);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not make the snapshots folder: {}", e))?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let path = dir.join(format!("{}--{}.sql.gz", stamp, safe_part(label.as_deref().unwrap_or("backup"))));
    let mut guard = open.conn.lock().await;
    fresh(&state, &open, &mut guard).await?;
    open.stop.store(false, Ordering::Relaxed);
    dump::dump(&reporter(&app, &handle), open.engine, guard.as_mut().unwrap(), &path, tables, true, &open.stop).await?;
    touch(&open);
    drop(guard);
    for old in list_snapshots(&dir).into_iter().skip(KEEP_SNAPSHOTS) {
        let _ = std::fs::remove_file(old.path);
    }
    list_snapshots(&dir).into_iter().find(|s| std::path::Path::new(&s.path) == path).ok_or_else(|| "The snapshot was not written".into())
}

#[tauri::command]
pub async fn db_snapshots(owner: String, name: String) -> Result<Vec<Snapshot>, String> {
    Ok(list_snapshots(&snapshot_dir(&owner, &name)))
}

/// Run a snapshot of this plugin's back into a database (the frontend asks first).
#[tauri::command]
pub async fn db_restore_snapshot(app: AppHandle, state: State<'_, AppState>, owner: String, handle: String, name: String, file: String) -> Result<dump::ImportSummary, String> {
    let dir = snapshot_dir(&owner, &name);
    let path = dir.join(&file);
    if file.contains(['/', '\\']) || !file.ends_with(".sql.gz") || !path.is_file() {
        return Err("That snapshot is not there".into());
    }
    let open = get(&owner, &handle)?;
    let mut guard = open.conn.lock().await;
    fresh(&state, &open, &mut guard).await?;
    open.stop.store(false, Ordering::Relaxed);
    let r = dump::import(&reporter(&app, &handle), open.engine, guard.as_mut().unwrap(), &path, false, &open.stop).await;
    new_session(&mut guard).await;
    touch(&open);
    r
}

/// Copy a database (or some tables) into another open database of the same kind:
/// a dump of one, read into the other.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn db_copy(app: AppHandle, state: State<'_, AppState>, owner: String, from: String, to: String, tables: Option<Vec<String>>, data: Option<bool>) -> Result<dump::ImportSummary, String> {
    let a = get(&owner, &from)?;
    let b = get(&owner, &to)?;
    if a.engine != b.engine {
        return Err("Both databases must be of the same kind (MySQL with MySQL, PostgreSQL with PostgreSQL…)".into());
    }
    if from == to {
        return Err("Choose another database to copy into".into());
    }
    let tmp = std::env::temp_dir().join(format!("filepilot-copy-{}.sql.gz", uuid::Uuid::new_v4().simple()));
    {
        let mut guard = a.conn.lock().await;
        fresh(&state, &a, &mut guard).await?;
        a.stop.store(false, Ordering::Relaxed);
        let r = dump::dump(&reporter(&app, &from), a.engine, guard.as_mut().unwrap(), &tmp, tables, data.unwrap_or(true), &a.stop).await;
        touch(&a);
        if let Err(e) = r {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
    }
    let mut guard = b.conn.lock().await;
    let r = async {
        fresh(&state, &b, &mut guard).await?;
        b.stop.store(false, Ordering::Relaxed);
        dump::import(&reporter(&app, &to), b.engine, guard.as_mut().unwrap(), &tmp, false, &b.stop).await
    }
    .await;
    new_session(&mut guard).await;
    touch(&b);
    let _ = std::fs::remove_file(&tmp);
    r
}

/// A text file the person picks (a CSV to import into a table): its name and text, 25 MB at most.
#[tauri::command]
pub async fn db_pick_text_file(title: Option<String>, extensions: Option<Vec<String>>) -> Result<Option<(String, String)>, String> {
    let Some(path) = db_pick_file(false, title, None, extensions).await else { return Ok(None) };
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > 25 * 1024 * 1024 {
        return Err("That file is over 25 MB: split it, or import it as SQL".into());
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let text = match String::from_utf8(bytes) {
        Ok(t) => t,
        // Excel's CSV on Windows: Windows-1252 text.
        Err(e) => e.into_bytes().iter().map(|&b| b as char).collect(),
    };
    let name = std::path::Path::new(&path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    Ok(Some((name, text.trim_start_matches('\u{feff}').to_string())))
}

/// Let the user pick where an export goes (`save`) or which file to import or open.
#[tauri::command]
pub async fn db_pick_file(save: bool, title: Option<String>, name: Option<String>, extensions: Option<Vec<String>>) -> Option<String> {
    let mut d = rfd::AsyncFileDialog::new().set_title(title.as_deref().unwrap_or(if save { "Save as" } else { "Choose a file" }));
    if let Some(ext) = extensions.filter(|e| !e.is_empty()) {
        let list: Vec<&str> = ext.iter().map(|s| s.as_str()).collect();
        d = d.add_filter("Files", &list).add_filter("All files", &["*"]);
    }
    if save {
        if let Some(n) = name {
            d = d.set_file_name(n);
        }
        d.save_file().await.map(|f| f.path().to_string_lossy().to_string())
    } else {
        d.pick_file().await.map(|f| f.path().to_string_lossy().to_string())
    }
}
