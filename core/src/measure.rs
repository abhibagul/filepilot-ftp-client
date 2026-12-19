//! How much a set of files and folders covers (files, folders, bytes),
//! counted through the provider, so a delete can say "1,240 files, 3.2 GB,
//! in 3 folders" before it happens. Counting stops at a number of entries or
//! a deadline; then `complete` is false and the numbers are a lower bound.

use serde::Serialize;
use std::collections::VecDeque;
use std::time::Instant;

use crate::provider::{EntryType, TransferProvider};

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Measure {
    pub files: u64,
    pub folders: u64,
    pub bytes: u64,
    /// Everything was counted (else the numbers are "at least").
    pub complete: bool,
}

/// Count what `targets` (path, is it a folder) cover.
pub async fn measure(p: &dyn TransferProvider, targets: &[(String, bool)], max_entries: u64, deadline: Instant) -> Measure {
    let mut m = Measure { complete: true, ..Default::default() };
    let mut queue: VecDeque<String> = VecDeque::new();
    for (path, is_dir) in targets {
        if *is_dir {
            m.folders += 1;
            queue.push_back(path.clone());
        } else {
            m.files += 1;
            if let Ok(e) = p.stat(path).await {
                m.bytes += e.size.unwrap_or(0);
            }
        }
    }
    while let Some(dir) = queue.pop_front() {
        if m.files + m.folders >= max_entries || Instant::now() >= deadline {
            m.complete = false;
            break;
        }
        let Ok(entries) = p.list_dir(&dir).await else {
            // Unreadable: what is inside is not known.
            m.complete = false;
            continue;
        };
        for e in entries {
            if e.name == "." || e.name == ".." || e.path == "PARENT_DIR" {
                continue;
            }
            match e.entry_type {
                EntryType::Directory => {
                    m.folders += 1;
                    queue.push_back(e.path.clone());
                }
                _ => {
                    m.files += 1;
                    m.bytes += e.size.unwrap_or(0);
                }
            }
        }
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider::local::LocalProvider;
    use std::time::Duration;

    #[tokio::test]
    async fn counts_files_folders_and_bytes_and_stops_when_told() {
        let root = std::env::temp_dir().join(format!("fp-measure-{}", rand::random::<u64>()));
        std::fs::create_dir_all(root.join("site/css/old")).unwrap();
        std::fs::write(root.join("site/index.html"), "12345").unwrap();
        std::fs::write(root.join("site/css/a.css"), "123").unwrap();
        std::fs::write(root.join("site/css/old/b.css"), "12").unwrap();
        std::fs::write(root.join("notes.txt"), "1234567890").unwrap();
        let path = |p: &str| root.join(p).to_string_lossy().replace('\\', "/");
        let p = LocalProvider::new();
        let soon = Instant::now() + Duration::from_secs(10);

        let m = measure(&p, &[(path("site"), true), (path("notes.txt"), false)], 1000, soon).await;
        assert_eq!(m, Measure { files: 4, folders: 3, bytes: 20, complete: true });

        // A cap on entries: a lower bound, marked so.
        let m = measure(&p, &[(path("site"), true)], 2, soon).await;
        assert!(!m.complete);
        let _ = std::fs::remove_dir_all(&root);
    }
}
