//! MongoDB files: exports (JSON, JSON lines, CSV), imports, backups and
//! restores, copies into another deployment, and the backups FilePilot keeps
//! by itself before a change. Files are ones the user picked (or a workflow
//! step was given): the frontend checks that.
//!
//! A backup (.mongo.gz) is gzipped JSON lines: a first line saying what it is,
//! then for each collection a line with its name, kind, options and indexes,
//! then its documents in canonical extended JSON, so every type comes back.

use super::{explain, get, out_doc, pipeline, to_doc, Open};
use crate::commands::database::{list_snapshots_ending, reporter, safe_part, snapshot_dir, Snapshot, KEEP_SNAPSHOTS};
use flate2::read::MultiGzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use futures::TryStreamExt;
use mongodb::bson::{doc, Bson, Document};
use mongodb::Database;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::AppHandle;

type Report<'a> = &'a (dyn Fn(u64, Option<u64>, String) + Send + Sync);

const BATCH: usize = 1000;
pub const BACKUP_KIND: &str = "filepilot-mongodb-backup";

fn writer(path: &str) -> Result<Box<dyn Write + Send>, String> {
    let f = std::fs::File::create(path).map_err(|e| format!("Could not write {}: {}", path, e))?;
    Ok(if path.to_ascii_lowercase().ends_with(".gz") { Box::new(BufWriter::new(GzEncoder::new(f, Compression::default()))) } else { Box::new(BufWriter::new(f)) })
}

fn reader(path: &str) -> Result<Box<dyn BufRead + Send>, String> {
    let mut f = std::fs::File::open(path).map_err(|e| format!("Could not read {}: {}", path, e))?;
    let mut magic = [0u8; 2];
    let n = f.read(&mut magic).map_err(|e| e.to_string())?;
    let f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    Ok(if n == 2 && magic == [0x1f, 0x8b] { Box::new(BufReader::new(MultiGzDecoder::new(f))) } else { Box::new(BufReader::new(f)) })
}

fn stopped(o: &Open) -> Result<(), String> {
    if o.stop.load(Ordering::Relaxed) {
        Err("Stopped".into())
    } else {
        Ok(())
    }
}

/// Relaxed extended JSON (as mongoexport writes it): plain numbers and dates people can read.
fn relaxed(d: Document) -> Value {
    Bson::Document(d).into_relaxed_extjson()
}

/// A value in a CSV cell: text as it is, numbers and booleans as written, anything else as relaxed JSON.
pub fn csv_cell(v: Option<&Bson>) -> String {
    let text = match v {
        None | Some(Bson::Null) | Some(Bson::Undefined) => String::new(),
        Some(Bson::String(s)) => s.clone(),
        Some(Bson::Int32(n)) => n.to_string(),
        Some(Bson::Int64(n)) => n.to_string(),
        Some(Bson::Double(n)) => n.to_string(),
        Some(Bson::Boolean(b)) => b.to_string(),
        Some(Bson::ObjectId(id)) => id.to_hex(),
        Some(Bson::DateTime(d)) => d.try_to_rfc3339_string().unwrap_or_else(|_| d.timestamp_millis().to_string()),
        Some(other) => other.clone().into_relaxed_extjson().to_string(),
    };
    if text.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text
    }
}

/// A value at a dotted path ("customer.name").
pub fn at_path<'a>(d: &'a Document, path: &str) -> Option<&'a Bson> {
    let mut parts = path.split('.');
    let mut cur = d.get(parts.next()?)?;
    for p in parts {
        cur = cur.as_document()?.get(p)?;
    }
    Some(cur)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub filter: Option<Value>,
    pub sort: Option<Value>,
    pub projection: Option<Value>,
    /// Instead of a filter: the documents a pipeline gives.
    pub pipeline: Option<Vec<Value>>,
    /// CSV columns (dotted paths); default: the fields of the first 100 documents.
    pub fields: Option<Vec<String>>,
}

