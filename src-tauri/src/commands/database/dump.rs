//! Exports (rows of a query as CSV, JSON or INSERT statements), dumps of a
//! whole database as SQL, and imports of .sql files. Files are streamed:
//! tables and dumps can be far larger than memory.

use super::sql::{self, ident, Splitter};
use super::values::{self, cell_of, columns_of, Cell};
use super::{run_sql, Conn, DbResult, Engine};
use futures::TryStreamExt;
use serde::Serialize;
use serde_json::Value;
use sqlx::Row;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

type Out = Box<dyn Write + Send>;

/// Told how far along an export, dump or import is: done, of total, in words.
pub type Report = dyn Fn(u64, Option<u64>, String) + Send + Sync;

fn create(path: &Path) -> Result<Out, String> {
    let f = std::fs::File::create(path).map_err(|e| format!("Could not write {}: {}", path.display(), e))?;
    let w = std::io::BufWriter::with_capacity(256 * 1024, f);
    if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("gz")) {
        Ok(Box::new(flate2::write::GzEncoder::new(w, flate2::Compression::default())))
    } else {
        Ok(Box::new(w))
    }
}

fn finish(mut out: Out) -> Result<(), String> {
    out.flush().map_err(|e| e.to_string())?;
    // A gzip file is complete only when its encoder ends.
    drop(out);
    Ok(())
}

fn w(out: &mut Out, s: &str) -> Result<(), String> {
    out.write_all(s.as_bytes()).map_err(|e| format!("Writing the file: {}", e))
}

/// Says how far along it is, at most every quarter second.
struct Ticker<'a> {
    report: &'a Report,
    last: Instant,
}

impl<'a> Ticker<'a> {
    fn new(report: &'a Report) -> Self {
        Self { report, last: Instant::now() - Duration::from_secs(1) }
    }
    fn tick(&mut self, done: u64, total: Option<u64>, text: impl FnOnce() -> String) {
        if self.last.elapsed() >= Duration::from_millis(250) {
            self.last = Instant::now();
            (self.report)(done, total, text());
        }
    }
}

/// Rows of `sql`, one at a time, as cells with the columns.
macro_rules! each_row {
    ($engine:expr, $conn:expr, $sql:expr, $stop:expr, |$cols:ident, $cells:ident| $body:block) => {{
        let mut $cols: Option<Vec<values::DbColumn>> = None;
        macro_rules! go {
            ($c:expr) => {{
                let mut s = sqlx::raw_sql($sql).fetch($c);
                while let Some(row) = s.try_next().await.map_err(|e| super::explain($engine, &e))? {
                    if $stop.load(Ordering::Relaxed) {
                        return Err("Stopped".into());
                    }
                    if $cols.is_none() {
                        $cols = Some(columns_of(&row));
                    }
                    let $cells: Vec<Cell> = (0..row.len()).map(|i| cell_of($engine, &row, i)).collect();
                    $body
                }
            }};
        }
        match $conn {
            Conn::My(x) => go!(&mut *x),
            Conn::Pg(x) => go!(&mut *x),
            Conn::Lite(x) => go!(&mut *x),
        }
    }};
}

