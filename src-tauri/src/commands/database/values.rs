//! Values read from a database as JSON for a plugin, and as SQL literals
//! for dumps. Queries run as plain text (MySQL's text protocol, PostgreSQL's
//! simple queries), so every value arrives as text the server wrote.

use super::sql;
use super::Engine;
use base64::Engine as _;
use serde_json::{json, Value};
use sqlx::{Column, Row, TypeInfo, ValueRef};

/// Longest text a cell gives whole; longer text comes cut, with its size.
pub const MAX_CELL: usize = 256 * 1024;

/// A column of a result: its name and the database's name for its type.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct DbColumn {
    pub name: String,
    #[serde(rename = "type")]
    pub type_name: String,
}

/// What a value is, for JSON and for literals.
#[derive(Debug, PartialEq)]
pub enum Cell {
    Null,
    Int(String),
    Float(String),
    Bool(bool),
    Text(String),
    Bytes(Vec<u8>),
    /// Kept as text, written as a number in SQL (DECIMAL, NUMERIC).
    Decimal(String),
}

fn is_int_type(t: &str) -> bool {
    let t = t.to_ascii_uppercase();
    ["TINYINT", "SMALLINT", "MEDIUMINT", "INT", "INTEGER", "BIGINT", "INT2", "INT4", "INT8", "YEAR", "SERIAL", "BIGSERIAL", "OID"].iter().any(|k| t == *k || t.starts_with(&format!("{} ", k)))
}

fn is_float_type(t: &str) -> bool {
    matches!(t.to_ascii_uppercase().as_str(), "FLOAT" | "DOUBLE" | "REAL" | "FLOAT4" | "FLOAT8" | "DOUBLE PRECISION")
}

fn is_decimal_type(t: &str) -> bool {
    matches!(t.to_ascii_uppercase().as_str(), "DECIMAL" | "NUMERIC" | "NEWDECIMAL")
}

fn is_binary_type(t: &str) -> bool {
    matches!(t.to_ascii_uppercase().as_str(), "BLOB" | "TINYBLOB" | "MEDIUMBLOB" | "LONGBLOB" | "BINARY" | "VARBINARY" | "BIT" | "GEOMETRY" | "BYTEA")
}

/// Text that reads as text: valid UTF-8 without control characters other than tab and line ends.
fn readable(b: &[u8]) -> Option<&str> {
    let s = std::str::from_utf8(b).ok()?;
    if s.chars().any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r')) {
        None
    } else {
        Some(s)
    }
}

/// A MySQL value (text protocol: the bytes the server sent) of type `t`.
pub fn mysql_cell(t: &str, bytes: Option<&[u8]>) -> Cell {
    let Some(b) = bytes else { return Cell::Null };
    if is_binary_type(t) {
        // _bin text columns are flagged binary too: text that reads as text stays text.
        return match readable(b) {
            Some(s) if !t.eq_ignore_ascii_case("BIT") && !t.eq_ignore_ascii_case("GEOMETRY") => Cell::Text(s.to_string()),
            _ => Cell::Bytes(b.to_vec()),
        };
    }
    let s = String::from_utf8_lossy(b).into_owned();
    if t.eq_ignore_ascii_case("BOOLEAN") {
        return Cell::Int(s);
    }
    if is_int_type(t) {
        return Cell::Int(s);
    }
    if is_float_type(t) {
        return Cell::Float(s);
    }
    if is_decimal_type(t) {
        return Cell::Decimal(s);
    }
    Cell::Text(s)
}

/// A PostgreSQL value (text format) of type `t`.
pub fn pg_cell(t: &str, text: Option<&str>) -> Cell {
    let Some(s) = text else { return Cell::Null };
    let up = t.to_ascii_uppercase();
    match up.as_str() {
        "BOOL" => Cell::Bool(s == "t"),
        "BYTEA" => match s.strip_prefix("\\x").and_then(|h| hex::decode(h).ok()) {
            Some(b) => Cell::Bytes(b),
            None => Cell::Text(s.to_string()),
        },
        _ if is_int_type(&up) => Cell::Int(s.to_string()),
        _ if is_float_type(&up) => Cell::Float(s.to_string()),
        _ if is_decimal_type(&up) => Cell::Decimal(s.to_string()),
        _ => Cell::Text(s.to_string()),
    }
}

/// The value of column `i` of a row of `engine`.
pub fn cell_of<R: Row>(engine: Engine, row: &R, i: usize) -> Cell
where
    usize: sqlx::ColumnIndex<R>,
    for<'r> &'r [u8]: sqlx::Decode<'r, R::Database>,
    for<'r> &'r str: sqlx::Decode<'r, R::Database>,
    for<'r> i64: sqlx::Decode<'r, R::Database>,
    for<'r> f64: sqlx::Decode<'r, R::Database>,
{
    let Ok(raw) = row.try_get_raw(i) else { return Cell::Null };
    if raw.is_null() {
        return Cell::Null;
    }
    let t = raw.type_info().name().to_string();
    match engine {
        Engine::MySql => mysql_cell(&t, <&[u8] as sqlx::Decode<R::Database>>::decode(raw).ok()),
        Engine::Postgres => pg_cell(&t, <&str as sqlx::Decode<R::Database>>::decode(raw).ok()),
        Engine::Sqlite => match t.as_str() {
            // The value's own storage class.
            "INTEGER" => <i64 as sqlx::Decode<R::Database>>::decode(raw).map(|v| Cell::Int(v.to_string())).unwrap_or(Cell::Null),
            "REAL" => <f64 as sqlx::Decode<R::Database>>::decode(raw).map(|v| Cell::Float(format_float(v))).unwrap_or(Cell::Null),
            "BLOB" => <&[u8] as sqlx::Decode<R::Database>>::decode(raw).map(|b| Cell::Bytes(b.to_vec())).unwrap_or(Cell::Null),
            _ => <&str as sqlx::Decode<R::Database>>::decode(raw).map(|s| Cell::Text(s.to_string())).unwrap_or(Cell::Null),
        },
    }
}