/// The documents of a find (or pipeline) to `path`: json (an array), jsonl (one a line) or csv. A path ending .gz is gzipped.
pub(super) async fn export(report: Report<'_>, o: &Open, db: &str, collection: &str, opts: ExportOptions, format: &str, path: &str) -> Result<u64, String> {
    let coll = o.client.database(db).collection::<Document>(collection);
    let mut cursor = match opts.pipeline {
        Some(p) if !p.is_empty() => {
            let stages = pipeline(p)?;
            if o.read_only && super::writes(&stages) {
                return Err("This connection is read only: the pipeline writes ($out / $merge)".into());
            }
            coll.aggregate(stages).allow_disk_use(true).await
        }
        _ => {
            let mut f = coll.find(super::opt_doc(opts.filter, "The filter")?);
            if let Some(s) = opts.sort.filter(|v| !v.is_null()) {
                f = f.sort(to_doc(s, "The sort")?);
            }
            if let Some(p) = opts.projection.filter(|v| !v.is_null()) {
                f = f.projection(to_doc(p, "The projection")?);
            }
            f.await
        }
    }
    .map_err(|e| explain(&e))?;
    let mut w = writer(path)?;
    let mut n: u64 = 0;
    let io = |e: std::io::Error| e.to_string();
    match format {
        "csv" => {
            // The columns: given, or the fields of the first documents (nested ones as dotted paths, one level).
            let mut first: Vec<Document> = Vec::new();
            while first.len() < 100 {
                match cursor.try_next().await.map_err(|e| explain(&e))? {
                    Some(d) => first.push(d),
                    None => break,
                }
            }
            let fields = match opts.fields.filter(|f| !f.is_empty()) {
                Some(f) => f,
                None => {
                    let mut cols: Vec<String> = Vec::new();
                    for d in &first {
                        for (k, v) in d {
                            let names: Vec<String> = match v {
                                Bson::Document(sub) if !sub.is_empty() => sub.keys().map(|s| format!("{}.{}", k, s)).collect(),
                                _ => vec![k.clone()],
                            };
                            for c in names {
                                if !cols.contains(&c) {
                                    cols.push(c);
                                }
                            }
                        }
                    }
                    cols
                }
            };
            writeln!(w, "{}", fields.iter().map(|f| csv_cell(Some(&Bson::String(f.clone())))).collect::<Vec<_>>().join(",")).map_err(io)?;
            let line = |d: &Document, w: &mut Box<dyn Write + Send>| -> Result<(), String> { writeln!(w, "{}", fields.iter().map(|f| csv_cell(at_path(d, f))).collect::<Vec<_>>().join(",")).map_err(io) };
            for d in &first {
                line(d, &mut w)?;
                n += 1;
            }
            while let Some(d) = cursor.try_next().await.map_err(|e| explain(&e))? {
                stopped(o)?;
                line(&d, &mut w)?;
                n += 1;
                if n % 1000 == 0 {
                    report(n, None, format!("{} documents", n));
                }
            }
        }
        "jsonl" => {
            while let Some(d) = cursor.try_next().await.map_err(|e| explain(&e))? {
                stopped(o)?;
                writeln!(w, "{}", relaxed(d)).map_err(io)?;
                n += 1;
                if n % 1000 == 0 {
                    report(n, None, format!("{} documents", n));
                }
            }
        }
        _ => {
            write!(w, "[").map_err(io)?;
            while let Some(d) = cursor.try_next().await.map_err(|e| explain(&e))? {
                stopped(o)?;
                write!(w, "{}\n{}", if n == 0 { "" } else { "," }, relaxed(d)).map_err(io)?;
                n += 1;
                if n % 1000 == 0 {
                    report(n, None, format!("{} documents", n));
                }
            }
            writeln!(w, "\n]").map_err(io)?;
        }
    }
    w.flush().map_err(io)?;
    drop(w);
    report(n, Some(n), format!("{} documents", n));
    Ok(n)
}

/// A CSV value as the type it looks like (as mongoimport does): numbers, true/false; the rest stays text.
pub fn csv_value(s: &str) -> Bson {
    let t = s.trim();
    if t.is_empty() {
        return Bson::String(String::new());
    }
    if t == "true" || t == "false" {
        return Bson::Boolean(t == "true");
    }
    // Leading zeros (postcodes, phone numbers) stay text.
    let digits = t.trim_start_matches('-');
    if !(digits.len() > 1 && digits.starts_with('0') && !digits.starts_with("0.")) {
        if let Ok(n) = t.parse::<i64>() {
            return if let Ok(small) = i32::try_from(n) { Bson::Int32(small) } else { Bson::Int64(n) };
        }
        if t.contains('.') && t.chars().all(|c| c.is_ascii_digit() || c == '.' || c == '-') {
            if let Ok(f) = t.parse::<f64>() {
                return Bson::Double(f);
            }
        }
    }
    Bson::String(s.to_string())
}

