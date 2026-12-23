//! SQL text: values written as literals (placeholders a plugin fills in),
//! names quoted, and .sql files split into statements.

use super::Engine;
use serde_json::Value;

/// `s` as a string literal of `engine`, safe whatever it holds.
pub fn string_literal(engine: Engine, s: &str) -> String {
    match engine {
        // As hex with its character set: nothing in it can end the literal,
        // whatever the server's sql_mode (NO_BACKSLASH_ESCAPES or not).
        Engine::MySql => {
            if s.is_empty() {
                "''".into()
            } else {
                format!("_utf8mb4 X'{}'", hex::encode(s.as_bytes()))
            }
        }
        // E'' strings read backslashes the same way whatever
        // standard_conforming_strings says.
        Engine::Postgres => {
            let mut out = String::with_capacity(s.len() + 3);
            out.push_str("E'");
            for c in s.chars() {
                match c {
                    '\'' => out.push_str("\\'"),
                    '\\' => out.push_str("\\\\"),
                    c => out.push(c),
                }
            }
            out.push('\'');
            out
        }
        Engine::Sqlite => format!("'{}'", s.replace('\'', "''")),
    }
}

/// Bytes as a literal of `engine`.
pub fn bytes_literal(engine: Engine, b: &[u8]) -> String {
    match engine {
        Engine::MySql | Engine::Sqlite if b.is_empty() => "X''".into(),
        Engine::MySql | Engine::Sqlite => format!("X'{}'", hex::encode(b)),
        Engine::Postgres => format!("'\\x{}'::bytea", hex::encode(b)),
    }
}

/// A JSON value from a plugin as a literal: null, true/false, a number, a
/// string, or {"$bytes": base64} for binary data.
pub fn literal(engine: Engine, v: &Value) -> Result<String, String> {
    Ok(match v {
        Value::Null => "NULL".into(),
        Value::Bool(b) => match engine {
            Engine::Postgres => (if *b { "TRUE" } else { "FALSE" }).into(),
            _ => (if *b { "1" } else { "0" }).into(),
        },
        Value::Number(n) => {
            if let Some(f) = n.as_f64() {
                if !f.is_finite() {
                    return Err("A number in the query is not finite".into());
                }
            }
            n.to_string()
        }
        Value::String(s) => {
            if s.contains('\0') && engine == Engine::Postgres {
                return Err("PostgreSQL text cannot hold the character 0".into());
            }
            string_literal(engine, s)
        }
        Value::Object(o) if o.len() == 1 && o.get("$bytes").is_some_and(|b| b.is_string()) => {
            use base64::Engine as _;
            let b64 = o["$bytes"].as_str().unwrap_or_default();
            let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|_| "A $bytes value is not base64".to_string())?;
            bytes_literal(engine, &bytes)
        }
        _ => return Err("A value in the query is a list or an object: give a string, number, true/false or null".into()),
    })
}

/// A table or column name quoted for `engine` (`a.b` stays one name).
pub fn ident(engine: Engine, name: &str) -> String {
    match engine {
        Engine::MySql => format!("`{}`", name.replace('`', "``")),
        _ => format!("\"{}\"", name.replace('"', "\"\"")),
    }
}

/// What the scanner is inside of.
#[derive(Clone, Debug, PartialEq)]
enum In {
    Code,
    Single,
    Double,
    Backtick,
    Bracket,
    LineComment,
    BlockComment { exec: bool },
    Dollar(String),
}

fn backslashes(engine: Engine) -> bool {
    engine == Engine::MySql
}

/// `sql` with each `?` outside strings, names and comments replaced by the
/// next of `params` as a literal. With no params the text is left as it is
/// (PostgreSQL's `?` operators keep working).
pub fn bind(engine: Engine, sql: &str, params: &[Value]) -> Result<String, String> {
    if params.is_empty() {
        return Ok(sql.to_string());
    }
    let chars: Vec<char> = sql.chars().collect();
    let mut out = String::with_capacity(sql.len() + params.len() * 8);
    let mut state = In::Code;
    let mut next = 0usize;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let peek = chars.get(i + 1).copied();
        match &state {
            In::Code => {
                if c == '?' {
                    let v = params.get(next).ok_or_else(|| format!("The query has more ? than the {} values given", params.len()))?;
                    out.push_str(&literal(engine, v)?);
                    next += 1;
                    i += 1;
                    continue;
                }
                if let Some((s, len)) = opens(engine, &chars, i) {
                    for ch in &chars[i..i + len] {
                        out.push(*ch);
                    }
                    state = s;
                    i += len;
                    continue;
                }
            }
            _ => {
                // A doubled quote inside a string or name is that quote.
                if matches!((&state, c), (In::Single, '\'') | (In::Double, '"') | (In::Backtick, '`')) && peek == Some(c) {
                    out.push(c);
                    out.push(c);
                    i += 2;
                    continue;
                }
                if let Some(len) = closes(engine, &state, &chars, i) {
                    for ch in &chars[i..i + len] {
                        out.push(*ch);
                    }
                    state = In::Code;
                    i += len;
                    continue;
                }
                if backslashes(engine) && matches!(state, In::Single | In::Double) && c == '\\' {
                    out.push(c);
                    if let Some(p) = peek {
                        out.push(p);
                    }
                    i += 2;
                    continue;
                }
            }
        }
        out.push(c);
        i += 1;
    }
    if next != params.len() {
        return Err(format!("The query has {} ? for {} values", next, params.len()));
    }
    Ok(out)
}