fn format_float(v: f64) -> String {
    if v.is_finite() && v == v.trunc() && v.abs() < 1e15 {
        format!("{:.1}", v)
    } else {
        v.to_string()
    }
}

/// The columns of a row.
pub fn columns_of<R: Row>(row: &R) -> Vec<DbColumn> {
    row.columns().iter().map(|c| DbColumn { name: c.name().to_string(), type_name: c.type_info().name().to_string() }).collect()
}

/// A value for a plugin: numbers as numbers when JSON holds them exactly,
/// other values as text; binary data as {"$bytes": base64, "size": n};
/// long text cut, as {"$text": start, "size": n}.
pub fn to_json(cell: &Cell) -> Value {
    match cell {
        Cell::Null => Value::Null,
        Cell::Bool(b) => Value::Bool(*b),
        Cell::Int(s) => match s.parse::<i64>() {
            Ok(n) if n.unsigned_abs() <= (1u64 << 53) => json!(n),
            _ => Value::String(s.clone()),
        },
        Cell::Float(s) => match s.parse::<f64>() {
            Ok(f) if f.is_finite() => json!(f),
            _ => Value::String(s.clone()),
        },
        Cell::Decimal(s) => Value::String(s.clone()),
        Cell::Text(s) if s.len() > MAX_CELL => {
            let mut end = MAX_CELL;
            while !s.is_char_boundary(end) {
                end -= 1;
            }
            json!({ "$text": &s[..end], "size": s.len() })
        }
        Cell::Text(s) => Value::String(s.clone()),
        Cell::Bytes(b) => {
            let shown = &b[..b.len().min(MAX_CELL)];
            json!({ "$bytes": base64::engine::general_purpose::STANDARD.encode(shown), "size": b.len() })
        }
    }
}

/// A value as a literal of `engine`, for a dump or INSERT export.
pub fn to_literal(engine: Engine, cell: &Cell) -> String {
    match cell {
        Cell::Null => "NULL".into(),
        Cell::Bool(b) => match engine {
            Engine::Postgres => (if *b { "true" } else { "false" }).into(),
            _ => (if *b { "1" } else { "0" }).into(),
        },
        Cell::Int(s) | Cell::Decimal(s) if looks_numeric(s) => s.clone(),
        Cell::Float(s) if looks_numeric(s) => s.clone(),
        Cell::Int(s) | Cell::Decimal(s) | Cell::Float(s) | Cell::Text(s) => dump_string(engine, s),
        Cell::Bytes(b) => match engine {
            Engine::MySql if b.is_empty() => "''".into(),
            Engine::MySql => format!("0x{}", hex::encode(b)),
            // Dumps set standard_conforming_strings on: '\x…' is read as written.
            Engine::Postgres => format!("'\\x{}'", hex::encode(b)),
            Engine::Sqlite => sql::bytes_literal(engine, b),
        },
    }
}

fn looks_numeric(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_digit() || matches!(c, '-' | '+' | '.' | 'e' | 'E')) && s.chars().any(|c| c.is_ascii_digit())
}

/// A string in a dump, written the way each database's own dump tool
/// writes it (readable, and read back the same).
pub fn dump_string(engine: Engine, s: &str) -> String {
    match engine {
        Engine::MySql => {
            let mut out = String::with_capacity(s.len() + 2);
            out.push('\'');
            for c in s.chars() {
                match c {
                    '\0' => out.push_str("\\0"),
                    '\'' => out.push_str("\\'"),
                    '"' => out.push_str("\\\""),
                    '\x08' => out.push_str("\\b"),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    '\x1a' => out.push_str("\\Z"),
                    '\\' => out.push_str("\\\\"),
                    c => out.push(c),
                }
            }
            out.push('\'');
            out
        }
        // With standard_conforming_strings on (the dump sets it), and SQLite: '' is the only escape.
        Engine::Postgres | Engine::Sqlite => format!("'{}'", s.replace('\'', "''")),
    }
}

/// A value as CSV text (RFC 4180); binary data as hex.
pub fn to_csv(cell: &Cell) -> String {
    let s = match cell {
        Cell::Null => return String::new(),
        Cell::Bool(b) => (if *b { "true" } else { "false" }).to_string(),
        Cell::Int(s) | Cell::Float(s) | Cell::Decimal(s) | Cell::Text(s) => s.clone(),
        Cell::Bytes(b) => format!("0x{}", hex::encode(b)),
    };
    csv_field(&s)
}

pub fn csv_field(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) || s.starts_with(' ') || s.ends_with(' ') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// A value for a JSON export: as for plugins, but whole (no cutting).
pub fn to_json_whole(cell: &Cell) -> Value {
    match cell {
        Cell::Text(s) => Value::String(s.clone()),
        Cell::Bytes(b) => Value::String(format!("base64:{}", base64::engine::general_purpose::STANDARD.encode(b))),
        other => to_json(other),
    }
}
