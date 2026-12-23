use super::sql::{bind, ident, is_copy_from_stdin, literal, Splitter};
use super::values::{dump_string, mysql_cell, pg_cell, to_json, to_literal, Cell};
use super::Engine;
use serde_json::json;

fn split(engine: Engine, text: &str) -> Vec<String> {
    let mut s = Splitter::new(engine);
    let mut out: Vec<String> = Vec::new();
    for l in text.split('\n') {
        out.extend(s.line(l).into_iter().map(|x| x.sql));
    }
    out.extend(s.end().map(|x| x.sql));
    out
}

#[test]
fn values_become_literals_nothing_can_escape() {
    // MySQL: hex, whatever the sql_mode.
    assert_eq!(literal(Engine::MySql, &json!("a'b")).unwrap(), "_utf8mb4 X'612762'");
    assert_eq!(literal(Engine::MySql, &json!("")).unwrap(), "''");
    assert_eq!(literal(Engine::Postgres, &json!("a'b\\c")).unwrap(), "E'a\\'b\\\\c'");
    assert_eq!(literal(Engine::Sqlite, &json!("it's")).unwrap(), "'it''s'");
    assert_eq!(literal(Engine::MySql, &json!(null)).unwrap(), "NULL");
    assert_eq!(literal(Engine::Postgres, &json!(true)).unwrap(), "TRUE");
    assert_eq!(literal(Engine::Sqlite, &json!(false)).unwrap(), "0");
    assert_eq!(literal(Engine::MySql, &json!(12.5)).unwrap(), "12.5");
    assert_eq!(literal(Engine::Sqlite, &json!({"$bytes": "AAE="})).unwrap(), "X'0001'");
    assert_eq!(literal(Engine::Postgres, &json!({"$bytes": "AAE="})).unwrap(), "'\\x0001'::bytea");
    assert!(literal(Engine::MySql, &json!([1])).is_err());
    assert!(literal(Engine::Postgres, &json!("a\u{0}b")).is_err());
}

#[test]
fn placeholders_outside_strings_and_comments_only() {
    let p = [json!(1), json!("x")];
    assert_eq!(bind(Engine::Sqlite, "SELECT * FROM t WHERE a = ? AND b = ?", &p).unwrap(), "SELECT * FROM t WHERE a = 1 AND b = 'x'");
    // A ? in a string, a name or a comment stays.
    assert_eq!(bind(Engine::Sqlite, "SELECT '?', \"?\" -- ?\n, ? /* ? */, ?", &p).unwrap(), "SELECT '?', \"?\" -- ?\n, 1 /* ? */, 'x'");
    assert_eq!(bind(Engine::MySql, "SELECT `a?` FROM t WHERE c = 'it''s ?' AND d = ? # ?", &[json!(2)]).unwrap(), "SELECT `a?` FROM t WHERE c = 'it''s ?' AND d = 2 # ?");
    assert_eq!(bind(Engine::MySql, r"SELECT 'a\'?' , ?", &[json!(3)]).unwrap(), r"SELECT 'a\'?' , 3");
    assert_eq!(bind(Engine::Postgres, "SELECT $$ ? $$, $tag$ ? $tag$, ?", &[json!(4)]).unwrap(), "SELECT $$ ? $$, $tag$ ? $tag$, 4");
    // Counted.
    assert!(bind(Engine::Sqlite, "SELECT ?", &[json!(1), json!(2)]).is_err());
    assert!(bind(Engine::Sqlite, "SELECT ?, ?", &[json!(1)]).is_err());
    // No values: left as it is (PostgreSQL's ? operator on jsonb).
    assert_eq!(bind(Engine::Postgres, "SELECT j ? 'a'", &[]).unwrap(), "SELECT j ? 'a'");
}

#[test]
fn reads_are_told_from_changes() {
    use super::only_reads;
    assert!(only_reads(Engine::MySql, "SELECT 1; SHOW TABLES; USE shop"));
    assert!(only_reads(Engine::Postgres, "SET search_path TO shop, public;\nSELECT * FROM t"));
    assert!(!only_reads(Engine::MySql, "SELECT 1; UPDATE t SET a = 1"));
    assert!(!only_reads(Engine::MySql, "DELETE FROM t"));
    assert!(!only_reads(Engine::MySql, ""));
    assert!(!only_reads(Engine::Postgres, "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d"));
}

#[test]
fn names_are_quoted() {
    assert_eq!(ident(Engine::MySql, "a`b"), "`a``b`");
    assert_eq!(ident(Engine::Postgres, "a\"b"), "\"a\"\"b\"");
}

#[test]
fn files_split_into_statements() {
    let s = split(Engine::MySql, "-- dump\nCREATE TABLE a (x int);\nINSERT INTO a VALUES (1),(2);INSERT INTO a VALUES ('a;b', \"c;\", 'it''s; \\' ;');\n/*!40101 SET NAMES utf8mb4 */;\n");
    assert_eq!(s, vec!["CREATE TABLE a (x int)", "INSERT INTO a VALUES (1),(2)", "INSERT INTO a VALUES ('a;b', \"c;\", 'it''s; \\' ;')", "/*!40101 SET NAMES utf8mb4 */"]);
    // Comments alone are no statement; a statement may span lines.
    let s = split(Engine::Sqlite, "/* only a comment */;\nSELECT\n 1\n;\n-- end");
    assert_eq!(s, vec!["SELECT\n 1"]);
}

#[test]
fn mysql_delimiters_for_triggers() {
    let s = split(Engine::MySql, "DELIMITER ;;\nCREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW BEGIN SET NEW.x = 1; END;;\nDELIMITER ;\nSELECT 1;");
    assert_eq!(s, vec!["CREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW BEGIN SET NEW.x = 1; END", "SELECT 1"]);
}

#[test]
fn postgres_bodies_and_copy() {
    let s = split(Engine::Postgres, "CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql;\nSELECT 'a\\';");
    assert_eq!(s, vec!["CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql", "SELECT 'a\\'"]);
    assert!(is_copy_from_stdin("COPY public.t (a, b) FROM stdin;"));
    assert!(!is_copy_from_stdin("COPY t TO stdout"));
}