/// Put `v` at a dotted path ("customer.name" makes { customer: { name } }).
pub fn set_path(d: &mut Document, path: &str, v: Bson) {
    match path.split_once('.') {
        None => {
            d.insert(path, v);
        }
        Some((head, rest)) => {
            if !matches!(d.get(head), Some(Bson::Document(_))) {
                d.insert(head, Document::new());
            }
            if let Some(Bson::Document(sub)) = d.get_mut(head) {
                set_path(sub, rest, v);
            }
        }
    }
}

/// The rows of a CSV (or tab or semicolon separated) text: quotes, "" inside them, line ends inside quotes.
pub fn csv_rows(text: &str) -> Vec<Vec<String>> {
    let first = text.lines().next().unwrap_or("");
    let sep = ['\t', ';', ','].into_iter().max_by_key(|c| first.matches(*c).count()).unwrap_or(',');
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    cell.push('"');
                    chars.next();
                } else {
                    quoted = false;
                }
            } else {
                cell.push(c);
            }
        } else if c == '"' && cell.is_empty() {
            quoted = true;
        } else if c == sep {
            row.push(std::mem::take(&mut cell));
        } else if c == '\n' || c == '\r' {
            if c == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut cell));
            if !(row.len() == 1 && row[0].is_empty()) {
                rows.push(std::mem::take(&mut row));
            }
            row.clear();
        } else {
            cell.push(c);
        }
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        rows.push(row);
    }
    rows
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportOptions {
    /// json | jsonl | csv (default: from the file).
    pub format: Option<String>,
    /// insert (default) | upsert: documents with an _id already there are replaced.
    pub mode: Option<String>,
    /// Empty the collection first.
    pub drop_first: Option<bool>,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub documents: u64,
    pub failed: u64,
    pub errors: Vec<Value>,
}

/// Documents of a file (a JSON array, JSON lines, or CSV with a header row) into a collection.
pub(super) async fn import(report: Report<'_>, o: &Open, db: &str, collection: &str, path: &str, opts: ImportOptions) -> Result<ImportSummary, String> {
    if o.read_only {
        return Err("This connection is read only".into());
    }
    let mut text = String::new();
    reader(path)?.read_to_string(&mut text).map_err(|e| format!("Could not read {}: {} (is it text in UTF-8?)", path, e))?;
    let text = text.trim_start_matches('\u{feff}');
    let lower = path.to_ascii_lowercase();
    let format = opts.format.clone().unwrap_or_else(|| {
        if lower.ends_with(".csv") || lower.ends_with(".tsv") || lower.ends_with(".csv.gz") {
            "csv".into()
        } else if text.trim_start().starts_with('[') {
            "json".into()
        } else {
            "jsonl".into()
        }
    });
    let mut summary = ImportSummary::default();
    let mut docs: Vec<(usize, Document)> = Vec::new();
    let bad = |line: usize, message: String, summary: &mut ImportSummary| {
        summary.failed += 1;
        if summary.errors.len() < 50 {
            summary.errors.push(json!({ "line": line, "message": message }));
        }
    };
    match format.as_str() {
        "csv" => {
            let rows = csv_rows(text);
            let mut it = rows.into_iter();
            let header: Vec<String> = it.next().unwrap_or_default().into_iter().map(|h| h.trim().to_string()).collect();
            if header.is_empty() {
                return Err("The CSV file has no header row".into());
            }
            for (i, row) in it.enumerate() {
                let mut d = Document::new();
                for (h, v) in header.iter().zip(row.iter()) {
                    if !h.is_empty() && !v.is_empty() {
                        set_path(&mut d, h, csv_value(v));
                    }
                }
                docs.push((i + 2, d));
            }
        }
        "json" => {
            let all: Value = serde_json::from_str(text).map_err(|e| format!("The file is not a JSON array: {}", e))?;
            let Value::Array(list) = all else { return Err("The file is not a JSON array [ … ]".into()) };
            for (i, v) in list.into_iter().enumerate() {
                match to_doc(v, "A document") {
                    Ok(d) => docs.push((i + 1, d)),
                    Err(e) => bad(i + 1, e, &mut summary),
                }
            }
        }
        _ => {
            for (i, line) in text.lines().enumerate() {
                if line.trim().is_empty() {
                    continue;
                }
                match serde_json::from_str::<Value>(line).map_err(|e| e.to_string()).and_then(|v| to_doc(v, "A document")) {
                    Ok(d) => docs.push((i + 1, d)),
                    Err(e) => bad(i + 1, e, &mut summary),
                }
            }
        }
    }
    let coll = o.client.database(db).collection::<Document>(collection);
    if opts.drop_first == Some(true) {
        coll.delete_many(doc! {}).await.map_err(|e| explain(&e))?;
    }
    let total = docs.len() as u64;
    let upsert = opts.mode.as_deref() == Some("upsert");
    for chunk in docs.chunks(BATCH) {
        stopped(o)?;
        if upsert {
            for (line, d) in chunk {
                let r = match d.get("_id") {
                    Some(id) => coll.replace_one(doc! { "_id": id.clone() }, d.clone()).upsert(true).await.map(|_| ()),
                    None => coll.insert_one(d.clone()).await.map(|_| ()),
                };
                match r {
                    Ok(()) => summary.documents += 1,
                    Err(e) => bad(*line, explain(&e), &mut summary),
                }
            }
        } else {
            let batch: Vec<Document> = chunk.iter().map(|(_, d)| d.clone()).collect();
            match coll.insert_many(batch).ordered(false).await {
                Ok(r) => summary.documents += r.inserted_ids.len() as u64,
                Err(e) => {
                    // Some went in: the others are listed with their line.
                    if let mongodb::error::ErrorKind::InsertMany(m) = e.kind.as_ref() {
                        let errors = m.write_errors.as_deref().unwrap_or(&[]);
                        summary.documents += (chunk.len() - errors.len()) as u64;
                        for w in errors {
                            bad(chunk.get(w.index).map(|c| c.0).unwrap_or(0), w.message.clone(), &mut summary);
                        }
                    } else {
                        return Err(explain(&e));
                    }
                }
            }
        }
        report(summary.documents + summary.failed, Some(total), format!("{} of {} documents", summary.documents + summary.failed, total));
    }
    Ok(summary)
}