/// Something that starts at `i` in code: what it is, and how many characters open it.
fn opens(engine: Engine, chars: &[char], i: usize) -> Option<(In, usize)> {
    let c = chars[i];
    let peek = chars.get(i + 1).copied();
    match c {
        '\'' => Some((In::Single, 1)),
        '"' => Some((In::Double, 1)),
        '`' if engine == Engine::MySql => Some((In::Backtick, 1)),
        '[' if engine == Engine::Sqlite => Some((In::Bracket, 1)),
        // MySQL wants a space after -- (1--1 is 1 - -1 there).
        '-' if peek == Some('-') && (engine != Engine::MySql || chars.get(i + 2).is_none_or(|n| n.is_whitespace())) => Some((In::LineComment, 2)),
        '#' if engine == Engine::MySql => Some((In::LineComment, 1)),
        '/' if peek == Some('*') => {
            let exec = engine == Engine::MySql && chars.get(i + 2) == Some(&'!');
            Some((In::BlockComment { exec }, 2))
        }
        '$' if engine == Engine::Postgres => {
            // $tag$ … $tag$, not $1 and not part of a name.
            if i > 0 && (chars[i - 1].is_alphanumeric() || chars[i - 1] == '_') {
                return None;
            }
            let mut j = i + 1;
            while j < chars.len() && (chars[j].is_alphanumeric() || chars[j] == '_') {
                j += 1;
            }
            if j < chars.len() && chars[j] == '$' && !chars.get(i + 1).is_some_and(|d| d.is_ascii_digit()) {
                let tag: String = chars[i..=j].iter().collect();
                Some((In::Dollar(tag), j - i + 1))
            } else {
                None
            }
        }
        _ => None,
    }
}

/// How many characters at `i` close `state` (None: it goes on).
fn closes(engine: Engine, state: &In, chars: &[char], i: usize) -> Option<usize> {
    let c = chars[i];
    let peek = chars.get(i + 1).copied();
    match state {
        In::Single if c == '\'' => {
            if peek == Some('\'') {
                None
            } else {
                Some(1)
            }
        }
        In::Double if c == '"' => {
            if peek == Some('"') {
                None
            } else {
                Some(1)
            }
        }
        In::Backtick if c == '`' => {
            if peek == Some('`') {
                None
            } else {
                Some(1)
            }
        }
        In::Bracket if c == ']' => Some(1),
        In::LineComment if c == '\n' => Some(1),
        In::BlockComment { .. } if c == '*' && peek == Some('/') => Some(2),
        In::Dollar(tag) => {
            let t: Vec<char> = tag.chars().collect();
            if chars.len() >= i + t.len() && chars[i..i + t.len()] == t[..] {
                Some(t.len())
            } else {
                None
            }
        }
        _ => {
            let _ = engine;
            None
        }
    }
}

/// Splits a .sql file into statements, a line at a time (dumps can be far
/// larger than memory). Knows strings, names, comments, MySQL's DELIMITER
/// and conditional comments, and PostgreSQL's $$ bodies.
pub struct Splitter {
    engine: Engine,
    state: In,
    /// A '' or "" pair spans a line end only in theory; a doubled quote is
    /// looked at within one line.
    delimiter: String,
    buf: String,
    /// The statement has more than comments and spaces.
    code: bool,
    /// Line where the statement started (for errors).
    start_line: usize,
    line_no: usize,
}

/// A statement and the line it starts on.
#[derive(Debug, PartialEq)]
pub struct Statement {
    pub sql: String,
    pub line: usize,
}

impl Splitter {
    pub fn new(engine: Engine) -> Self {
        Self { engine, state: In::Code, delimiter: ";".into(), buf: String::new(), code: false, start_line: 1, line_no: 0 }
    }

