//! "Find what changed": files under a folder changed in the last N minutes,
//! newest first. On SSH servers `find` does it on the server in one go, and
//! also reports the change time (ctime), which a script cannot set back: a
//! file whose ctime is recent but whose modified time is old had its time
//! set back, which is worth a look after a break-in. Elsewhere the folders
//! are walked through the provider, up to a number of entries or a deadline.

use chrono::{DateTime, Duration as ChronoDuration, TimeZone, Utc};
use serde::Serialize;
use std::collections::VecDeque;
use std::time::Instant;

use crate::provider::{shell_quote, EntryType, TransferProvider};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ChangedFile {
    pub path: String,
    pub size: u64,
    pub modified: Option<DateTime<Utc>>,
    /// When the file's details last changed (servers with `find` only).
    pub changed: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Changed {
    pub files: Vec<ChangedFile>,
    /// Everything was looked at (else: stopped at the limit or the deadline).
    pub complete: bool,
    /// The server searched itself (`find`), so change times are known.
    pub by_server: bool,
}

/// The bin is not news.
const SKIP_DIR: &str = ".filepilot-bin";

/// The `find` command: a marker line when GNU find is there, then
/// "mtime<TAB>ctime<TAB>size<TAB>path" per file.
pub fn find_command(root: &str, minutes: u64, limit: usize) -> String {
    let r = shell_quote(root);
    format!(
        "if find {r} -maxdepth 0 -printf '' >/dev/null 2>&1; then echo @@FP; \
         find {r} -name {skip} -prune -o -type f \\( -mmin -{m} -o -cmin -{m} \\) -printf '%T@\\t%C@\\t%s\\t%p\\n' 2>/dev/null | head -n {n}; fi",
        r = r,
        skip = SKIP_DIR,
        m = minutes.max(1),
        n = limit + 1,
    )
}

fn epoch(s: &str) -> Option<DateTime<Utc>> {
    let secs: f64 = s.trim().parse().ok()?;
    Utc.timestamp_opt(secs.trunc() as i64, ((secs.fract()) * 1e9) as u32).single()
}

/// What `find_command` printed; None when the server has no GNU find.
pub fn parse_find(stdout: &str, limit: usize) -> Option<(Vec<ChangedFile>, bool)> {
    let mut lines = stdout.lines();
    if lines.next()?.trim() != "@@FP" {
        return None;
    }
    let mut files = Vec::new();
    let mut complete = true;
    for line in lines {
        let mut f = line.splitn(4, '\t');
        let (Some(m), Some(c), Some(size), Some(path)) = (f.next(), f.next(), f.next(), f.next()) else { continue };
        if files.len() == limit {
            complete = false;
            break;
        }
        files.push(ChangedFile { path: path.to_string(), size: size.trim().parse().unwrap_or(0), modified: epoch(m), changed: epoch(c) });
    }
    Some((files, complete))
}

fn newest_first(files: &mut [ChangedFile]) {
    let when = |f: &ChangedFile| f.modified.max(f.changed);
    files.sort_by(|a, b| when(b).cmp(&when(a)).then_with(|| a.path.cmp(&b.path)));
}

/// Files under `root` changed in the last `minutes`, newest first, at most `limit`.
pub async fn changed_since(p: &dyn TransferProvider, root: &str, minutes: u64, limit: usize, max_entries: u64, deadline: Instant) -> Changed {
    if let Ok(Some(out)) = p.exec(&find_command(root, minutes, limit), None).await {
        if let Some((mut files, complete)) = parse_find(&out.stdout, limit) {
            newest_first(&mut files);
            return Changed { files, complete, by_server: true };
        }
    }

    let since = Utc::now() - ChronoDuration::minutes(minutes as i64);
    let mut out = Changed { complete: true, ..Default::default() };
    let mut queue = VecDeque::from([root.to_string()]);
    let mut seen: u64 = 0;
    while let Some(dir) = queue.pop_front() {
        if seen >= max_entries || Instant::now() >= deadline || out.files.len() >= limit {
            out.complete = false;
            break;
        }
        let Ok(entries) = p.list_dir(&dir).await else {
            out.complete = false;
            continue;
        };
        for e in entries {
            seen += 1;
            if e.name == "." || e.name == ".." {
                continue;
            }
            match e.entry_type {
                EntryType::Directory if e.name != SKIP_DIR => queue.push_back(e.path),
                EntryType::File if e.modified.is_some_and(|m| m >= since) => out.files.push(ChangedFile {
                    path: e.path,
                    size: e.size.unwrap_or(0),
                    modified: e.modified,
                    changed: None,
                }),
                _ => {}
            }
        }
    }
    if out.files.len() > limit {
        out.files.truncate(limit);
        out.complete = false;
    }
    newest_first(&mut out.files);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider::local::LocalProvider;
    use std::time::Duration;

    #[test]
    fn reads_what_find_printed() {
        let out = "@@FP\n1734480000.5\t1734480000.5\t12\t/var/www/a b.php\n1600000000\t1734490000\t5\t/var/www/old.php\nbroken line\n";
        let (files, complete) = parse_find(out, 10).unwrap();
        assert!(complete);
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].path, "/var/www/a b.php");
        assert_eq!(files[0].size, 12);
        assert_eq!(files[1].modified.unwrap().timestamp(), 1_600_000_000);
        assert_eq!(files[1].changed.unwrap().timestamp(), 1_734_490_000);
        // No GNU find: no marker, so the folders are walked instead.
        assert!(parse_find("", 10).is_none());
        assert!(parse_find("find: unknown predicate `-printf'\n", 10).is_none());
        // More than the limit: cut, and said so.
        let (files, complete) = parse_find(out, 1).unwrap();
        assert_eq!((files.len(), complete), (1, false));
    }

    #[test]
    fn the_command_quotes_the_folder() {
        let c = find_command("/var/www/it's", 60, 500);
        assert!(c.contains("'/var/www/it'\\''s'"));
        assert!(c.contains("-mmin -60 -o -cmin -60"));
        assert!(c.contains("head -n 501"));
    }

    #[tokio::test]
    async fn walks_folders_where_there_is_no_find() {
        let root = std::env::temp_dir().join(format!("fp-changed-{}", rand::random::<u64>()));
        std::fs::create_dir_all(root.join("site/css")).unwrap();
        std::fs::create_dir_all(root.join(".filepilot-bin/1-x")).unwrap();
        std::fs::write(root.join("site/index.php"), "new").unwrap();
        std::fs::write(root.join("site/css/a.css"), "new").unwrap();
        std::fs::write(root.join(".filepilot-bin/1-x/gone.txt"), "binned").unwrap();
        let old = root.join("site/old.txt");
        std::fs::write(&old, "old").unwrap();
        let f = std::fs::File::options().write(true).open(&old).unwrap();
        f.set_modified(std::time::SystemTime::now() - Duration::from_secs(3 * 86_400)).unwrap();
        drop(f);

        let p = LocalProvider::new();
        let r = root.to_string_lossy().replace('\\', "/");
        let found = changed_since(&p, &r, 24 * 60, 100, 10_000, Instant::now() + Duration::from_secs(10)).await;
        let mut names: Vec<String> = found.files.iter().map(|f| f.path.rsplit(['/', '\\']).next().unwrap().to_string()).collect();
        names.sort();
        assert_eq!(names, vec!["a.css", "index.php"]);
        assert!(found.complete);
        assert!(!found.by_server);
        std::fs::remove_dir_all(&root).ok();
    }
}