/// The collections of `db` to back up or copy: their listCollections entries (system collections left out).
async fn collection_specs(database: &Database, only: &Option<Vec<String>>) -> Result<Vec<Document>, String> {
    let r = database
        .run_command(doc! { "listCollections": 1, "authorizedCollections": true, "nameOnly": false, "cursor": { "batchSize": 10000 } })
        .await
        .map_err(|e| explain(&e))?;
    let batch = r.get_document("cursor").and_then(|c| c.get_array("firstBatch")).cloned().unwrap_or_default();
    let mut specs: Vec<Document> = batch
        .into_iter()
        .filter_map(|b| b.as_document().cloned())
        .filter(|d| d.get_str("name").map(|n| !n.starts_with("system.")).unwrap_or(false))
        .filter(|d| only.as_ref().is_none_or(|o| d.get_str("name").map(|n| o.iter().any(|x| x == n)).unwrap_or(false)))
        .collect();
    // Collections before views (a view may read from one).
    specs.sort_by_key(|d| d.get_str("type").ok() == Some("view"));
    Ok(specs)
}

async fn index_specs(database: &Database, name: &str) -> Vec<Document> {
    let Ok(mut cursor) = database.collection::<Document>(name).list_indexes().await else { return vec![] };
    let mut out = Vec::new();
    while let Ok(Some(ix)) = cursor.try_next().await {
        if let Ok(mut d) = mongodb::bson::to_document(&ix) {
            if d.get_str("name").ok() == Some("_id_") {
                continue;
            }
            d.remove("v");
            d.remove("ns");
            out.push(d);
        }
    }
    out
}

/// Make a collection (or view) again as `spec` says, after dropping one there; then its indexes.
async fn make_collection(database: &Database, spec: &Document, drop_first: bool) -> Result<(), String> {
    let name = spec.get_str("name").map_err(|_| "A collection without a name".to_string())?;
    if drop_first {
        database.collection::<Document>(name).drop().await.map_err(|e| explain(&e))?;
    }
    let mut create = doc! { "create": name };
    if let Ok(options) = spec.get_document("options") {
        for (k, v) in options {
            create.insert(k.clone(), v.clone());
        }
    }
    match database.run_command(create).await {
        Ok(_) => Ok(()),
        // Already there (not dropped): keep it.
        Err(e) if e.to_string().contains("already exists") || e.to_string().contains("NamespaceExists") => Ok(()),
        Err(e) => Err(format!("Could not make {}: {}", name, explain(&e))),
    }
}