/// Export the rows of `sql` to `path`.
#[allow(clippy::too_many_arguments)]
pub(super) async fn export(report: &Report, engine: Engine, conn: &mut Conn, sql_text: &str, format: &str, path: &Path, table: Option<&str>, stop: &AtomicBool) -> Result<u64, String> {
    let format = format.to_ascii_lowercase();
    if !matches!(format.as_str(), "csv" | "json" | "sql") {
        return Err("Export as csv, json or sql".into());
    }
    let table = table.map(str::to_string).filter(|t| !t.is_empty());
    if format == "sql" && table.is_none() {
        return Err("An SQL export needs the table its rows go into".into());
    }
    let mut out = create(path)?;
    let r = export_into(report, engine, conn, sql_text, &format, &mut out, table.as_deref(), stop).await;
    match r {
        Ok(n) => {
            finish(out)?;
            Ok(n)
        }
        Err(e) => {
            drop(out);
            let _ = std::fs::remove_file(path);
            Err(e)
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn export_into(report: &Report, engine: Engine, conn: &mut Conn, sql_text: &str, format: &str, out: &mut Out, table: Option<&str>, stop: &AtomicBool) -> Result<u64, String> {
    let mut n: u64 = 0;
    let mut ticker = Ticker::new(report);
    let mut batch: Vec<String> = Vec::new();
    let mut batch_bytes = 0usize;
    let mut header_done = false;
    let mut keys: Vec<String> = Vec::new();
    if format == "json" {
        w(out, "[")?;
    }
    each_row!(engine, conn, sql_text, stop, |cols, cells| {
        let columns = cols.as_ref().unwrap();
        if !header_done {
            header_done = true;
            keys = unique_names(columns);
            if format == "csv" {
                w(out, &(keys.iter().map(|k| values::csv_field(k)).collect::<Vec<_>>().join(",") + "\r\n"))?;
            }
        }
        match format {
            "csv" => w(out, &(cells.iter().map(values::to_csv).collect::<Vec<_>>().join(",") + "\r\n"))?,
            "json" => {
                let mut obj = serde_json::Map::new();
                for (k, c) in keys.iter().zip(cells.iter()) {
                    obj.insert(k.clone(), values::to_json_whole(c));
                }
                let text = serde_json::to_string(&Value::Object(obj)).map_err(|e| e.to_string())?;
                w(out, &format!("{}\n{}", if n == 0 { "" } else { "," }, text))?;
            }
            _ => {
                let row = format!("({})", cells.iter().map(|c| values::to_literal(engine, c)).collect::<Vec<_>>().join(","));
                batch_bytes += row.len();
                batch.push(row);
                if batch.len() >= 200 || batch_bytes > 512 * 1024 {
                    write_insert(out, engine, table.unwrap_or_default(), &keys, &mut batch, false)?;
                    batch_bytes = 0;
                }
            }
        }
        n += 1;
        ticker.tick(n, None, || format!("{} rows", n));
    });
    if format == "sql" {
        write_insert(out, engine, table.unwrap_or_default(), &keys, &mut batch, false)?;
    }
    if format == "json" {
        w(out, "\n]\n")?;
    }
    report(n, Some(n), format!("{} rows", n));
    Ok(n)
}

/// Column names, made unique (a query may give two "id").
fn unique_names(columns: &[values::DbColumn]) -> Vec<String> {
    let mut seen = std::collections::HashMap::<String, u32>::new();
    columns
        .iter()
        .map(|c| {
            let k = seen.entry(c.name.clone()).or_insert(0);
            *k += 1;
            if *k == 1 {
                c.name.clone()
            } else {
                format!("{}_{}", c.name, k)
            }
        })
        .collect()
}

/// `table` written as a qualified name: "schema.table" is two names in PostgreSQL.
fn table_name(engine: Engine, table: &str) -> String {
    match (engine, table.split_once('.')) {
        (Engine::Postgres, Some((s, t))) => format!("{}.{}", ident(engine, s), ident(engine, t)),
        _ => ident(engine, table),
    }
}

fn write_insert(out: &mut Out, engine: Engine, table: &str, cols: &[String], batch: &mut Vec<String>, overriding: bool) -> Result<(), String> {
    if batch.is_empty() {
        return Ok(());
    }
    let names = cols.iter().map(|c| ident(engine, c)).collect::<Vec<_>>().join(",");
    let over = if overriding { " OVERRIDING SYSTEM VALUE" } else { "" };
    w(out, &format!("INSERT INTO {} ({}){} VALUES\n{};\n", table_name(engine, table), names, over, batch.join(",\n")))?;
    batch.clear();
    Ok(())
}

/// What a dump wrote.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DumpSummary {
    pub tables: u64,
    pub rows: u64,
    pub views: u64,
    /// What a dump does not hold (e.g. stored procedures), in words.
    pub notes: Vec<String>,
}

/// A small query's rows as text.
async fn texts(engine: Engine, conn: &mut Conn, sql_text: &str) -> Result<Vec<Vec<Option<String>>>, String> {
    let never = AtomicBool::new(false);
    let r: Vec<DbResult> = run_sql(engine, conn, sql_text, 100_000, &never).await.map_err(|e| super::explain(engine, &e))?;
    Ok(r
        .into_iter()
        .flat_map(|res| res.rows)
        .map(|row| {
            row.into_iter()
                .map(|v| match v {
                    Value::Null => None,
                    Value::String(s) => Some(s),
                    Value::Object(o) => o.get("$text").and_then(|t| t.as_str()).map(str::to_string),
                    other => Some(other.to_string()),
                })
                .collect()
        })
        .collect())
}

fn cell(row: &[Option<String>], i: usize) -> String {
    row.get(i).cloned().flatten().unwrap_or_default()
}

/// Write a dump of the database to `path`.
#[allow(clippy::too_many_arguments)]
pub(super) async fn dump(report: &Report, engine: Engine, conn: &mut Conn, path: &Path, tables: Option<Vec<String>>, data: bool, stop: &AtomicBool) -> Result<DumpSummary, String> {
    let mut out = create(path)?;
    let r = match engine {
        Engine::MySql => dump_mysql(report, conn, &mut out, tables.as_deref(), data, stop).await,
        Engine::Postgres => dump_pg(report, conn, &mut out, tables.as_deref(), data, stop).await,
        Engine::Sqlite => dump_sqlite(report, conn, &mut out, tables.as_deref(), data, stop).await,
    };
    match r {
        Ok(s) => {
            finish(out)?;
            report(s.rows, Some(s.rows), format!("{} tables, {} rows", s.tables, s.rows));
            Ok(s)
        }
        Err(e) => {
            drop(out);
            let _ = std::fs::remove_file(path);
            Err(e)
        }
    }
}

fn wanted(tables: Option<&[String]>, name: &str) -> bool {
    tables.is_none_or(|t| t.iter().any(|x| x == name))
}

fn header(engine_name: &str, version: &str) -> String {
    format!(
        "-- FilePilot dump of a {} database ({})\n-- Made {}\n\n",
        engine_name,
        version,
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S %z")
    )
}

/// DEFINER=`user`@`host` taken out: the dump can be read on another server.
fn without_definer(s: &str) -> String {
    let re = regex::Regex::new(r"DEFINER\s*=\s*(`[^`]*`|'[^']*'|\S+)@(`[^`]*`|'[^']*'|\S+)\s*").unwrap();
    re.replace_all(s, "").into_owned()
}

/// Rows of one table into INSERT statements.
#[allow(clippy::too_many_arguments)]
async fn dump_rows(report: &Report, engine: Engine, conn: &mut Conn, out: &mut Out, table: &str, select: &str, cols_override: Option<&[String]>, overriding: bool, rows_so_far: &mut u64, stop: &AtomicBool) -> Result<u64, String> {
    let mut n = 0u64;
    let mut batch: Vec<String> = Vec::new();
    let mut bytes = 0usize;
    let mut names: Vec<String> = cols_override.map(|c| c.to_vec()).unwrap_or_default();
    let mut ticker = Ticker::new(report);
    each_row!(engine, conn, select, stop, |cols, cells| {
        if names.is_empty() {
            names = cols.as_ref().unwrap().iter().map(|c| c.name.clone()).collect();
        }
        let row = format!("({})", cells.iter().map(|c| values::to_literal(engine, c)).collect::<Vec<_>>().join(","));
        bytes += row.len();
        batch.push(row);
        if batch.len() >= 500 || bytes > 1024 * 1024 {
            write_insert(out, engine, table, &names, &mut batch, overriding)?;
            bytes = 0;
        }
        n += 1;
        *rows_so_far += 1;
        let total = *rows_so_far;
        ticker.tick(total, None, || format!("{}: {} rows", table, n));
    });
    write_insert(out, engine, table, &names, &mut batch, overriding)?;
    Ok(n)
}

async fn dump_mysql(report: &Report, conn: &mut Conn, out: &mut Out, tables: Option<&[String]>, data: bool, stop: &AtomicBool) -> Result<DumpSummary, String> {
    let e = Engine::MySql;
    let mut s = DumpSummary::default();
    let version = texts(e, conn, "SELECT VERSION(), DATABASE()").await?;
    let db = cell(version.first().map(|v| &v[..]).unwrap_or(&[]), 1);
    if db.is_empty() {
        return Err("Choose a database first (the connection has none selected)".into());
    }
    w(out, &header("MySQL", &cell(&version[0], 0)))?;
    w(out, "/*!40101 SET NAMES utf8mb4 */;\nSET FOREIGN_KEY_CHECKS=0;\nSET UNIQUE_CHECKS=0;\nSET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';\nSET TIME_ZONE='+00:00';\n\n")?;
    // Times as UTC, as they are read back.
    texts(e, conn, "SET @fp_tz = @@session.time_zone, time_zone = '+00:00'").await?;
    let r = async {
        let list = texts(e, conn, "SHOW FULL TABLES").await?;
        // Columns named (SELECT * leaves MySQL 8's invisible ones out), not generated ones (worked out again, and refused in an INSERT).
        let all_cols = texts(e, conn, "SELECT TABLE_NAME, COLUMN_NAME, EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION").await.unwrap_or_default();
        let generated = |extra: &str| {
            let x = extra.to_ascii_uppercase();
            x.contains("VIRTUAL") || x.contains("STORED") || x.contains("PERSISTENT")
        };
        let mut views = Vec::new();
        for row in &list {
            let name = cell(row, 0);
            if !wanted(tables, &name) {
                continue;
            }
            if cell(row, 1).eq_ignore_ascii_case("VIEW") {
                views.push(name);
                continue;
            }
            if stop.load(Ordering::Relaxed) {
                return Err("Stopped".to_string());
            }
            let create = texts(e, conn, &format!("SHOW CREATE TABLE {}", ident(e, &name))).await?;
            w(out, &format!("--\n-- Table {}\n--\n\nDROP TABLE IF EXISTS {};\n{};\n\n", name, ident(e, &name), cell(&create[0], 1)))?;
            s.tables += 1;
            if data {
                let cols: Vec<String> = all_cols.iter().filter(|c| cell(c, 0) == name && !generated(&cell(c, 2))).map(|c| cell(c, 1)).collect();
                let sel = if cols.is_empty() { format!("SELECT * FROM {}", ident(e, &name)) } else { format!("SELECT {} FROM {}", cols.iter().map(|c| ident(e, c)).collect::<Vec<_>>().join(", "), ident(e, &name)) };
                let mut total = s.rows;
                dump_rows(report, e, conn, out, &name, &sel, if cols.is_empty() { None } else { Some(&cols) }, false, &mut total, stop).await?;
                s.rows = total;
                w(out, "\n")?;
            }
        }
        for v in &views {
            let create = texts(e, conn, &format!("SHOW CREATE VIEW {}", ident(e, v))).await?;
            w(out, &format!("DROP VIEW IF EXISTS {};\n{};\n\n", ident(e, v), without_definer(&cell(&create[0], 1))))?;
            s.views += 1;
        }
        // Triggers of the tables dumped.
        let triggers = texts(e, conn, "SHOW TRIGGERS").await.unwrap_or_default();
        let mut any = false;
        for t in &triggers {
            if !wanted(tables, &cell(t, 2)) {
                continue;
            }
            if let Ok(c) = texts(e, conn, &format!("SHOW CREATE TRIGGER {}", ident(e, &cell(t, 0)))).await {
                if !any {
                    w(out, "DELIMITER ;;\n")?;
                    any = true;
                }
                w(out, &format!("DROP TRIGGER IF EXISTS {};;\n{};;\n", ident(e, &cell(t, 0)), without_definer(&cell(&c[0], 2))))?;
            }
        }
        if any {
            w(out, "DELIMITER ;\n\n")?;
        }
        let routines = texts(e, conn, "SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE()").await.ok();
        if routines.as_ref().and_then(|r| r.first()).map(|r| cell(r, 0)).is_some_and(|n| n != "0") {
            s.notes.push("Stored procedures and functions are not in this dump.".into());
        }
        w(out, "SET FOREIGN_KEY_CHECKS=1;\nSET UNIQUE_CHECKS=1;\n")?;
        Ok(())
    }
    .await;
    let _ = texts(e, conn, "SET time_zone = @fp_tz").await;
    r.map(|_| s)
}

async fn dump_pg(report: &Report, conn: &mut Conn, out: &mut Out, tables: Option<&[String]>, data: bool, stop: &AtomicBool) -> Result<DumpSummary, String> {
    let e = Engine::Postgres;
    // The dump reads times as UTC: the session's own time zone is put back after.
    let tz = texts(e, conn, "SELECT current_setting('TimeZone')").await.ok().and_then(|r| r.first().map(|x| cell(x, 0))).filter(|s| !s.is_empty());
    let r = dump_pg_inner(report, conn, out, tables, data, stop).await;
    if let Some(tz) = tz {
        let _ = texts(e, conn, &format!("SET TIME ZONE {}", values::dump_string(e, &tz))).await;
    }
    r
}

/// Statements that give `full` (a table, view or sequence) the rights it has now, and no others:
/// rights the database gives new objects by itself (ALTER DEFAULT PRIVILEGES) are taken away first.
async fn pg_rights(conn: &mut Conn, oid: &str, full: &str, kind: &str) -> Result<String, String> {
    let e = Engine::Postgres;
    let lit = |x: &str| values::dump_string(e, x);
    let Ok(grants) = texts(e, conn, &format!("SELECT a.privilege_type, CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END, a.is_grantable FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = {} AND a.grantee <> c.relowner ORDER BY 2, 1", oid)).await else {
        // A server without aclexplode (CockroachDB): rights are left as the database gives them.
        return Ok(String::new());
    };
    let revoke = format!("REVOKE ALL ON {} {} FROM ", kind, full);
    let mut s = format!(
        "DO $fp$ DECLARE r record; BEGIN FOR r IN SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END AS who FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = {}::regclass AND a.grantee <> c.relowner LOOP EXECUTE {} || r.who; END LOOP; END $fp$;\n",
        lit(full),
        lit(&revoke)
    );
    for g in &grants {
        s.push_str(&format!("GRANT {} ON {} {} TO {}{};\n", cell(g, 0), kind, full, cell(g, 1), if cell(g, 2) == "true" { " WITH GRANT OPTION" } else { "" }));
    }
    Ok(s)
}

async fn dump_pg_inner(report: &Report, conn: &mut Conn, out: &mut Out, tables: Option<&[String]>, data: bool, stop: &AtomicBool) -> Result<DumpSummary, String> {
    let e = Engine::Postgres;
    let mut s = DumpSummary::default();
    let v = texts(e, conn, "SELECT current_setting('server_version'), current_setting('server_version_num'), current_user").await?;
    // 90600 for 9.6, 170002 for 17.2.
    let num: u32 = cell(&v[0], 1).parse().unwrap_or(170000);
    let me = cell(&v[0], 2);
    w(out, &header("PostgreSQL", &cell(&v[0], 0)))?;
    w(out, "SET client_encoding = 'UTF8';\nSET standard_conforming_strings = on;\nSET check_function_bodies = false;\nSET client_min_messages = warning;\n\n")?;
    texts(e, conn, "SET TIME ZONE 'UTC'").await.ok();
    w(out, "SET TIME ZONE 'UTC';\n\n")?;
    let q = |n: &str, t: &str| format!("{}.{}", ident(e, n), ident(e, t));
    let lit = |x: &str| values::dump_string(e, x);
    const USER: &str = "n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%'";
    let whole = tables.is_none();
    // A table is asked for by its name ("posts", in public) or with its schema ("shop.posts").
    let wanted_pg = |schema: &str, name: &str| -> bool { tables.is_none_or(|t| t.iter().any(|x| (schema == "public" && x == name) || *x == format!("{}.{}", schema, name))) };

    for ext in texts(e, conn, "SELECT extname FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY 1").await.unwrap_or_default() {
        w(out, &format!("CREATE EXTENSION IF NOT EXISTS {};\n", ident(e, &cell(&ext, 0))))?;
    }
    let schemas = texts(e, conn, &format!("SELECT n.nspname FROM pg_namespace n WHERE {} AND n.nspname <> 'public' ORDER BY 1", USER)).await?;
    for sc in &schemas {
        w(out, &format!("CREATE SCHEMA IF NOT EXISTS {};\n", ident(e, &cell(sc, 0))))?;
    }
    // Enums: made unless there (read back into the database they came from, they are).
    let enums = texts(e, conn, &format!("SELECT n.nspname, t.typname, string_agg(quote_literal(en.enumlabel), ', ' ORDER BY en.enumsortorder) FROM pg_type t JOIN pg_enum en ON en.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace WHERE {} GROUP BY 1, 2 ORDER BY 1, 2", USER)).await.unwrap_or_default();
    for en in &enums {
        w(out, &format!("DO $fp$ BEGIN CREATE TYPE {} AS ENUM ({}); EXCEPTION WHEN duplicate_object THEN NULL; END $fp$;\n", q(&cell(en, 0), &cell(en, 1)), cell(en, 2)))?;
    }
    // Sequences: [schema, name, type, start, increment, min, max, cycle, last value (none if never used),
    // deptype ('a': a serial column's, 'i': an identity column's), its table's schema, table, column].
    let seq_owner = "LEFT JOIN pg_depend d ON d.objid = c.oid AND d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i') \
         LEFT JOIN pg_class t ON t.oid = d.refobjid LEFT JOIN pg_namespace tn ON tn.oid = t.relnamespace \
         LEFT JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid";
    let seqs: Vec<Vec<Option<String>>> = if num >= 100000 {
        texts(
            e,
            conn,
            &format!(
                "SELECT s.schemaname, s.sequencename, s.data_type::text, s.start_value, s.increment_by, s.min_value, s.max_value, s.cycle, s.last_value, d.deptype, tn.nspname, t.relname, a.attname, c.oid::bigint \
                 FROM pg_sequences s JOIN pg_namespace n ON n.nspname = s.schemaname JOIN pg_class c ON c.relname = s.sequencename AND c.relnamespace = n.oid {} ORDER BY 1, 2",
                seq_owner
            ),
        )
        .await
        .unwrap_or_default()
    } else {
        // Before PostgreSQL 10 a sequence's settings are in the sequence itself.
        let list = texts(e, conn, &format!("SELECT n.nspname, c.relname, d.deptype, tn.nspname, t.relname, a.attname, c.oid::bigint FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace {} WHERE c.relkind = 'S' AND {} ORDER BY 1, 2", seq_owner, USER)).await.unwrap_or_default();
        let mut out = Vec::new();
        for sq in &list {
            let p = texts(e, conn, &format!("SELECT start_value, increment_by, min_value, max_value, is_cycled, CASE WHEN is_called THEN last_value END FROM {}", q(&cell(sq, 0), &cell(sq, 1)))).await?;
            let Some(p) = p.into_iter().next() else { continue };
            let mut row = vec![sq[0].clone(), sq[1].clone(), Some(String::new())];
            row.extend(p);
            row.extend([sq[2].clone(), sq[3].clone(), sq[4].clone(), sq[5].clone(), sq[6].clone()]);
            out.push(row);
        }
        out
    };
    let create_seq = |sq: &[Option<String>]| {
        format!(
            "CREATE SEQUENCE IF NOT EXISTS {}{} START WITH {} INCREMENT BY {} MINVALUE {} MAXVALUE {}{};\n",
            q(&cell(sq, 0), &cell(sq, 1)),
            if cell(sq, 2).is_empty() { String::new() } else { format!(" AS {}", cell(sq, 2)) },
            cell(sq, 3),
            cell(sq, 4),
            cell(sq, 5),
            cell(sq, 6),
            if cell(sq, 7) == "true" { " CYCLE" } else { "" }
        )
    };
    // Sequences of no column: in a whole dump only (one table's backup leaves the others as they are).
    if whole {
        for sq in seqs.iter().filter(|r| cell(r, 9).is_empty()) {
            w(out, &create_seq(sq))?;
        }
    }
    w(out, "\n")?;

    // Partitioned tables before their partitions (PostgreSQL 10+).
    let parts = num >= 100000;
    // [schema, name, oid, kind, a partition?, the table it is part of, its bounds, how it is partitioned].
    let rich = format!(
        "SELECT n.nspname, c.relname, c.oid::bigint, c.relkind, c.relispartition, CASE WHEN c.relispartition THEN (SELECT quote_ident(pn.nspname) || '.' || quote_ident(pc.relname) FROM pg_inherits i JOIN pg_class pc ON pc.oid = i.inhparent JOIN pg_namespace pn ON pn.oid = pc.relnamespace WHERE i.inhrelid = c.oid LIMIT 1) END, \
         CASE WHEN c.relispartition THEN pg_get_expr(c.relpartbound, c.oid) END, CASE WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p') AND {} ORDER BY c.relispartition, c.relkind = 'r', 1, 2",
        USER
    );
    let plain = format!("SELECT n.nspname, c.relname, c.oid::bigint, c.relkind, false, NULL, NULL, NULL FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p') AND {} ORDER BY 1, 2", USER);
    let list = match if parts { texts(e, conn, &rich).await } else { Err(String::new()) } {
        Ok(l) => l,
        Err(_) => texts(e, conn, &plain).await?,
    };
    let mut later: Vec<String> = Vec::new();
    let mut dumped: Vec<String> = Vec::new();
    let mut made_functions: std::collections::HashSet<String> = std::collections::HashSet::new();
    for t in &list {
        let (schema, name, oid) = (cell(t, 0), cell(t, 1), cell(t, 2));
        let partitioned = cell(t, 3) == "p";
        let partition = cell(t, 4) == "true";
        // ONLY: not for a partitioned table (its keys are its partitions' too).
        let only = if partitioned { "" } else { "ONLY " };
        // Its owner and row level security (PostgreSQL 9.5+; none where the server has not these).
        let extra = texts(e, conn, &format!("SELECT pg_get_userbyid(relowner), relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = {}", oid)).await.ok().and_then(|r| r.into_iter().next()).unwrap_or_default();
        let shown = if schema == "public" { name.clone() } else { format!("{}.{}", schema, name) };
        if !wanted_pg(&schema, &name) {
            continue;
        }
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped".into());
        }
        dumped.push(oid.clone());
        let full = q(&schema, &name);
        let cols = match texts(e, conn, &format!("SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid), {}, {} FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = {} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum", if num >= 100000 { "a.attidentity" } else { "''" }, if num >= 120000 { "a.attgenerated" } else { "''" }, oid)).await {
            Ok(c) => c,
            Err(_) => texts(e, conn, &format!("SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid), '', '' FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = {} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum", oid)).await?,
        };
        let mut defs = Vec::new();
        let mut plain_cols = Vec::new();
        let mut always_identity = false;
        for c in &cols {
            let mut d = format!("    {} {}", ident(e, &cell(c, 0)), cell(c, 1));
            let generated = cell(c, 5) == "s";
            match cell(c, 4).as_str() {
                "a" => {
                    d.push_str(" GENERATED ALWAYS AS IDENTITY");
                    always_identity = true;
                }
                "d" => d.push_str(" GENERATED BY DEFAULT AS IDENTITY"),
                _ if generated => d.push_str(&format!(" GENERATED ALWAYS AS ({}) STORED", cell(c, 3))),
                _ => {
                    if let Some(Some(def)) = c.get(3) {
                        d.push_str(&format!(" DEFAULT {}", def));
                    }
                }
            }
            if cell(c, 2) == "true" {
                d.push_str(" NOT NULL");
            }
            defs.push(d);
            if !generated {
                plain_cols.push(cell(c, 0));
            }
        }
        // DROP … CASCADE also drops the sequences its serial columns own: they are made again right after.
        w(out, &format!("--\n-- Table {}\n--\n\nDROP TABLE IF EXISTS {} CASCADE;\n", shown, full))?;
        for sq in seqs.iter().filter(|r| cell(r, 9) == "a" && cell(r, 10) == schema && cell(r, 11) == name) {
            w(out, &create_seq(sq))?;
        }
        if partition {
            // A partition takes its columns from the table it is part of.
            let by = if partitioned { format!(" PARTITION BY {}", cell(t, 7)) } else { String::new() };
            w(out, &format!("CREATE TABLE {} PARTITION OF {} {}{};\n\n", full, cell(t, 5), cell(t, 6), by))?;
        } else {
            let by = if partitioned { format!(" PARTITION BY {}", cell(t, 7)) } else { String::new() };
            w(out, &format!("CREATE TABLE {} (\n{}\n){};\n\n", full, defs.join(",\n"), by))?;
        }
        s.tables += 1;
        // A partitioned table's rows are in its partitions.
        if data && !partitioned && !plain_cols.is_empty() {
            let sel = format!("SELECT {} FROM ONLY {}", plain_cols.iter().map(|c| ident(e, c)).collect::<Vec<_>>().join(", "), full);
            let mut total = s.rows;
            dump_rows(report, e, conn, out, &format!("{}.{}", schema, name), &sel, Some(&plain_cols), always_identity, &mut total, stop).await?;
            s.rows = total;
            w(out, "\n")?;
        }
        // Keys, unique and check constraints now; foreign keys once every table is there. A partition's own
        // copies of its table's constraints and indexes come with it (PostgreSQL 11+: conparentid, pg_inherits).
        let inherited = if num >= 110000 { " AND conparentid = 0" } else { "" };
        let cons = texts(e, conn, &format!("SELECT conname, pg_get_constraintdef(oid), contype FROM pg_constraint WHERE conrelid = {} AND contype IN ('p', 'u', 'c', 'x', 'f'){} AND NOT (contype = 'c' AND {}) ORDER BY contype <> 'p', conname", oid, inherited, if num >= 90000 { "coninhcount > 0" } else { "false" })).await.unwrap_or_default();
        for c in &cons {
            let stmt = format!("ALTER TABLE {}{} ADD CONSTRAINT {} {};\n", only, full, ident(e, &cell(c, 0)), cell(c, 1));
            if cell(c, 2) == "f" {
                later.push(stmt);
            } else {
                w(out, &stmt)?;
            }
        }
        let idx = texts(e, conn, &format!("SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i WHERE i.indrelid = {} AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = i.indexrelid AND c.conrelid = i.indrelid){}", oid, if parts { " AND NOT EXISTS (SELECT 1 FROM pg_inherits ih WHERE ih.inhrelid = i.indexrelid)" } else { "" })).await.unwrap_or_default();
        for i in &idx {
            w(out, &format!("{};\n", cell(i, 0)))?;
        }
        // Its triggers, and the functions they call when the database has none of that name (they stay as they are).
        let trig = texts(e, conn, &format!("SELECT pg_get_triggerdef(t.oid), quote_ident(fn.nspname) || '.' || quote_ident(p.proname) || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_functiondef(p.oid), EXISTS (SELECT 1 FROM pg_depend x WHERE x.objid = p.oid AND x.deptype = 'e') FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_namespace fn ON fn.oid = p.pronamespace WHERE t.tgrelid = {} AND NOT t.tgisinternal AND NOT EXISTS (SELECT 1 FROM pg_inherits i JOIN pg_trigger pt ON pt.tgrelid = i.inhparent AND pt.tgname = t.tgname WHERE i.inhrelid = t.tgrelid) ORDER BY t.tgname", oid)).await.unwrap_or_default();
        for tr in &trig {
            let sig = cell(tr, 1);
            if cell(tr, 3) != "true" && made_functions.insert(sig.clone()) {
                w(out, &format!("DO $fp$ BEGIN IF to_regprocedure({}) IS NULL THEN EXECUTE {}; END IF; END $fp$;\n", lit(&sig), lit(&cell(tr, 2))))?;
            }
            w(out, &format!("{};\n", cell(tr, 0)))?;
        }
        // Who may see which rows (row level security), and who may use it: as they were.
        if cell(&extra, 1) == "true" {
            w(out, &format!("ALTER TABLE {} ENABLE ROW LEVEL SECURITY;\n", full))?;
        }
        if cell(&extra, 2) == "true" {
            w(out, &format!("ALTER TABLE {} FORCE ROW LEVEL SECURITY;\n", full))?;
        }
        if num >= 90500 {
            let pols = texts(e, conn, &format!("SELECT pol.polname, {}, pol.polcmd, array_to_string(ARRAY(SELECT CASE WHEN r = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(r)) END FROM unnest(pol.polroles) r), ', '), pg_get_expr(pol.polqual, pol.polrelid), pg_get_expr(pol.polwithcheck, pol.polrelid) FROM pg_policy pol WHERE pol.polrelid = {} ORDER BY 1", if num >= 100000 { "pol.polpermissive" } else { "true" }, oid)).await.unwrap_or_default();
            for p in &pols {
                let cmd = match cell(p, 2).as_str() {
                    "r" => "SELECT",
                    "a" => "INSERT",
                    "w" => "UPDATE",
                    "d" => "DELETE",
                    _ => "ALL",
                };
                let roles = if cell(p, 3).is_empty() { "PUBLIC".to_string() } else { cell(p, 3) };
                let using = p.get(4).cloned().flatten().map(|x| format!(" USING ({})", x)).unwrap_or_default();
                let check = p.get(5).cloned().flatten().map(|x| format!(" WITH CHECK ({})", x)).unwrap_or_default();
                w(out, &format!("CREATE POLICY {} ON {}{} FOR {} TO {}{}{};\n", ident(e, &cell(p, 0)), full, if cell(p, 1) == "false" { " AS RESTRICTIVE" } else { "" }, cmd, roles, using, check))?;
            }
        }
        if !partition {
            w(out, &pg_rights(conn, &oid, &full, "TABLE").await?)?;
            for sq in seqs.iter().filter(|r| cell(r, 9) == "a" && cell(r, 10) == schema && cell(r, 11) == name) {
                w(out, &pg_rights(conn, &cell(sq, 13), &q(&cell(sq, 0), &cell(sq, 1)), "SEQUENCE").await?)?;
            }
        }
        let owner = cell(&extra, 0);
        if !owner.is_empty() && owner != me {
            w(out, &format!("DO $fp$ BEGIN ALTER TABLE {} OWNER TO {}; EXCEPTION WHEN insufficient_privilege OR undefined_object THEN NULL; END $fp$;\n", full, ident(e, &owner)))?;
        }
        w(out, "\n")?;
    }
    for f in &later {
        w(out, f)?;
    }
    let oids = if dumped.is_empty() { "0".to_string() } else { dumped.join(", ") };
    if !whole {
        // DROP … CASCADE also took the foreign keys of other tables pointing here: made again (NOT VALID: rows
        // added there since are not checked against the old rows, new ones are).
        let fks = texts(e, conn, &format!("SELECT n.nspname, c.relname, con.conname, pg_get_constraintdef(con.oid) FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE con.contype = 'f' AND con.confrelid IN ({}) AND con.conrelid NOT IN ({}) ORDER BY 1, 2, 3", oids, oids)).await.unwrap_or_default();
        for f in &fks {
            let def = cell(f, 3);
            w(out, &format!("ALTER TABLE ONLY {} ADD CONSTRAINT {} {}{};\n", q(&cell(f, 0), &cell(f, 1)), ident(e, &cell(f, 2)), def, if def.contains("NOT VALID") { "" } else { " NOT VALID" }))?;
        }
    }
    // Sequences carry on from where they were: those of the tables dumped (a whole dump: every one).
    for sq in &seqs {
        let mine = match cell(sq, 9).as_str() {
            "" => whole,
            _ => list.iter().any(|t| cell(t, 0) == cell(sq, 10) && cell(t, 1) == cell(sq, 11) && wanted_pg(&cell(t, 0), &cell(t, 1))),
        };
        if !mine {
            continue;
        }
        let Some(Some(last)) = sq.get(8) else { continue };
        let stmt = if cell(sq, 9) == "i" {
            format!("SELECT setval(pg_get_serial_sequence({}, {}), {}, true);\n", lit(&q(&cell(sq, 10), &cell(sq, 11))), lit(&cell(sq, 12)), last)
        } else {
            if cell(sq, 9) == "a" {
                w(out, &format!("ALTER SEQUENCE {} OWNED BY {}.{};\n", q(&cell(sq, 0), &cell(sq, 1)), q(&cell(sq, 10), &cell(sq, 11)), ident(e, &cell(sq, 12))))?;
            }
            format!("SELECT setval({}, {}, true);\n", lit(&q(&cell(sq, 0), &cell(sq, 1))), last)
        };
        w(out, &stmt)?;
    }
    // Views: every one (a whole dump), else those built on the tables dumped (DROP … CASCADE took them), in the
    // order they were made, with their options (security_invoker: a view that keeps row level security).
    let views_sql = if whole {
        format!("SELECT n.nspname, c.relname, c.relkind, pg_get_viewdef(c.oid), array_to_string(c.reloptions, ', '), c.oid::bigint FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('v', 'm') AND {} ORDER BY c.oid", USER)
    } else {
        format!(
            "WITH RECURSIVE d(oid) AS (SELECT r.ev_class FROM pg_rewrite r JOIN pg_depend x ON x.objid = r.oid AND x.classid = 'pg_rewrite'::regclass WHERE x.refobjid IN ({}) AND r.ev_class <> x.refobjid \
             UNION SELECT r.ev_class FROM pg_rewrite r JOIN pg_depend x ON x.objid = r.oid AND x.classid = 'pg_rewrite'::regclass JOIN d ON x.refobjid = d.oid WHERE r.ev_class <> x.refobjid) \
             SELECT n.nspname, c.relname, c.relkind, pg_get_viewdef(c.oid), array_to_string(c.reloptions, ', '), c.oid::bigint FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('v', 'm') AND {} AND (c.oid IN (SELECT oid FROM d)) ORDER BY c.oid",
            oids, USER
        )
    };
    let simple = format!("SELECT n.nspname, c.relname, 'v', pg_get_viewdef(c.oid), '', c.oid::bigint FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'v' AND {} ORDER BY c.oid", USER);
    let mut views = match texts(e, conn, &views_sql).await {
        Ok(v) => v,
        Err(_) => texts(e, conn, &simple).await.unwrap_or_default().into_iter().filter(|v| whole || wanted_pg(&cell(v, 0), &cell(v, 1))).collect(),
    };
    if !whole {
        // Views asked for by name.
        let named = texts(e, conn, &simple).await.unwrap_or_default();
        for v in named {
            if wanted_pg(&cell(&v, 0), &cell(&v, 1)) && !views.iter().any(|x| cell(x, 5) == cell(&v, 5)) {
                views.push(v);
            }
        }
        views.sort_by_key(|v| cell(v, 5).parse::<u64>().unwrap_or(0));
    }
    for v in &views {
        let full = q(&cell(v, 0), &cell(v, 1));
        let def = cell(v, 3);
        let def = def.trim().trim_end_matches(';');
        let opts = cell(v, 4);
        let with = if opts.is_empty() { String::new() } else { format!(" WITH ({})", opts) };
        if cell(v, 2) == "m" {
            w(out, &format!("\nCREATE MATERIALIZED VIEW IF NOT EXISTS {}{} AS\n{}\nWITH DATA;\n", full, with, def))?;
            for i in texts(e, conn, &format!("SELECT pg_get_indexdef(indexrelid) FROM pg_index WHERE indrelid = {}", cell(v, 5))).await.unwrap_or_default() {
                let d = cell(&i, 0);
                w(out, &format!("{};\n", d.replacen("CREATE UNIQUE INDEX ", "CREATE UNIQUE INDEX IF NOT EXISTS ", 1).replacen("CREATE INDEX ", "CREATE INDEX IF NOT EXISTS ", 1)))?;
            }
        } else {
            w(out, &format!("\nCREATE OR REPLACE VIEW {}{} AS\n{};\n", full, with, def))?;
        }
        w(out, &pg_rights(conn, &cell(v, 5), &full, "TABLE").await?)?;
        s.views += 1;
    }
    let funcs = texts(e, conn, &format!("SELECT COUNT(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE {} AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')", USER)).await.ok();
    if funcs.as_ref().and_then(|r| r.first()).map(|r| cell(r, 0)).is_some_and(|n| n != "0") {
        s.notes.push("Functions are not in this dump, except those its triggers call (pg_dump on the server includes them).".into());
    }
    Ok(s)
}

async fn dump_sqlite(report: &Report, conn: &mut Conn, out: &mut Out, tables: Option<&[String]>, data: bool, stop: &AtomicBool) -> Result<DumpSummary, String> {
    let e = Engine::Sqlite;
    let mut s = DumpSummary::default();
    let v = texts(e, conn, "SELECT sqlite_version()").await?;
    w(out, &header("SQLite", &cell(&v[0], 0)))?;
    w(out, "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n")?;
    let all = texts(e, conn, "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").await?;
    // A virtual table (full-text search, R*Tree) keeps its data in tables of its own, made with it: those are
    // left out, and its rows written into it instead.
    let virtuals: Vec<String> = all.iter().filter(|r| cell(r, 0) == "table" && cell(r, 3).to_ascii_uppercase().starts_with("CREATE VIRTUAL")).map(|r| cell(r, 1)).collect();
    const SHADOW: [&str; 11] = ["_content", "_segments", "_segdir", "_docsize", "_stat", "_data", "_idx", "_config", "_node", "_rowid", "_parent"];
    let shadow = |n: &str| virtuals.iter().any(|v| SHADOW.iter().any(|x| n == format!("{}{}", v, x)));
    for t in all.iter().filter(|r| cell(r, 0) == "table") {
        let name = cell(t, 1);
        if name.starts_with("sqlite_") || !wanted(tables, &name) || shadow(&name) {
            continue;
        }
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped".into());
        }
        let create = cell(t, 3);
        // Read back into the file it came from, the table is there: made again.
        w(out, &format!("DROP TABLE IF EXISTS {};\n{};\n", ident(e, &name), create))?;
        s.tables += 1;
        if data {
            // Its own columns: not generated ones (hidden 2 and 3), which an INSERT may not name.
            let info = texts(e, conn, &format!("PRAGMA table_xinfo({})", ident(e, &name))).await.unwrap_or_default();
            let cols: Vec<String> = info.iter().filter(|c| cell(c, 6) == "0").map(|c| cell(c, 1)).collect();
            let some_hidden = info.iter().any(|c| cell(c, 6) != "0");
            let sel = if some_hidden && !cols.is_empty() { format!("SELECT {} FROM {}", cols.iter().map(|c| ident(e, c)).collect::<Vec<_>>().join(", "), ident(e, &name)) } else { format!("SELECT * FROM {}", ident(e, &name)) };
            let mut total = s.rows;
            dump_rows(report, e, conn, out, &name, &sel, if some_hidden && !cols.is_empty() { Some(&cols) } else { None }, false, &mut total, stop).await?;
            s.rows = total;
        }
    }
    if data && tables.is_none() && all.iter().any(|r| cell(r, 1) == "sqlite_sequence") {
        w(out, "DELETE FROM sqlite_sequence;\n")?;
        let mut total = s.rows;
        dump_rows(report, e, conn, out, "sqlite_sequence", "SELECT * FROM sqlite_sequence", None, false, &mut total, stop).await?;
    }
    for t in all.iter().filter(|r| cell(r, 0) != "table") {
        if (!wanted(tables, &cell(t, 2)) && tables.is_some()) || shadow(&cell(t, 2)) {
            continue;
        }
        // A view or trigger still there (a trigger on a view, a view of other tables) is made again too.
        let kind = cell(t, 0).to_ascii_uppercase();
        if ["VIEW", "TRIGGER", "INDEX"].contains(&kind.as_str()) {
            w(out, &format!("DROP {} IF EXISTS {};\n", kind, ident(e, &cell(t, 1))))?;
        }
        w(out, &format!("{};\n", cell(t, 3)))?;
        if cell(t, 0) == "view" {
            s.views += 1;
        }
    }
    w(out, "COMMIT;\n")?;
    Ok(s)
}