#[test]
fn cells_read_as_their_type() {
    assert_eq!(mysql_cell("INT", Some(b"42")), Cell::Int("42".into()));
    assert_eq!(mysql_cell("VARCHAR", Some(b"hi")), Cell::Text("hi".into()));
    assert_eq!(mysql_cell("BLOB", Some(b"text in a _bin column")), Cell::Text("text in a _bin column".into()));
    assert_eq!(mysql_cell("BLOB", Some(&[0u8, 159, 146][..])), Cell::Bytes(vec![0, 159, 146]));
    assert_eq!(mysql_cell("DECIMAL", Some(b"10.50")), Cell::Decimal("10.50".into()));
    assert_eq!(mysql_cell("TEXT", None), Cell::Null);
    assert_eq!(pg_cell("BOOL", Some("t")), Cell::Bool(true));
    assert_eq!(pg_cell("BYTEA", Some("\\x00ff")), Cell::Bytes(vec![0, 255]));
    assert_eq!(pg_cell("INT8", Some("9007199254740993")), Cell::Int("9007199254740993".into()));

    // JSON keeps what it can hold exactly.
    assert_eq!(to_json(&Cell::Int("42".into())), json!(42));
    assert_eq!(to_json(&Cell::Int("9007199254740993".into())), json!("9007199254740993"));
    assert_eq!(to_json(&Cell::Decimal("0.10".into())), json!("0.10"));
    assert_eq!(to_json(&Cell::Bytes(vec![1, 2])), json!({"$bytes": "AQI=", "size": 2}));
    let long = "x".repeat(super::values::MAX_CELL + 10);
    assert_eq!(to_json(&Cell::Text(long))["size"], json!(super::values::MAX_CELL + 10));
}

#[test]
fn dumps_write_values_their_database_reads_back() {
    assert_eq!(dump_string(Engine::MySql, "a'b\n\\"), "'a\\'b\\n\\\\'");
    assert_eq!(dump_string(Engine::Postgres, "a'b\\"), "'a''b\\'");
    assert_eq!(to_literal(Engine::MySql, &Cell::Bytes(vec![0xab])), "0xab");
    assert_eq!(to_literal(Engine::Postgres, &Cell::Bytes(vec![0xab])), "'\\xab'");
    assert_eq!(to_literal(Engine::Postgres, &Cell::Float("NaN".into())), "'NaN'");
    assert_eq!(to_literal(Engine::Sqlite, &Cell::Int("7".into())), "7");
}

mod sqlite_files {
    use super::super::{connect, dump, run_sql, DbSpec, Engine};
    use serde_json::json;
    use std::sync::atomic::AtomicBool;

    fn spec(file: &std::path::Path) -> DbSpec {
        DbSpec { engine: "sqlite".into(), file: Some(file.to_string_lossy().to_string()), ..Default::default() }
    }

    async fn fresh(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
        let p = dir.join(name);
        std::fs::File::create(&p).unwrap();
        p
    }