async fn make_indexes(database: &Database, name: &str, indexes: &[Document], notes: &mut Vec<String>) {
    if indexes.is_empty() {
        return;
    }
    let cmd = doc! { "createIndexes": name, "indexes": indexes.iter().cloned().map(Bson::Document).collect::<Vec<_>>() };
    if let Err(e) = database.run_command(cmd).await {
        notes.push(format!("The indexes of {} could not all be made: {}", name, explain(&e)));
    }
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub collections: u64,
    pub views: u64,
    pub documents: u64,
    pub indexes: u64,
    pub notes: Vec<String>,
}

/// Back `db` (some collections; with `filter`, only those documents of one collection) up into `path` (.mongo.gz).
pub(super) async fn backup(report: Report<'_>, o: &Open, db: &str, only: Option<Vec<String>>, filter: Option<Value>, path: &str) -> Result<BackupSummary, String> {
    let database = o.client.database(db);
    let specs = collection_specs(&database, &only).await?;
    let partial = filter.as_ref().is_some_and(|f| !f.is_null());
    let filter_doc = super::opt_doc(filter, "The filter")?;
    let mut w = writer(path)?;
    let io = |e: std::io::Error| e.to_string();
    writeln!(w, "{}", json!({ "kind": BACKUP_KIND, "version": 1, "database": db, "partial": partial, "made": chrono::Utc::now().to_rfc3339() })).map_err(io)?;
    let mut s = BackupSummary::default();
    for spec in specs {
        stopped(o)?;
        let name = spec.get_str("name").unwrap_or_default().to_string();
        let view = spec.get_str("type").ok() == Some("view");
        let indexes = if view { vec![] } else { index_specs(&database, &name).await };
        s.indexes += indexes.len() as u64;
        let mut header = Map::new();
        header.insert("collection".into(), json!(name));
        header.insert("spec".into(), out_doc(spec.clone()));
        header.insert("indexes".into(), Value::Array(indexes.into_iter().map(out_doc).collect()));
        writeln!(w, "{}", Value::Object(header)).map_err(io)?;
        if view {
            s.views += 1;
            continue;
        }
        s.collections += 1;
        let mut cursor = database.collection::<Document>(&name).find(filter_doc.clone()).await.map_err(|e| explain(&e))?;
        let mut n = 0u64;
        while let Some(d) = cursor.try_next().await.map_err(|e| explain(&e))? {
            stopped(o)?;
            writeln!(w, "{}", json!({ "d": out_doc(d) })).map_err(io)?;
            n += 1;
            s.documents += 1;
            if n % 2000 == 0 {
                report(s.documents, None, format!("{}: {} documents", name, n));
            }
        }
    }
    w.flush().map_err(io)?;
    drop(w);
    report(s.documents, Some(s.documents), format!("{} documents", s.documents));
    Ok(s)
}