/// What an import did.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub statements: u64,
    pub failed: u64,
    pub errors: Vec<ImportError>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportError {
    pub line: usize,
    pub message: String,
    pub statement: String,
}

/// Counts what is read from the file (for progress through a .gz too).
struct Counting<R> {
    inner: R,
    read: Arc<AtomicU64>,
}

impl<R: Read> Read for Counting<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.read.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}

fn open_lines(path: &Path, read: Arc<AtomicU64>) -> Result<(Box<dyn BufRead + Send>, u64), String> {
    let mut f = std::fs::File::open(path).map_err(|e| format!("Could not read {}: {}", path.display(), e))?;
    let size = f.metadata().map(|m| m.len()).unwrap_or(0);
    let mut magic = [0u8; 2];
    let gz = f.read(&mut magic).map(|n| n == 2 && magic == [0x1f, 0x8b]).unwrap_or(false);
    drop(f);
    let f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let counted = Counting { inner: f, read };
    Ok(if gz {
        (Box::new(BufReader::with_capacity(256 * 1024, flate2::read::MultiGzDecoder::new(counted))), size)
    } else {
        (Box::new(BufReader::with_capacity(256 * 1024, counted)), size)
    })
}

/// The next line (without its line end), or None at the end.
fn next_line(r: &mut dyn BufRead, buf: &mut Vec<u8>, line_no: usize) -> Result<Option<String>, String> {
    buf.clear();
    let n = r.read_until(b'\n', buf).map_err(|e| format!("Reading the file: {}", e))?;
    if n == 0 {
        return Ok(None);
    }
    while buf.last().is_some_and(|b| *b == b'\n' || *b == b'\r') {
        buf.pop();
    }
    // A UTF-8 byte order mark at the start.
    let start = if line_no == 0 && buf.starts_with(&[0xEF, 0xBB, 0xBF]) { 3 } else { 0 };
    String::from_utf8(buf[start..].to_vec()).map(Some).map_err(|_| format!("Line {} is not UTF-8 text: save the file as UTF-8 and import it again", line_no + 1))
}

