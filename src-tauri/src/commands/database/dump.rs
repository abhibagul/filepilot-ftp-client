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
                let sel = format!("SELECT * FROM {}", ident(e, &name));
                let mut total = s.rows;
                dump_rows(report, e, conn, out, &name, &sel, None, false, &mut total, stop).await?;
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
    let mut s = DumpSummary::default();
    let v = texts(e, conn, "SELECT current_setting('server_version')").await?;
    w(out, &header("PostgreSQL", &cell(&v[0], 0)))?;
    w(out, "SET client_encoding = 'UTF8';\nSET standard_conforming_strings = on;\nSET check_function_bodies = false;\nSET client_min_messages = warning;\n\n")?;
    texts(e, conn, "SET TIME ZONE 'UTC'").await.ok();
    w(out, "SET TIME ZONE 'UTC';\n\n")?;
    let q = |n: &str, t: &str| format!("{}.{}", ident(e, n), ident(e, t));
    let lit = |x: &str| values::dump_string(e, x);
    const USER: &str = "n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%'";

    for ext in texts(e, conn, "SELECT extname FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY 1").await.unwrap_or_default() {
        w(out, &format!("CREATE EXTENSION IF NOT EXISTS {};\n", ident(e, &cell(&ext, 0))))?;
    }
    let schemas = texts(e, conn, &format!("SELECT n.nspname FROM pg_namespace n WHERE {} AND n.nspname <> 'public' ORDER BY 1", USER)).await?;
    for sc in &schemas {
        w(out, &format!("CREATE SCHEMA IF NOT EXISTS {};\n", ident(e, &cell(sc, 0))))?;
    }
    let enums = texts(e, conn, &format!("SELECT n.nspname, t.typname, string_agg(quote_literal(en.enumlabel), ', ' ORDER BY en.enumsortorder) FROM pg_type t JOIN pg_enum en ON en.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace WHERE {} GROUP BY 1, 2 ORDER BY 1, 2", USER)).await.unwrap_or_default();
    for en in &enums {
        w(out, &format!("CREATE TYPE {} AS ENUM ({});\n", q(&cell(en, 0), &cell(en, 1)), cell(en, 2)))?;
    }
    // Sequences: those a serial column owns ('a') are made here; identity ones ('i') come with their table.
    let seqs = texts(
        e,
        conn,
        "SELECT s.schemaname, s.sequencename, s.data_type::text, s.start_value, s.increment_by, s.min_value, s.max_value, s.cycle, s.last_value, d.deptype, tn.nspname, t.relname, a.attname \
         FROM pg_sequences s JOIN pg_namespace n ON n.nspname = s.schemaname JOIN pg_class c ON c.relname = s.sequencename AND c.relnamespace = n.oid \
         LEFT JOIN pg_depend d ON d.objid = c.oid AND d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i') \
         LEFT JOIN pg_class t ON t.oid = d.refobjid LEFT JOIN pg_namespace tn ON tn.oid = t.relnamespace \
         LEFT JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid ORDER BY 1, 2",
    )
    .await
    .unwrap_or_default();
    for sq in seqs.iter().filter(|r| cell(r, 9) != "i") {
        w(
            out,
            &format!(
                "CREATE SEQUENCE IF NOT EXISTS {} AS {} START WITH {} INCREMENT BY {} MINVALUE {} MAXVALUE {}{};\n",
                q(&cell(sq, 0), &cell(sq, 1)),
                cell(sq, 2),
                cell(sq, 3),
                cell(sq, 4),
                cell(sq, 5),
                cell(sq, 6),
                if cell(sq, 7) == "true" { " CYCLE" } else { "" }
            ),
        )?;
    }
    w(out, "\n")?;

    let list = texts(e, conn, &format!("SELECT n.nspname, c.relname, c.oid::bigint FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p') AND {} ORDER BY 1, 2", USER)).await?;
    let mut later: Vec<String> = Vec::new();
    for t in &list {
        let (schema, name, oid) = (cell(t, 0), cell(t, 1), cell(t, 2));
        let shown = if schema == "public" { name.clone() } else { format!("{}.{}", schema, name) };
        if !(wanted(tables, &shown) || wanted(tables, &name)) {
            continue;
        }
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped".into());
        }
        let full = q(&schema, &name);
        let cols = match texts(e, conn, &format!("SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid), a.attidentity, a.attgenerated FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = {} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum", oid)).await {
            Ok(c) => c,
            // Before PostgreSQL 12: no generated columns.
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
        w(out, &format!("--\n-- Table {}\n--\n\nDROP TABLE IF EXISTS {} CASCADE;\nCREATE TABLE {} (\n{}\n);\n\n", shown, full, full, defs.join(",\n")))?;
        s.tables += 1;
        if data && !plain_cols.is_empty() {
            let sel = format!("SELECT {} FROM {}", plain_cols.iter().map(|c| ident(e, c)).collect::<Vec<_>>().join(", "), full);
            let mut total = s.rows;
            dump_rows(report, e, conn, out, &format!("{}.{}", schema, name), &sel, Some(&plain_cols), always_identity, &mut total, stop).await?;
            s.rows = total;
            w(out, "\n")?;
        }
        // Keys, unique and check constraints now; foreign keys once every table is there.
        let cons = texts(e, conn, &format!("SELECT conname, pg_get_constraintdef(oid), contype FROM pg_constraint WHERE conrelid = {} AND contype IN ('p', 'u', 'c', 'x', 'f') ORDER BY contype <> 'p', conname", oid)).await.unwrap_or_default();
        for c in &cons {
            let stmt = format!("ALTER TABLE ONLY {} ADD CONSTRAINT {} {};\n", full, ident(e, &cell(c, 0)), cell(c, 1));
            if cell(c, 2) == "f" {
                later.push(stmt);
            } else {
                w(out, &stmt)?;
            }
        }
        let idx = texts(e, conn, &format!("SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i WHERE i.indrelid = {} AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = i.indexrelid)", oid)).await.unwrap_or_default();
        for i in &idx {
            w(out, &format!("{};\n", cell(i, 0)))?;
        }
        w(out, "\n")?;
    }
    for f in &later {
        w(out, f)?;
    }
    // Sequences carry on from where they were.
    for sq in &seqs {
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
    let views = texts(e, conn, &format!("SELECT n.nspname, c.relname, pg_get_viewdef(c.oid) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'v' AND {} ORDER BY c.oid", USER)).await.unwrap_or_default();
    for v in &views {
        if tables.is_some() && !wanted(tables, &cell(v, 1)) {
            continue;
        }
        w(out, &format!("\nCREATE OR REPLACE VIEW {} AS\n{}\n", q(&cell(v, 0), &cell(v, 1)), cell(v, 2).trim_end()))?;
        s.views += 1;
    }
    let funcs = texts(e, conn, &format!("SELECT COUNT(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE {} AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')", USER)).await.ok();
    if funcs.as_ref().and_then(|r| r.first()).map(|r| cell(r, 0)).is_some_and(|n| n != "0") {
        s.notes.push("Functions and triggers are not in this dump (pg_dump on the server includes them).".into());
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
    for t in all.iter().filter(|r| cell(r, 0) == "table") {
        let name = cell(t, 1);
        if name.starts_with("sqlite_") || !wanted(tables, &name) {
            continue;
        }
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped".into());
        }
        let create = cell(t, 3);
        w(out, &format!("{};\n", create))?;
        s.tables += 1;
        if data && !create.to_ascii_uppercase().starts_with("CREATE VIRTUAL") {
            let mut total = s.rows;
            dump_rows(report, e, conn, out, &name, &format!("SELECT * FROM {}", ident(e, &name)), None, false, &mut total, stop).await?;
            s.rows = total;
        }
    }
    if data && tables.is_none() && all.iter().any(|r| cell(r, 1) == "sqlite_sequence") {
        w(out, "DELETE FROM sqlite_sequence;\n")?;
        let mut total = s.rows;
        dump_rows(report, e, conn, out, "sqlite_sequence", "SELECT * FROM sqlite_sequence", None, false, &mut total, stop).await?;
    }
    for t in all.iter().filter(|r| cell(r, 0) != "table") {
        if !wanted(tables, &cell(t, 2)) && tables.is_some() {
            continue;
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
pub(super) async fn import(report: &Report, engine: Engine, conn: &mut Conn, path: &Path, keep_going: bool, stop: &AtomicBool) -> Result<ImportSummary, String> {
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