/// Put a backup back into `db`: its collections are dropped and made again (a partial backup, of some
/// documents, puts only those back, by their _id).
pub(super) async fn restore(report: Report<'_>, o: &Open, db: &str, path: &str) -> Result<BackupSummary, String> {
    if o.read_only {
        return Err("This connection is read only".into());
    }
    let mut lines = reader(path)?.lines();
    let first = lines.next().ok_or("The file is empty")?.map_err(|e| e.to_string())?;
    let head: Value = serde_json::from_str(&first).map_err(|_| "This is not a FilePilot MongoDB backup".to_string())?;
    if head.get("kind").and_then(Value::as_str) != Some(BACKUP_KIND) {
        return Err("This is not a FilePilot MongoDB backup (.mongo.gz)".into());
    }
    let partial = head.get("partial").and_then(Value::as_bool).unwrap_or(false);
    let database = o.client.database(db);
    let mut s = BackupSummary::default();
    let mut current: Option<String> = None;
    let mut pending_indexes: Vec<(String, Vec<Document>)> = Vec::new();
    let mut batch: Vec<Document> = Vec::new();
    async fn flush(database: &Database, name: &str, batch: &mut Vec<Document>, partial: bool, s: &mut BackupSummary) -> Result<(), String> {
        if batch.is_empty() {
            return Ok(());
        }
        let coll = database.collection::<Document>(name);
        if partial {
            for d in batch.drain(..) {
                let id = d.get("_id").cloned().ok_or("A document without _id in a partial backup")?;
                coll.replace_one(doc! { "_id": id }, d).upsert(true).await.map_err(|e| explain(&e))?;
                s.documents += 1;
            }
        } else {
            let n = batch.len() as u64;
            coll.insert_many(std::mem::take(batch)).ordered(false).await.map_err(|e| format!("{}: {}", name, explain(&e)))?;
            s.documents += n;
        }
        Ok(())
    }
    for line in lines {
        stopped(o)?;
        let line = line.map_err(|e| e.to_string())?;
        if line.trim().is_empty() {
            continue;
        }
        let v: Value = serde_json::from_str(&line).map_err(|e| format!("A damaged line in the backup: {}", e))?;
        if let Some(d) = v.get("d") {
            let name = current.clone().ok_or("Documents before their collection in the backup")?;
            batch.push(to_doc(d.clone(), "A document")?);
            if batch.len() >= BATCH {
                flush(&database, &name, &mut batch, partial, &mut s).await?;
                report(s.documents, None, format!("{}: {} documents", name, s.documents));
            }
        } else if let Some(name) = v.get("collection").and_then(Value::as_str) {
            if let Some(prev) = current.take() {
                flush(&database, &prev, &mut batch, partial, &mut s).await?;
            }
            let spec = to_doc(v.get("spec").cloned().unwrap_or(json!({ "name": name })), "A collection")?;
            let view = spec.get_str("type").ok() == Some("view");
            if !partial {
                make_collection(&database, &spec, true).await?;
                let indexes: Vec<Document> = v.get("indexes").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter_map(|i| to_doc(i, "An index").ok()).collect();
                s.indexes += indexes.len() as u64;
                pending_indexes.push((name.to_string(), indexes));
            }
            if view {
                s.views += 1;
            } else {
                s.collections += 1;
            }
            current = Some(name.to_string());
        }
    }
    if let Some(prev) = current.take() {
        flush(&database, &prev, &mut batch, partial, &mut s).await?;
    }
    // Indexes after the documents: faster, and a unique one fails only on the data itself.
    for (name, indexes) in pending_indexes {
        make_indexes(&database, &name, &indexes, &mut s.notes).await;
    }
    report(s.documents, Some(s.documents), format!("{} documents", s.documents));
    Ok(s)
}

/// Copy collections of `from_db` (all, or some) into `to_db` of another connection (or the same):
/// those there with the same names are dropped and made again.
pub(super) async fn copy(report: Report<'_>, from: &Open, to: &Open, from_db: &str, to_db: &str, only: Option<Vec<String>>) -> Result<BackupSummary, String> {
    if to.read_only {
        return Err("The connection copied into is read only".into());
    }
    let source = from.client.database(from_db);
    let target = to.client.database(to_db);
    let mut s = BackupSummary::default();
    let specs = collection_specs(&source, &only).await?;
    for spec in &specs {
        stopped(to)?;
        let name = spec.get_str("name").unwrap_or_default().to_string();
        make_collection(&target, spec, true).await?;
        if spec.get_str("type").ok() == Some("view") {
            s.views += 1;
            continue;
        }
        s.collections += 1;
        let mut cursor = source.collection::<Document>(&name).find(doc! {}).await.map_err(|e| explain(&e))?;
        let into = target.collection::<Document>(&name);
        let mut batch = Vec::new();
        while let Some(d) = cursor.try_next().await.map_err(|e| explain(&e))? {
            stopped(to)?;
            batch.push(d);
            if batch.len() >= BATCH {
                s.documents += batch.len() as u64;
                into.insert_many(std::mem::take(&mut batch)).ordered(false).await.map_err(|e| format!("{}: {}", name, explain(&e)))?;
                report(s.documents, None, format!("{}: {} documents", name, s.documents));
            }
        }
        if !batch.is_empty() {
            s.documents += batch.len() as u64;
            into.insert_many(batch).ordered(false).await.map_err(|e| format!("{}: {}", name, explain(&e)))?;
        }
        let indexes = index_specs(&source, &name).await;
        s.indexes += indexes.len() as u64;
        make_indexes(&target, &name, &indexes, &mut s.notes).await;
    }
    report(s.documents, Some(s.documents), format!("{} documents", s.documents));
    Ok(s)
}