/// Run the statements of a .sql file.
/// An import that cannot be read in a transaction: read again without one.
const NO_TRANSACTION: &str = "\u{0}no transaction";

/// Read a .sql file into the database. PostgreSQL and SQLite make tables in a transaction too: there it is all or
/// nothing (a file that fails part way, or is stopped, leaves the database as it was), unless keep_going.
pub(super) async fn import(report: &Report, engine: Engine, conn: &mut Conn, path: &Path, keep_going: bool, stop: &AtomicBool) -> Result<ImportSummary, String> {
    if keep_going || engine == Engine::MySql {
        return import_run(report, engine, conn, path, keep_going, stop, false).await;
    }
    // SQLite checks foreign keys as each table is dropped and made again: off while it is read (in a transaction it cannot be turned off).
    let fk_on = engine == Engine::Sqlite && texts(engine, conn, "PRAGMA foreign_keys").await.ok().and_then(|r| r.first().map(|x| cell(x, 0))).is_some_and(|v| v == "1");
    if fk_on {
        run_statement(engine, conn, "PRAGMA foreign_keys=OFF").await?;
    }
    let r = async {
        run_statement(engine, conn, "BEGIN").await?;
        match import_run(report, engine, conn, path, false, stop, true).await {
            Ok(s) => match run_statement(engine, conn, "COMMIT").await {
                Ok(()) => Ok(s),
                Err(e) => {
                    let _ = run_statement(engine, conn, "ROLLBACK").await;
                    Err(format!("{}\nNothing was changed: the import was rolled back.", e))
                }
            },
            Err(e) => {
                let _ = run_statement(engine, conn, "ROLLBACK").await;
                // CREATE INDEX CONCURRENTLY, VACUUM…: they run outside a transaction only.
                if e.contains("inside a transaction block") || e.contains("within a transaction") {
                    return Err(NO_TRANSACTION.to_string());
                }
                Err(format!("{}\nNothing was changed: the import was rolled back.", e))
            }
        }
    }
    .await;
    if fk_on {
        let _ = run_statement(engine, conn, "PRAGMA foreign_keys=ON").await;
    }
    match r {
        Err(e) if e == NO_TRANSACTION => import_run(report, engine, conn, path, false, stop, false).await,
        other => other,
    }
}