    /// Read only: SQLite refuses every change, of rows and of tables, and still reads.
    #[tokio::test]
    async fn read_only_refuses_changes() {
        let dir = std::env::temp_dir().join(format!("fp-db-ro-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let never = AtomicBool::new(false);
        let file = fresh(&dir, "ro.sqlite").await;
        let mut w = connect(Engine::Sqlite, &spec(&file), None).await.unwrap();
        run_sql(Engine::Sqlite, &mut w, "CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1)", 10, &never).await.unwrap();
        drop(w);
        let mut ro_spec = spec(&file);
        ro_spec.read_only = Some(true);
        let mut ro = connect(Engine::Sqlite, &ro_spec, None).await.unwrap();
        for s in ["INSERT INTO t VALUES (2)", "UPDATE t SET id = 3", "DELETE FROM t", "CREATE TABLE u (id INT)", "ALTER TABLE t ADD COLUMN x INT", "DROP TABLE t"] {
            assert!(run_sql(Engine::Sqlite, &mut ro, s, 10, &never).await.is_err(), "read only let this through: {}", s);
        }
        let r = run_sql(Engine::Sqlite, &mut ro, "SELECT count(*) FROM t", 10, &never).await.unwrap();
        assert_eq!(r[0].rows[0][0], json!(1));
        drop(ro);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn query_dump_import_and_export() {
        let dir = std::env::temp_dir().join(format!("fp-db-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let never = AtomicBool::new(false);
        let report = |_: u64, _: Option<u64>, _: String| {};

        let a = fresh(&dir, "a.sqlite").await;
        let mut conn = connect(Engine::Sqlite, &spec(&a), None).await.unwrap();
        let setup = "CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, score REAL, data BLOB);\n\
                     CREATE INDEX posts_title ON posts(title);\n\
                     INSERT INTO posts (title, score, data) VALUES ('Hello; world', 1.5, X'00FF'), ('It''s', NULL, NULL), ('line\nbreak', 2, NULL);\n\
                     CREATE VIEW top AS SELECT title FROM posts WHERE score > 1;";
        let r = run_sql(Engine::Sqlite, &mut conn, setup, 10, &never).await.unwrap();
        assert_eq!(r.len(), 4, "a result for each statement");
        assert_eq!(r[2].rows_affected, 3);

        let r = run_sql(Engine::Sqlite, &mut conn, "SELECT id, title, score, data FROM posts ORDER BY id", 2, &never).await.unwrap();
        assert_eq!(r[0].columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["id", "title", "score", "data"]);
        assert_eq!(r[0].rows[0], vec![json!(1), json!("Hello; world"), json!(1.5), json!({"$bytes": "AP8=", "size": 2})]);
        assert_eq!(r[0].rows.len(), 2);
        assert!(r[0].truncated);
        assert_eq!(r[0].row_count, 3);

        // Dump, then read the dump into an empty database: the same rows.
        let file = dir.join("dump.sql.gz");
        let s = dump::dump(&report, Engine::Sqlite, &mut conn, &file, None, true, &never).await.unwrap();
        assert_eq!((s.tables, s.rows, s.views), (1, 3, 1));
        let b = fresh(&dir, "b.sqlite").await;
        let mut other = connect(Engine::Sqlite, &spec(&b), None).await.unwrap();
        let imp = dump::import(&report, Engine::Sqlite, &mut other, &file, false, &never).await.unwrap();
        assert_eq!(imp.failed, 0);
        let q = "SELECT id, title, score, hex(data) FROM posts ORDER BY id";
        let before = run_sql(Engine::Sqlite, &mut conn, q, 10, &never).await.unwrap();
        let after = run_sql(Engine::Sqlite, &mut other, q, 10, &never).await.unwrap();
        assert_eq!(before[0].rows, after[0].rows);
        let v = run_sql(Engine::Sqlite, &mut other, "SELECT * FROM top", 10, &never).await.unwrap();
        assert_eq!(v[0].row_count, 2);
        // The next id goes on from where it was.
        run_sql(Engine::Sqlite, &mut other, "INSERT INTO posts (title) VALUES ('new')", 1, &never).await.unwrap();
        let id = run_sql(Engine::Sqlite, &mut other, "SELECT max(id) FROM posts", 1, &never).await.unwrap();
        assert_eq!(id[0].rows[0][0], json!(4));

        // Exports.
        let csv = dir.join("posts.csv");
        assert_eq!(dump::export(&report, Engine::Sqlite, &mut conn, "SELECT id, title FROM posts ORDER BY id", "csv", &csv, None, &never).await.unwrap(), 3);
        assert_eq!(std::fs::read_to_string(&csv).unwrap(), "id,title\r\n1,Hello; world\r\n2,It's\r\n3,\"line\nbreak\"\r\n");
        let js = dir.join("posts.json");
        dump::export(&report, Engine::Sqlite, &mut conn, "SELECT id, data FROM posts WHERE id = 1", "json", &js, None, &never).await.unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&js).unwrap()).unwrap();
        assert_eq!(parsed, json!([{"id": 1, "data": "base64:AP8="}]));
        let ins = dir.join("posts.sql");
        dump::export(&report, Engine::Sqlite, &mut conn, "SELECT id, title FROM posts WHERE id = 2", "sql", &ins, Some("posts"), &never).await.unwrap();
        assert_eq!(std::fs::read_to_string(&ins).unwrap(), "INSERT INTO \"posts\" (\"id\",\"title\") VALUES\n(2,'It''s');\n");

        // An import that fails says where; keep_going counts the failures.
        let bad = dir.join("bad.sql");
        std::fs::write(&bad, "INSERT INTO posts (title) VALUES ('ok');\nINSERT INTO nope VALUES (1);\nSELECT 1;\n").unwrap();
        let err = dump::import(&report, Engine::Sqlite, &mut other, &bad, false, &never).await.err().unwrap();
        assert!(err.starts_with("Line 2:"), "{}", err);
        let s = dump::import(&report, Engine::Sqlite, &mut other, &bad, true, &never).await.unwrap();
        assert_eq!((s.statements, s.failed, s.errors[0].line), (2, 1, 2));

        conn.close().await;
        other.close().await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    async fn all(c: &mut super::super::Conn, sql: &str) -> Vec<Vec<serde_json::Value>> {
        let never = AtomicBool::new(false);
        run_sql(Engine::Sqlite, c, sql, 1000, &never).await.unwrap_or_else(|e| panic!("{}: {}", sql, e)).into_iter().flat_map(|r| r.rows).collect()
    }

    /// A backup read back into the database it came from (FilePilot's Restore): every table, view, trigger
    /// and index as it was, generated columns worked out again; a file that fails part way changes nothing.
    #[tokio::test]
    async fn restore_in_place_all_or_nothing() {
        let dir = std::env::temp_dir().join(format!("fp-db-restore-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let never = AtomicBool::new(false);
        let report = |_: u64, _: Option<u64>, _: String| {};
        let file = fresh(&dir, "site.sqlite").await;
        let mut c = connect(Engine::Sqlite, &spec(&file), None).await.unwrap();
        // Foreign keys on (FilePilot opens SQLite with them off, as sqlite3 does; a person may turn them on): reading a
        // backup back must not set off ON DELETE CASCADE while it drops and makes tables again.
        all(&mut c, "PRAGMA foreign_keys = ON").await;
        all(&mut c, "CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, n INT, twice INT GENERATED ALWAYS AS (n * 2) STORED, half REAL GENERATED ALWAYS AS (n / 2.0) VIRTUAL);\n\
            CREATE TABLE notes (id INTEGER PRIMARY KEY, post_id INT REFERENCES posts(id) ON DELETE CASCADE, body TEXT);\n\
            CREATE INDEX notes_post ON notes(post_id);\n\
            CREATE VIEW titles AS SELECT title FROM posts;\n\
            CREATE TABLE log (what TEXT);\n\
            CREATE TRIGGER posts_log AFTER INSERT ON posts BEGIN INSERT INTO log VALUES ('added ' || NEW.title); END;\n\
            INSERT INTO posts (title, n) VALUES ('one', 1), ('two', 2);\n\
            INSERT INTO notes VALUES (1, 1, 'a'), (2, 2, 'b')").await;
        let fts = all(&mut c, "SELECT sqlite_compileoption_used('ENABLE_FTS5')").await[0][0] == json!(1);
        if fts {
            all(&mut c, "CREATE VIRTUAL TABLE search USING fts5(title, body); INSERT INTO search VALUES ('hello world', 'first'), ('second', 'more text')").await;
        }
        let check = "SELECT p.id, p.title, p.n, p.twice, p.half, (SELECT group_concat(body) FROM notes WHERE post_id = p.id) FROM posts p ORDER BY p.id";
        let before = all(&mut c, check).await;
        let log_before = all(&mut c, "SELECT count(*) FROM log").await;

        // The whole database, then changes, then read back in place.
        let whole = dir.join("whole.sql.gz");
        dump::dump(&report, Engine::Sqlite, &mut c, &whole, None, true, &never).await.unwrap();
        all(&mut c, "UPDATE posts SET title = 'changed', n = 9 WHERE id = 1; DELETE FROM posts WHERE id = 2; INSERT INTO posts (title, n) VALUES ('three', 3); DROP VIEW titles").await;
        if fts {
            all(&mut c, "DELETE FROM search").await;
        }
        let imp = dump::import(&report, Engine::Sqlite, &mut c, &whole, false, &never).await.unwrap_or_else(|e| panic!("{}", e));
        assert_eq!(imp.failed, 0);
        assert_eq!(all(&mut c, check).await, before, "rows as they were, generated columns again");
        assert_eq!(all(&mut c, "SELECT count(*) FROM titles").await[0][0], json!(2), "the view made again");
        assert_eq!(all(&mut c, "SELECT count(*) FROM log").await, log_before, "the trigger did not run on the rows read back");
        all(&mut c, "INSERT INTO posts (title, n) VALUES ('four', 4)").await;
        assert_eq!(all(&mut c, "SELECT max(id) FROM posts").await[0][0], json!(3), "AUTOINCREMENT goes on from where the backup was");
        assert_eq!(all(&mut c, "SELECT count(*) FROM log WHERE what = 'added four'").await[0][0], json!(1), "the trigger is back");
        assert_eq!(all(&mut c, "SELECT count(*) FROM sqlite_master WHERE name = 'notes_post'").await[0][0], json!(1));
        assert_eq!(all(&mut c, "PRAGMA foreign_keys").await[0][0], json!(1), "foreign keys on again");
        if fts {
            assert_eq!(all(&mut c, "SELECT title FROM search WHERE search MATCH 'hello'").await, vec![vec![json!("hello world")]]);
        }

        // One table: its rows back, the other tables as they are now.
        let one = dir.join("posts.sql.gz");
        dump::dump(&report, Engine::Sqlite, &mut c, &one, Some(vec!["posts".into()]), true, &never).await.unwrap();
        all(&mut c, "UPDATE posts SET title = 'x'; UPDATE notes SET body = 'kept'").await;
        dump::import(&report, Engine::Sqlite, &mut c, &one, false, &never).await.unwrap_or_else(|e| panic!("{}", e));
        assert_eq!(all(&mut c, "SELECT title FROM posts WHERE id = 1").await[0][0], json!("one"));
        assert_eq!(all(&mut c, "SELECT DISTINCT body FROM notes").await, vec![vec![json!("kept")]], "notes left as they are (not deleted by the cascade)");

        // A file that fails part way: nothing of it stays.
        let bad = dir.join("bad.sql");
        std::fs::write(&bad, "BEGIN TRANSACTION;\nDELETE FROM notes;\nDROP TABLE posts;\nINSERT INTO nope VALUES (1);\nCOMMIT;\n").unwrap();
        let err = dump::import(&report, Engine::Sqlite, &mut c, &bad, false, &never).await.err().unwrap();
        assert!(err.contains("Line 4") && err.contains("Nothing was changed"), "{}", err);
        assert_eq!(all(&mut c, "SELECT count(*) FROM notes").await[0][0], json!(2), "rolled back");
        assert_eq!(all(&mut c, "SELECT count(*) FROM posts").await[0][0], json!(3));
        assert_eq!(all(&mut c, "PRAGMA foreign_keys").await[0][0], json!(1));
        // keep_going: statement by statement, as before.
        let s = dump::import(&report, Engine::Sqlite, &mut c, &bad, true, &never).await.unwrap();
        assert_eq!(s.failed, 1);

        c.close().await;
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Against real servers, when their logins are given:
///   FP_MYSQL=127.0.0.1:3306:root:password  FP_PG=127.0.0.1:5432:postgres:password
///   cargo test -p filepilot live_ -- --ignored --nocapture
mod live_servers {
    use super::super::{connect, dump, run_sql, sql, Conn, DbSpec, Engine};
    use serde_json::{json, Value};
    use std::sync::atomic::AtomicBool;

    fn spec(var: &str, engine: &str, database: Option<&str>) -> Option<DbSpec> {
        let v = std::env::var(var).ok()?;
        let mut p = v.splitn(4, ':');
        let (host, port, user, password) = (p.next()?, p.next()?, p.next()?, p.next().unwrap_or(""));
        Some(DbSpec {
            engine: engine.into(),
            host: Some(host.into()),
            port: port.parse().ok(),
            user: Some(user.into()),
            password: Some(password.into()),
            database: database.map(str::to_string),
            tls: Some("off".into()),
            ..Default::default()
        })
    }

    async fn q(e: Engine, c: &mut Conn, s: &str) -> Vec<super::super::DbResult> {
        let never = AtomicBool::new(false);
        run_sql(e, c, s, 10_000, &never).await.unwrap_or_else(|err| panic!("{}: {}", s, super::super::explain(e, &err)))
    }

    fn rows(r: &[super::super::DbResult]) -> Vec<Vec<Value>> {
        r.iter().rev().find(|x| !x.columns.is_empty()).map(|x| x.rows.clone()).unwrap_or_default()
    }

    const TRICKY: &str = "it's \"q\" \\ back\\slash\nline; -- not a comment ? 😀 ünï";

    #[tokio::test]
    #[ignore]
    async fn live_mysql() {
        let Some(admin) = spec("FP_MYSQL", "mysql", None) else { return };
        let e = Engine::MySql;
        let never = AtomicBool::new(false);
        let report = |_: u64, _: Option<u64>, _: String| {};
        let mut c = connect(e, &admin, None).await.unwrap();
        q(e, &mut c, "DROP DATABASE IF EXISTS fp_a; DROP DATABASE IF EXISTS fp_b; CREATE DATABASE fp_a CHARACTER SET utf8mb4; CREATE DATABASE fp_b CHARACTER SET utf8mb4").await;
        q(e, &mut c, "USE fp_a").await;
        q(e, &mut c, "CREATE TABLE t (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, big BIGINT UNSIGNED, dec_v DECIMAL(10,2), name VARCHAR(100), body TEXT, bin_v VARBINARY(16), blob_v BLOB, at DATETIME(3), ts TIMESTAMP NULL, j JSON, kind ENUM('a','b'), f DOUBLE, flag TINYINT(1)) ENGINE=InnoDB").await;
        q(e, &mut c, "CREATE TABLE child (id INT PRIMARY KEY, t_id INT UNSIGNED, FOREIGN KEY (t_id) REFERENCES t(id))").await;
        q(e, &mut c, "CREATE VIEW v AS SELECT id, name FROM t").await;
        q(e, &mut c, "CREATE TRIGGER tr BEFORE INSERT ON child FOR EACH ROW BEGIN IF NEW.id < 0 THEN SET NEW.id = 0; END IF; END").await;
        // Values with ? bound: whatever they hold, they arrive as they were.
        let insert = sql::bind(e, "INSERT INTO t (big, dec_v, name, body, bin_v, blob_v, at, ts, j, kind, f, flag) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", &[
            json!("18446744073709551615"), json!("12345678.90"), json!(TRICKY), json!(TRICKY.repeat(50)), json!({"$bytes": "AAH/fw=="}), json!({"$bytes": "3q2+7w=="}),
            json!("2026-12-22 10:11:12.345"), json!("2026-12-22 10:11:12"), json!("{\"k\": [1, \"x\"]}"), json!("b"), json!(1.5), json!(true),
        ]).unwrap();
        let r = q(e, &mut c, &insert).await;
        assert_eq!(r[0].last_insert_id, Some(1));
        q(e, &mut c, "INSERT INTO t (name) VALUES (NULL), (''); INSERT INTO child VALUES (1, 1)").await;
        let got = rows(&q(e, &mut c, "SELECT big, dec_v, name, bin_v, at, kind, f, flag FROM t WHERE id = 1").await);
        assert_eq!(got[0], vec![json!("18446744073709551615"), json!("12345678.90"), json!(TRICKY), json!({"$bytes": "AAH/fw==", "size": 4}), json!("2026-12-22 10:11:12.345"), json!("b"), json!(1.5), json!(1)]);
        // Multiple statements: a result each.
        let multi = q(e, &mut c, "SELECT 1; UPDATE t SET flag = 0 WHERE id > 1; SELECT COUNT(*) AS n FROM t").await;
        assert_eq!(multi.len(), 3);
        assert_eq!(multi[1].rows_affected, 2);

        // Dump fp_a, import into fp_b: the same rows, view, trigger and keys.
        let dir = std::env::temp_dir().join(format!("fp-live-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.sql.gz");
        let s = dump::dump(&report, e, &mut c, &file, None, true, &never).await.unwrap();
        assert_eq!((s.tables, s.rows, s.views), (2, 4, 1));
        q(e, &mut c, "USE fp_b").await;
        let imp = dump::import(&report, e, &mut c, &file, false, &never).await.unwrap();
        assert_eq!(imp.failed, 0);
        let check = "SELECT id, HEX(big), dec_v, name, MD5(body), HEX(bin_v), HEX(blob_v), at, ts, j, kind, f, flag FROM t ORDER BY id";
        let a = rows(&q(e, &mut c, &format!("USE fp_a; {}", check)).await);
        let b = rows(&q(e, &mut c, &format!("USE fp_b; {}", check)).await);
        assert_eq!(a, b);
        assert_eq!(rows(&q(e, &mut c, "SELECT COUNT(*) FROM fp_b.v").await)[0][0], json!(3));
        assert_eq!(rows(&q(e, &mut c, "SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = 'fp_b'").await)[0][0], json!(1));
        let ai = rows(&q(e, &mut c, "SELECT AUTO_INCREMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'fp_b' AND TABLE_NAME = 't'").await);
        assert_eq!(ai[0][0], json!(4));

        // CSV export of a bound query.
        let csv = dir.join("t.csv");
        q(e, &mut c, "USE fp_a").await;
        let n = dump::export(&report, e, &mut c, &sql::bind(e, "SELECT id, name FROM t WHERE name = ?", &[json!(TRICKY)]).unwrap(), "csv", &csv, None, &never).await.unwrap();
        assert_eq!(n, 1);
        assert!(std::fs::read_to_string(&csv).unwrap().contains("\"it's \"\"q\"\""));

        // A file of the real mysqldump (or mariadb-dump), when FP_MYSQLDUMP names the program.
        if let Ok(exe) = std::env::var("FP_MYSQLDUMP") {
            let f = dir.join("mysqldump.sql");
            let out = std::process::Command::new(exe)
                .args(["-h", admin.host.as_deref().unwrap(), "-P", &admin.port.unwrap().to_string(), "-u", admin.user.as_deref().unwrap(), &format!("-p{}", admin.password.as_deref().unwrap()), "--triggers", "--routines", "--hex-blob", "fp_a"])
                .output()
                .unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            std::fs::write(&f, &out.stdout).unwrap();
            q(e, &mut c, "DROP DATABASE IF EXISTS fp_c; CREATE DATABASE fp_c; USE fp_c").await;
            let imp = dump::import(&report, e, &mut c, &f, false, &never).await.unwrap();
            assert_eq!(imp.failed, 0);
            let a = rows(&q(e, &mut c, &format!("USE fp_a; {}", check)).await);
            let c2 = rows(&q(e, &mut c, &format!("USE fp_c; {}", check)).await);
            assert_eq!(a, c2, "a mysqldump file reads back the same");
            println!("mysqldump file: {} statements", imp.statements);
        }
        q(e, &mut c, "DROP DATABASE fp_a; DROP DATABASE fp_b; DROP DATABASE IF EXISTS fp_c").await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    #[ignore]
    async fn live_mysql_cancel() {
        let Some(admin) = spec("FP_MYSQL", "mysql", None) else { return };
        let e = Engine::MySql;
        let mut c = connect(e, &admin, None).await.unwrap();
        let id = rows(&q(e, &mut c, "SELECT CONNECTION_ID()").await)[0][0].as_i64().unwrap();
        let admin2 = admin.clone();
        let killer = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            let mut k = connect(Engine::MySql, &admin2, None).await.unwrap();
            q(Engine::MySql, &mut k, &format!("KILL QUERY {}", id)).await;
        });
        let started = std::time::Instant::now();
        let never = AtomicBool::new(false);
        let r = run_sql(e, &mut c, "SELECT SLEEP(20)", 10, &never).await;
        killer.await.unwrap();
        assert!(started.elapsed().as_secs() < 5, "stopped early");
        // MySQL ends a killed SLEEP with 1; MariaDB says it was interrupted.
        match r {
            Ok(r) => assert_eq!(rows(&r)[0][0], json!(1)),
            Err(err) => assert!(super::super::explain(e, &err).contains("interrupted"), "{}", err),
        }
        // The connection is still good.
        assert_eq!(rows(&q(e, &mut c, "SELECT 2").await)[0][0], json!(2));
    }

    #[tokio::test]
    #[ignore]
    async fn live_postgres() {
        let Some(admin) = spec("FP_PG", "postgres", Some("postgres")) else { return };
        let e = Engine::Postgres;
        let never = AtomicBool::new(false);
        let report = |_: u64, _: Option<u64>, _: String| {};
        let mut c = connect(e, &admin, None).await.unwrap();
        q(e, &mut c, "DROP DATABASE IF EXISTS fp_a").await;
        q(e, &mut c, "DROP DATABASE IF EXISTS fp_b").await;
        q(e, &mut c, "CREATE DATABASE fp_a").await;
        q(e, &mut c, "CREATE DATABASE fp_b").await;
        let mut sa = admin.clone();
        sa.database = Some("fp_a".into());
        let mut a = connect(e, &sa, None).await.unwrap();
        q(e, &mut a, "CREATE EXTENSION IF NOT EXISTS pgcrypto").await;
        q(e, &mut a, "CREATE SCHEMA shop; CREATE TYPE mood AS ENUM ('ok', 'sad')").await;
        q(e, &mut a, "CREATE TABLE shop.t (id serial PRIMARY KEY, ident bigint GENERATED ALWAYS AS IDENTITY, n numeric(12,3), name text NOT NULL DEFAULT '', b bytea, ok boolean, at timestamptz, j jsonb, tags text[], m mood, f double precision, total numeric GENERATED ALWAYS AS (n * 2) STORED, UNIQUE (name))").await;
        q(e, &mut a, "CREATE TABLE public.child (id int PRIMARY KEY, t_id int REFERENCES shop.t(id), CHECK (id >= 0)); CREATE INDEX child_t ON public.child (t_id)").await;
        q(e, &mut a, "CREATE VIEW public.v AS SELECT id, name FROM shop.t").await;
        let insert = sql::bind(e, "INSERT INTO shop.t (n, name, b, ok, at, j, tags, m, f) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", &[
            json!("123456789.125"), json!(TRICKY), json!({"$bytes": "AAH/fw=="}), json!(true), json!("2026-12-22 10:11:12+05:30"), json!("{\"k\": [1, \"x\"]}"), json!("{a,\"b c\"}"), json!("sad"), json!(-0.5),
        ]).unwrap();
        q(e, &mut a, &insert).await;
        q(e, &mut a, "INSERT INTO shop.t (name) VALUES ('second'); INSERT INTO public.child VALUES (1, 1)").await;
        let got = rows(&q(e, &mut a, "SELECT n, name, b, ok, tags, m, f, total FROM shop.t WHERE id = 1").await);
        assert_eq!(got[0], vec![json!("123456789.125"), json!(TRICKY), json!({"$bytes": "AAH/fw==", "size": 4}), json!(true), json!("{a,\"b c\"}"), json!("sad"), json!(-0.5), json!("246913578.250")]);

        let dir = std::env::temp_dir().join(format!("fp-live-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.sql");
        let s = dump::dump(&report, e, &mut a, &file, None, true, &never).await.unwrap();
        assert_eq!((s.tables, s.rows, s.views), (2, 3, 1));
        let mut sb = admin.clone();
        sb.database = Some("fp_b".into());
        let mut b = connect(e, &sb, None).await.unwrap();
        let imp = dump::import(&report, e, &mut b, &file, false, &never).await.unwrap_or_else(|err| panic!("{}\n{}", err, std::fs::read_to_string(&file).unwrap()));
        assert_eq!(imp.failed, 0);
        let check = "SELECT id, ident, n, name, encode(b, 'hex'), ok, at, j, tags, m, f, total FROM shop.t ORDER BY id";
        assert_eq!(rows(&q(e, &mut a, check).await), rows(&q(e, &mut b, check).await));
        assert_eq!(rows(&q(e, &mut b, "SELECT count(*) FROM public.v").await)[0][0], json!(2));
        // Sequences go on; constraints came along.
        q(e, &mut b, "INSERT INTO shop.t (name) VALUES ('third')").await;
        assert_eq!(rows(&q(e, &mut b, "SELECT max(id), max(ident) FROM shop.t").await)[0], vec![json!(3), json!(3)]);
        let cons = rows(&q(e, &mut b, "SELECT count(*) FROM pg_constraint WHERE conrelid IN ('shop.t'::regclass, 'public.child'::regclass)").await);
        assert!(cons[0][0].as_i64().unwrap() >= 4, "{:?}", cons);
        assert_eq!(rows(&q(e, &mut b, "SELECT count(*) FROM pg_indexes WHERE indexname = 'child_t'").await)[0][0], json!(1));

        // pg_dump's COPY format.
        let copy = dir.join("copy.sql");
        std::fs::write(&copy, "SET standard_conforming_strings = on;\nCREATE TABLE public.c (id int, note text);\nCOPY public.c (id, note) FROM stdin;\n1\ttab\\there\n2\t\\N\n\\.\nSELECT 1;\n").unwrap();
        let imp = dump::import(&report, e, &mut b, &copy, false, &never).await.unwrap();
        assert_eq!(imp.statements, 4);
        assert_eq!(rows(&q(e, &mut b, "SELECT id, note FROM public.c ORDER BY id").await), vec![vec![json!(1), json!("tab\there")], vec![json!(2), Value::Null]]);

        drop(a);
        drop(b);
        let _ = std::fs::remove_dir_all(&dir);
        q(e, &mut c, "DROP DATABASE fp_a WITH (FORCE)").await;
        q(e, &mut c, "DROP DATABASE fp_b WITH (FORCE)").await;
    }

    /// A backup read back into the database it came from (Restore), whole and of one table: tables made again with
    /// their sequences, partitions, triggers, row level security, policies, rights and the views on them; one
    /// table's backup leaves the others (and their sequences) as they are; a file that fails changes nothing.
    /// Runs against any PostgreSQL 10+ (also PGlite's socket server: FP_PG=127.0.0.1:55432:postgres:x).
    #[tokio::test]
    #[ignore]
    async fn live_postgres_restore_in_place() {
        let Some(admin) = spec("FP_PG", "postgres", Some("postgres")) else { return };
        let e = Engine::Postgres;
        let never = AtomicBool::new(false);
        let report = |_: u64, _: Option<u64>, _: String| {};
        let mut c = connect(e, &admin, None).await.unwrap();
        q(e, &mut c, "DROP SCHEMA IF EXISTS fpr CASCADE").await;
        let _ = run_sql(e, &mut c, "DROP ROLE IF EXISTS fp_reader", 1, &never).await;
        q(e, &mut c, "CREATE ROLE fp_reader").await;
        q(e, &mut c, "CREATE SCHEMA fpr; CREATE TYPE fpr.mood AS ENUM ('ok', 'sad');
            CREATE TABLE fpr.posts (id serial PRIMARY KEY, title text NOT NULL, m fpr.mood, n int, twice int GENERATED ALWAYS AS (n * 2) STORED);
            CREATE TABLE fpr.tags (id int GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, name text);
            CREATE TABLE fpr.notes (id serial PRIMARY KEY, post_id int REFERENCES fpr.posts(id) ON DELETE CASCADE, body text);
            CREATE TABLE fpr.log (what text);
            CREATE FUNCTION fpr.note_it() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO fpr.log VALUES ('added ' || NEW.title); RETURN NEW; END $$;
            CREATE TRIGGER posts_log AFTER INSERT ON fpr.posts FOR EACH ROW EXECUTE PROCEDURE fpr.note_it();
            ALTER TABLE fpr.posts ENABLE ROW LEVEL SECURITY;
            CREATE POLICY only_ok ON fpr.posts FOR SELECT TO fp_reader USING (m = 'ok');
            GRANT SELECT ON fpr.posts TO fp_reader;
            CREATE VIEW fpr.titles WITH (security_barrier = true) AS SELECT id, title FROM fpr.posts;
            CREATE MATERIALIZED VIEW fpr.counts AS SELECT m, count(*) AS c FROM fpr.posts GROUP BY m;
            CREATE TABLE fpr.events (at date NOT NULL, what text) PARTITION BY RANGE (at);
            CREATE TABLE fpr.events_2025 PARTITION OF fpr.events FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');
            CREATE TABLE fpr.events_2026 PARTITION OF fpr.events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
            INSERT INTO fpr.posts (title, m, n) VALUES ('one', 'ok', 1), ('two', 'sad', 2);
            INSERT INTO fpr.tags (name) VALUES ('a'), ('b');
            INSERT INTO fpr.notes (post_id, body) VALUES (1, 'x'), (2, 'y');
            INSERT INTO fpr.events VALUES ('2025-05-01', 'old'), ('2026-05-01', 'new');
            REFRESH MATERIALIZED VIEW fpr.counts").await;
        let check = "SELECT id, title, m::text, n, twice FROM fpr.posts ORDER BY id";
        let before = rows(&q(e, &mut c, check).await);
        let log_before = rows(&q(e, &mut c, "SELECT count(*) FROM fpr.log").await);
        let dir = std::env::temp_dir().join(format!("fp-pg-restore-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();

        // The whole database, changed, then read back in place.
        let whole = dir.join("whole.sql");
        dump::dump(&report, e, &mut c, &whole, None, true, &never).await.unwrap();
        q(e, &mut c, "UPDATE fpr.posts SET title = 'changed' WHERE id = 1; DELETE FROM fpr.posts WHERE id = 2; INSERT INTO fpr.posts (title, m, n) VALUES ('three', 'ok', 3), ('four', 'ok', 4); DROP VIEW fpr.titles; DELETE FROM fpr.events").await;
        let imp = dump::import(&report, e, &mut c, &whole, false, &never).await.unwrap_or_else(|err| panic!("{}\n{}", err, std::fs::read_to_string(&whole).unwrap()));
        assert_eq!(imp.failed, 0);
        assert_eq!(rows(&q(e, &mut c, check).await), before);
        assert_eq!(rows(&q(e, &mut c, "SELECT count(*) FROM fpr.log").await), log_before, "the trigger did not run on rows read back");
        q(e, &mut c, "INSERT INTO fpr.posts (title, m, n) VALUES ('five', 'ok', 5)").await;
        assert_eq!(rows(&q(e, &mut c, "SELECT max(id) FROM fpr.posts").await)[0][0], json!(3), "the serial's sequence came back, where it was");
        assert_eq!(rows(&q(e, &mut c, "SELECT count(*) FROM fpr.log WHERE what = 'added five'").await)[0][0], json!(1), "the trigger is back");
        assert_eq!(rows(&q(e, &mut c, "SELECT relrowsecurity FROM pg_class WHERE oid = 'fpr.posts'::regclass").await)[0][0], json!(true), "row level security on");
        assert_eq!(rows(&q(e, &mut c, "SELECT count(*) FROM pg_policy WHERE polrelid = 'fpr.posts'::regclass AND polname = 'only_ok'").await)[0][0], json!(1));
        assert_eq!(rows(&q(e, &mut c, "SELECT has_table_privilege('fp_reader', 'fpr.posts', 'SELECT'), has_table_privilege('fp_reader', 'fpr.posts', 'INSERT')").await)[0], vec![json!(true), json!(false)], "its rights, and no others");
        assert_eq!(rows(&q(e, &mut c, "SELECT array_to_string(reloptions, ',') FROM pg_class WHERE oid = 'fpr.titles'::regclass").await)[0][0], json!("security_barrier=true"), "the view, with its options");
        assert_eq!(rows(&q(e, &mut c, "SELECT count(*) FROM fpr.counts").await)[0][0], json!(2), "the materialized view");
        assert_eq!(rows(&q(e, &mut c, "SELECT tableoid::regclass::text, what FROM fpr.events ORDER BY at").await), vec![vec![json!("fpr.events_2025"), json!("old")], vec![json!("fpr.events_2026"), json!("new")]], "partitions, attached, with their rows");
        assert_eq!(rows(&q(e, &mut c, "SELECT count(*) FROM pg_constraint WHERE conrelid = 'fpr.notes'::regclass AND contype = 'f'").await)[0][0], json!(1));

        // One table: its rows back; other tables, their sequences and the links into it as they are.
        let one = dir.join("posts.sql");
        dump::dump(&report, e, &mut c, &one, Some(vec!["fpr.posts".into()]), true, &never).await.unwrap();
        let text = std::fs::read_to_string(&one).unwrap();
        assert!(!text.contains("fpr\".\"tags") && !text.contains("events_2025"), "only posts:\n{}", text);
        q(e, &mut c, "UPDATE fpr.posts SET title = 'x'; INSERT INTO fpr.tags (name) VALUES ('c'); UPDATE fpr.notes SET body = 'kept'").await;
        dump::import(&report, e, &mut c, &one, false, &never).await.unwrap_or_else(|err| panic!("{}\n{}", err, text));
        assert_eq!(rows(&q(e, &mut c, "SELECT title FROM fpr.posts WHERE id = 1").await)[0][0], json!("one"));
        assert_eq!(rows(&q(e, &mut c, "SELECT DISTINCT body FROM fpr.notes").await), vec![vec![json!("kept")]], "notes as they are");
        q(e, &mut c, "INSERT INTO fpr.tags (name) VALUES ('d')").await;
        assert_eq!(rows(&q(e, &mut c, "SELECT max(id) FROM fpr.tags").await)[0][0], json!(4), "tags' sequence not wound back");
        assert_eq!(rows(&q(e, &mut c, "SELECT count(*) FROM pg_constraint WHERE conrelid = 'fpr.notes'::regclass AND contype = 'f'").await)[0][0], json!(1), "the link from notes made again");
        assert_eq!(rows(&q(e, &mut c, "SELECT count(*) FROM fpr.titles").await)[0][0], json!(3), "the view on it made again");

        // A file that fails part way changes nothing.
        let bad = dir.join("bad.sql");
        std::fs::write(&bad, "BEGIN;\nDELETE FROM fpr.notes;\nDROP TABLE fpr.posts CASCADE;\nINSERT INTO fpr.nope VALUES (1);\nCOMMIT;\n").unwrap();
        let err = dump::import(&report, e, &mut c, &bad, false, &never).await.err().unwrap();
        assert!(err.contains("Nothing was changed"), "{}", err);
        assert_eq!(rows(&q(e, &mut c, "SELECT count(*) FROM fpr.notes").await)[0][0], json!(2));
        assert_eq!(rows(&q(e, &mut c, "SELECT count(*) FROM fpr.posts").await)[0][0], json!(3));

        q(e, &mut c, "DROP SCHEMA fpr CASCADE").await;
        let _ = run_sql(e, &mut c, "DROP ROLE IF EXISTS fp_reader", 1, &never).await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Read only (DbSpec.read_only): the server refuses every change, of rows and of tables.
    #[tokio::test]
    #[ignore]
    async fn live_read_only() {
        for (var, engine, admin_db) in [("FP_MYSQL", "mysql", None), ("FP_PG", "postgres", Some("postgres"))] {
            let Some(admin) = spec(var, engine, admin_db) else { continue };
            let e = if engine == "mysql" { Engine::MySql } else { Engine::Postgres };
            let mut c = connect(e, &admin, None).await.unwrap();
            if e == Engine::MySql {
                q(e, &mut c, "DROP DATABASE IF EXISTS fp_ro; CREATE DATABASE fp_ro").await;
            } else {
                q(e, &mut c, "DROP DATABASE IF EXISTS fp_ro WITH (FORCE)").await;
                q(e, &mut c, "CREATE DATABASE fp_ro").await;
            }
            let mut on = spec(var, engine, Some("fp_ro")).unwrap();
            let mut w = connect(e, &on, None).await.unwrap();
            q(e, &mut w, "CREATE TABLE t (id INT PRIMARY KEY); INSERT INTO t VALUES (1)").await;
            drop(w);
            on.read_only = Some(true);
            let mut ro = connect(e, &on, None).await.unwrap();
            let never = AtomicBool::new(false);
            let mut let_through = vec![];
            for s in ["INSERT INTO t VALUES (2)", "UPDATE t SET id = 3", "DELETE FROM t", "CREATE TABLE u (id INT)", "ALTER TABLE t ADD COLUMN x INT", "TRUNCATE TABLE t", "DROP TABLE t"] {
                if run_sql(e, &mut ro, s, 10, &never).await.is_ok() {
                    let_through.push(s);
                }
            }
            assert_eq!(rows(&q(e, &mut ro, "SELECT count(*) FROM t").await)[0][0], json!(1), "{}: reading still works", engine);
            drop(ro);
            assert!(let_through.is_empty(), "{} let these through read only: {:?}", engine, let_through);
            if e == Engine::MySql {
                q(e, &mut c, "DROP DATABASE fp_ro").await;
            } else {
                q(e, &mut c, "DROP DATABASE fp_ro WITH (FORCE)").await;
            }
        }
    }
}