fn start(o: &Arc<Open>) {
    o.stop.store(false, Ordering::Relaxed);
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn mongo_export(app: AppHandle, owner: String, handle: String, db: String, collection: String, options: Option<ExportOptions>, format: String, path: String) -> Result<u64, String> {
    let o = get(&owner, &handle)?;
    start(&o);
    export(&reporter(&app, &handle), &o, &db, &collection, options.unwrap_or_default(), &format, &path).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn mongo_import(app: AppHandle, owner: String, handle: String, db: String, collection: String, path: String, options: Option<ImportOptions>) -> Result<ImportSummary, String> {
    let o = get(&owner, &handle)?;
    start(&o);
    import(&reporter(&app, &handle), &o, &db, &collection, &path, options.unwrap_or_default()).await
}

#[tauri::command]
pub async fn mongo_backup(app: AppHandle, owner: String, handle: String, db: String, collections: Option<Vec<String>>, path: String) -> Result<BackupSummary, String> {
    let o = get(&owner, &handle)?;
    start(&o);
    backup(&reporter(&app, &handle), &o, &db, collections, None, &path).await
}

#[tauri::command]
pub async fn mongo_restore(app: AppHandle, owner: String, handle: String, db: String, path: String) -> Result<BackupSummary, String> {
    let o = get(&owner, &handle)?;
    start(&o);
    restore(&reporter(&app, &handle), &o, &db, &path).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn mongo_copy(app: AppHandle, owner: String, from: String, to: String, from_db: String, to_db: String, collections: Option<Vec<String>>) -> Result<BackupSummary, String> {
    let a = get(&owner, &from)?;
    let b = get(&owner, &to)?;
    start(&b);
    copy(&reporter(&app, &to), &a, &b, &from_db, &to_db, collections).await
}

const SNAPSHOT_END: &str = ".mongo.gz";

/// Back up into FilePilot's own folder (no question asked), before a change: a whole database, some
/// collections, or (with `filter`, one collection) only the documents about to change. The newest 20 are kept.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn mongo_snapshot(app: AppHandle, owner: String, handle: String, name: String, db: String, label: Option<String>, collections: Option<Vec<String>>, filter: Option<Value>) -> Result<Snapshot, String> {
    let o = get(&owner, &handle)?;
    let dir = snapshot_dir(&owner, &name);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not make the backups folder: {}", e))?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let path = dir.join(format!("{}--{}{}", stamp, safe_part(label.as_deref().unwrap_or("backup")), SNAPSHOT_END));
    start(&o);
    backup(&reporter(&app, &handle), &o, &db, collections, filter, &path.to_string_lossy()).await?;
    for old in list_snapshots_ending(&dir, SNAPSHOT_END).into_iter().skip(KEEP_SNAPSHOTS) {
        let _ = std::fs::remove_file(old.path);
    }
    list_snapshots_ending(&dir, SNAPSHOT_END).into_iter().find(|s| Path::new(&s.path) == path).ok_or_else(|| "The backup was not written".into())
}

#[tauri::command]
pub async fn mongo_snapshots(owner: String, name: String) -> Result<Vec<Snapshot>, String> {
    Ok(list_snapshots_ending(&snapshot_dir(&owner, &name), SNAPSHOT_END))
}

/// Put one of those backups back (by its file name in the folder of `name`).
#[tauri::command]
pub async fn mongo_restore_snapshot(app: AppHandle, owner: String, handle: String, name: String, db: String, file: String) -> Result<BackupSummary, String> {
    let o = get(&owner, &handle)?;
    let dir = snapshot_dir(&owner, &name);
    let path = dir.join(&file);
    // Only a file of that folder.
    if file.contains(['/', '\\']) || file.contains("..") || !file.ends_with(SNAPSHOT_END) || !path.is_file() {
        return Err("That backup is not there".into());
    }
    start(&o);
    restore(&reporter(&app, &handle), &o, &db, &path.to_string_lossy()).await
}