/// BEGIN, COMMIT and the like in a file read in a transaction of FilePilot's own: left out.
fn controls_transaction(statement: &str) -> bool {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"(?is)^\s*(BEGIN(\s+(WORK|TRANSACTION|DEFERRED|IMMEDIATE|EXCLUSIVE))*(\s+(ISOLATION|READ|NOT|DEFERRABLE)\b.*)?|START\s+TRANSACTION\b.*|COMMIT(\s+(WORK|TRANSACTION))?|END(\s+(WORK|TRANSACTION))?|ROLLBACK(\s+(WORK|TRANSACTION))?)\s*;?\s*$").unwrap()).is_match(statement)
}

#[allow(clippy::too_many_arguments)]
async fn import_run(report: &Report, engine: Engine, conn: &mut Conn, path: &Path, keep_going: bool, stop: &AtomicBool, in_transaction: bool) -> Result<ImportSummary, String> {
    let read = Arc::new(AtomicU64::new(0));
    let (mut reader, size) = open_lines(path, read.clone())?;
    let mut buf = Vec::new();
    let mut split = Splitter::new(engine);
    let mut s = ImportSummary::default();
    let mut ticker = Ticker::new(report);
    let mut lines = 0usize;
    loop {
        if stop.load(Ordering::Relaxed) {
            return Err(format!("Stopped after {} statements", s.statements));
        }
        let line = next_line(&mut *reader, &mut buf, lines)?;
        let statements = match &line {
            Some(l) => {
                lines += 1;
                split.line(l)
            }
            None => split.end().into_iter().collect(),
        };
        for st in statements {
            if in_transaction && controls_transaction(&st.sql) {
                s.statements += 1;
                continue;
            }
            if engine == Engine::Postgres && sql::is_copy_from_stdin(&st.sql) {
                let n = copy_in(conn, &st.sql, &mut *reader, &mut buf, &mut lines).await;
                record(&mut s, st.line, &st.sql, n.map(|_| ()), keep_going)?;
                continue;
            }
            let r = run_statement(engine, conn, &st.sql).await;
            record(&mut s, st.line, &st.sql, r, keep_going)?;
            let done = read.load(Ordering::Relaxed);
            let count = s.statements;
            ticker.tick(done, Some(size), || format!("{} statements", count));
        }
        if line.is_none() {
            break;
        }
    }
    report(size, Some(size), format!("{} statements", s.statements));
    Ok(s)
}