    /// The next line of the file (without its line end).
    pub fn line(&mut self, line: &str) -> Vec<Statement> {
        self.line_no += 1;
        let mut out = Vec::new();
        if self.engine == Engine::MySql && self.state == In::Code && !self.code {
            let t = line.trim_start();
            if t.len() >= 10 && t[..10].eq_ignore_ascii_case("delimiter ") {
                let d = t[10..].trim();
                if !d.is_empty() {
                    self.delimiter = d.to_string();
                }
                self.buf.clear();
                return out;
            }
        }
        if self.buf.is_empty() {
            self.start_line = self.line_no;
        }
        let chars: Vec<char> = line.chars().collect();
        let delim: Vec<char> = self.delimiter.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            if self.state == In::Code {
                if !delim.is_empty() && chars.len() >= i + delim.len() && chars[i..i + delim.len()] == delim[..] && !self.in_trigger_body() {
                    self.finish(&mut out);
                    i += delim.len();
                    continue;
                }
                if let Some((s, len)) = opens(self.engine, &chars, i) {
                    if matches!(s, In::Single | In::Double | In::Backtick | In::Bracket | In::Dollar(_) | In::BlockComment { exec: true }) {
                        self.code = true;
                    }
                    if self.buf.is_empty() {
                        self.start_line = self.line_no;
                    }
                    self.buf.extend(&chars[i..i + len]);
                    self.state = s;
                    i += len;
                    continue;
                }
                if !c.is_whitespace() {
                    if !self.code && self.buf.trim().is_empty() {
                        self.start_line = self.line_no;
                    }
                    self.code = true;
                }
                self.buf.push(c);
                i += 1;
                continue;
            }
            if self.state == In::LineComment {
                // The rest of the line is the comment.
                self.buf.extend(&chars[i..]);
                break;
            }
            if let Some(len) = closes(self.engine, &self.state, &chars, i) {
                self.buf.extend(&chars[i..i + len]);
                self.state = In::Code;
                i += len;
                continue;
            }
            if matches!(self.state, In::Single | In::Double | In::Backtick) && chars.get(i + 1) == Some(&c) && matches!((&self.state, c), (In::Single, '\'') | (In::Double, '"') | (In::Backtick, '`')) {
                self.buf.push(c);
                self.buf.push(c);
                i += 2;
                continue;
            }
            if backslashes(self.engine) && matches!(self.state, In::Single | In::Double) && c == '\\' {
                self.buf.push(c);
                if let Some(p) = chars.get(i + 1) {
                    self.buf.push(*p);
                }
                i += 2;
                continue;
            }
            self.buf.push(c);
            i += 1;
        }
        if self.state == In::LineComment {
            self.state = In::Code;
        }
        // Only comments so far: they belong to no statement.
        if !self.code && self.state == In::Code {
            self.buf.clear();
            return out;
        }
        self.buf.push('\n');
        out
    }

    /// A SQLite CREATE TRIGGER … BEGIN … END: its statements end with ; too, the trigger only at END;.
    fn in_trigger_body(&self) -> bool {
        if self.engine != Engine::Sqlite {
            return false;
        }
        let head: Vec<String> = self.buf.split_whitespace().take(3).map(|w| w.to_ascii_uppercase()).collect();
        let trigger = head.first().map(String::as_str) == Some("CREATE") && (head.get(1).map(String::as_str) == Some("TRIGGER") || (matches!(head.get(1).map(String::as_str), Some("TEMP" | "TEMPORARY")) && head.get(2).map(String::as_str) == Some("TRIGGER")));
        if !trigger {
            return false;
        }
        let tail: Vec<char> = self.buf.trim_end().chars().rev().take(4).collect();
        let ends = tail.len() >= 3 && tail[..3].iter().rev().collect::<String>().eq_ignore_ascii_case("end") && tail.get(3).is_none_or(|c| !(c.is_alphanumeric() || *c == '_'));
        !ends
    }

    fn finish(&mut self, out: &mut Vec<Statement>) {
        let sql = std::mem::take(&mut self.buf);
        if self.code {
            out.push(Statement { sql: sql.trim().to_string(), line: self.start_line });
        }
        self.code = false;
        self.start_line = self.line_no;
    }

    /// The end of the file: a last statement without a delimiter.
    pub fn end(&mut self) -> Option<Statement> {
        let mut out = Vec::new();
        self.finish(&mut out);
        out.pop()
    }
}

/// A PostgreSQL `COPY … FROM stdin` statement (its rows follow in the file).
pub fn is_copy_from_stdin(sql: &str) -> bool {
    let s = sql.trim_start().to_ascii_lowercase();
    s.starts_with("copy ") && s.split_whitespace().collect::<Vec<_>>().windows(2).any(|w| w[0] == "from" && w[1].trim_end_matches(';') == "stdin")
}

/// The first words of a statement, for messages.
pub fn preview(sql: &str) -> String {
    let one: String = sql.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() > 120 {
        format!("{}…", one.chars().take(120).collect::<String>())
    } else {
        one
    }
}