fn record(s: &mut ImportSummary, line: usize, statement: &str, r: Result<(), String>, keep_going: bool) -> Result<(), String> {
    match r {
        Ok(()) => {
            s.statements += 1;
            Ok(())
        }
        Err(e) if keep_going => {
            s.failed += 1;
            if s.errors.len() < 50 {
                s.errors.push(ImportError { line, message: e, statement: sql::preview(statement) });
            }
            Ok(())
        }
        Err(e) => Err(format!("Line {}: {}\n{}\n({} statements ran before it)", line, e, sql::preview(statement), s.statements)),
    }
}

type Fut<'a, T> = std::pin::Pin<Box<dyn std::future::Future<Output = T> + Send + 'a>>;

// Boxed as Send: the compiler cannot see through sqlx's executor lifetimes otherwise.
fn run_statement<'a>(engine: Engine, conn: &'a mut Conn, statement: &'a str) -> Fut<'a, Result<(), String>> {
    Box::pin(async move {
        let r = match conn {
            Conn::My(c) => sqlx::Executor::execute(&mut *c, sqlx::raw_sql(statement)).await.map(|_| ()),
            Conn::Pg(c) => sqlx::Executor::execute(&mut *c, sqlx::raw_sql(statement)).await.map(|_| ()),
            Conn::Lite(c) => sqlx::Executor::execute(&mut *c, sqlx::raw_sql(statement)).await.map(|_| ()),
        };
        r.map_err(|e| super::explain(engine, &e))
    })
}

/// The rows after a `COPY … FROM stdin;` statement, up to the line `\.`.
fn copy_in<'a>(conn: &'a mut Conn, statement: &'a str, reader: &'a mut (dyn BufRead + Send), buf: &'a mut Vec<u8>, lines: &'a mut usize) -> Fut<'a, Result<u64, String>> {
    Box::pin(copy_in_inner(conn, statement, reader, buf, lines))
}

async fn copy_in_inner(conn: &mut Conn, statement: &str, reader: &mut (dyn BufRead + Send), buf: &mut Vec<u8>, lines: &mut usize) -> Result<u64, String> {
    let Conn::Pg(c) = conn else { return Err("COPY is for PostgreSQL".into()) };
    let mut copy = c.copy_in_raw(statement).await.map_err(|e| super::explain(Engine::Postgres, &e))?;
    let mut chunk: Vec<u8> = Vec::with_capacity(256 * 1024);
    let mut rows = 0u64;
    loop {
        let Some(l) = next_line(reader, buf, *lines)? else {
            let _ = copy.abort("The file ended inside COPY data").await;
            return Err("The file ended inside COPY data (no \\. line)".into());
        };
        *lines += 1;
        if l == "\\." {
            break;
        }
        chunk.extend_from_slice(l.as_bytes());
        chunk.push(b'\n');
        rows += 1;
        if chunk.len() >= 256 * 1024 {
            copy.send(std::mem::take(&mut chunk)).await.map_err(|e| super::explain(Engine::Postgres, &e))?;
        }
    }
    if !chunk.is_empty() {
        copy.send(chunk).await.map_err(|e| super::explain(Engine::Postgres, &e))?;
    }
    copy.finish().await.map_err(|e| super::explain(Engine::Postgres, &e))?;
    Ok(rows)
}
