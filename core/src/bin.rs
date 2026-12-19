//! The bin: deleting on a server moves things here instead of erasing them,
//! so they can be restored.
//!
//! Each deleted item gets its own folder in `.filepilot-bin/` at the top of
//! the connection (the login folder on SFTP and FTP, the root of a bucket),
//! named `<unix seconds>-<random>`, holding the item under its own name and
//! `.filepilot-item.json` (where it came from, when, how big). The bin is
//! kept on the server, so another computer with FilePilot sees it too.
//!
//! The login folder, not the deleted item's folder: a bin inside a web root
//! would publish what was deleted.

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::provider::{EntryType, ProviderError, TransferProvider};

pub const BIN_DIR: &str = ".filepilot-bin";
const META: &str = ".filepilot-item.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BinItem {
    /// The item's folder in the bin.
    pub id: String,
    pub name: String,
    /// Where it was, to put it back.
    pub original_path: String,
    /// Unix seconds.
    pub deleted_at: i64,
    pub is_dir: bool,
    /// Bytes, for a file.
    pub size: Option<u64>,
}

/// Where a connection's bin is.
#[derive(Debug, Clone)]
pub struct Bin {
    pub root: String,
}

fn join(dir: &str, name: &str) -> String {
    format!("{}/{}", dir.trim_end_matches('/'), name.trim_start_matches('/'))
}

fn parent(path: &str) -> String {
    let t = path.trim_end_matches('/');
    match t.rfind('/') {
        Some(0) | None => "/".into(),
        Some(i) => t[..i].to_string(),
    }
}

fn base_name(path: &str) -> String {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or("").to_string()
}

impl Bin {
    /// The bin at the top of the connection (its login folder or bucket root).
    pub async fn of(p: &dyn TransferProvider) -> Bin {
        let home = p.resolve_path(".").await.unwrap_or_else(|_| "/".into());
        Bin { root: join(&home, BIN_DIR) }
    }

    pub fn at(root: impl Into<String>) -> Bin {
        Bin { root: root.into() }
    }

    /// Is `path` the bin or inside it (deleting there erases for good)?
    pub fn contains(&self, path: &str) -> bool {
        let p = path.trim_end_matches('/');
        p == self.root || p.starts_with(&format!("{}/", self.root))
    }

    /// Move `path` to the bin. `now` (unix seconds) and `tag` (a few random
    /// characters) name its folder there.
    pub async fn put(&self, p: &dyn TransferProvider, path: &str, now: i64, tag: &str) -> Result<BinItem, ProviderError> {
        if self.contains(path) {
            return Err(ProviderError::Other("This is already in the bin".into()));
        }
        let entry = p.stat(path).await?;
        let is_dir = entry.entry_type == EntryType::Directory;
        let name = base_name(path);
        let id = format!("{}-{}", now, tag);
        let dir = join(&self.root, &id);
        p.mkdir(&dir, true).await?;
        if let Err(e) = p.rename(path, &join(&dir, &name)).await {
            // Leave no empty folder behind.
            let _ = p.rmdir(&dir, true).await;
            return Err(e);
        }
        let item = BinItem { id, name, original_path: path.trim_end_matches('/').to_string(), deleted_at: now, is_dir, size: if is_dir { None } else { entry.size } };
        // Without its note the item is still listed (from its folder), only
        // without where it came from, so a failure here is not fatal.
        let _ = write_text(p, &join(&dir, META), &serde_json::to_string(&item).unwrap_or_default()).await;
        Ok(item)
    }

    /// What is in the bin, newest first.
    pub async fn list(&self, p: &dyn TransferProvider) -> Result<Vec<BinItem>, ProviderError> {
        let entries = match p.list_dir(&self.root).await {
            Ok(e) => e,
            Err(ProviderError::NotFound(_)) => return Ok(vec![]),
            // Not every server says "not found" for a missing folder (FTP: 550).
            Err(e) => {
                if p.stat(&self.root).await.is_err() {
                    return Ok(vec![]);
                }
                return Err(e);
            }
        };
        let mut items = Vec::new();
        for e in entries.iter().filter(|e| e.entry_type == EntryType::Directory) {
            let id = e.name.trim_end_matches('/').to_string();
            let dir = join(&self.root, &id);
            match read_text(p, &join(&dir, META)).await.ok().and_then(|t| serde_json::from_str::<BinItem>(&t).ok()) {
                Some(mut item) => {
                    item.id = id;
                    items.push(item);
                }
                // No note: what is in its folder, and when from its name.
                None => {
                    let inside = p.list_dir(&dir).await.unwrap_or_default();
                    if let Some(first) = inside.iter().find(|x| x.name != META) {
                        let deleted_at = id.split('-').next().and_then(|s| s.parse().ok()).unwrap_or(0);
                        items.push(BinItem {
                            id: id.clone(),
                            name: first.name.clone(),
                            original_path: String::new(),
                            deleted_at,
                            is_dir: first.entry_type == EntryType::Directory,
                            size: first.size,
                        });
                    }
                }
            }
        }
        items.sort_by_key(|i| std::cmp::Reverse(i.deleted_at));
        Ok(items)
    }

    /// Put an item back where it was. If something is there now, it comes
    /// back next to it as "name (restored)". Returns where it went.
    pub async fn restore(&self, p: &dyn TransferProvider, id: &str) -> Result<String, ProviderError> {
        let item = self
            .list(p)
            .await?
            .into_iter()
            .find(|i| i.id == id)
            .ok_or_else(|| ProviderError::NotFound(format!("{} is no longer in the bin", id)))?;
        if item.original_path.is_empty() {
            return Err(ProviderError::Other("Where this came from is not known: download it from the bin instead".into()));
        }
        let mut target = item.original_path.clone();
        if p.stat(&target).await.is_ok() {
            let (stem, ext) = match item.name.rfind('.') {
                Some(i) if i > 0 && !item.is_dir => (&item.name[..i], &item.name[i..]),
                _ => (item.name.as_str(), ""),
            };
            let folder = parent(&target);
            let mut n = 1;
            loop {
                let label = if n == 1 { " (restored)".to_string() } else { format!(" (restored {})", n) };
                target = join(&folder, &format!("{}{}{}", stem, label, ext));
                if p.stat(&target).await.is_err() {
                    break;
                }
                n += 1;
            }
        }
        let _ = p.mkdir(&parent(&target), true).await;
        let dir = join(&self.root, id);
        p.rename(&join(&dir, &item.name), &target).await?;
        let _ = p.rmdir(&dir, true).await;
        Ok(target)
    }

    /// Erase an item from the bin for good.
    pub async fn erase(&self, p: &dyn TransferProvider, id: &str) -> Result<(), ProviderError> {
        if id.is_empty() || id.contains('/') || id.contains("..") {
            return Err(ProviderError::Other("Not an item of the bin".into()));
        }
        p.rmdir(&join(&self.root, id), true).await
    }

    /// Erase what was deleted more than `days` ago. Returns how many.
    pub async fn erase_older_than(&self, p: &dyn TransferProvider, days: u32, now: i64) -> Result<usize, ProviderError> {
        let cutoff = now - i64::from(days) * 86_400;
        let mut n = 0;
        for item in self.list(p).await? {
            if item.deleted_at > 0 && item.deleted_at < cutoff && self.erase(p, &item.id).await.is_ok() {
                n += 1;
            }
        }
        Ok(n)
    }
}

async fn write_text(p: &dyn TransferProvider, path: &str, text: &str) -> Result<(), ProviderError> {
    let mut w = p.write_file(path, 0, Some(text.len() as u64)).await?;
    w.write_all(text.as_bytes()).await?;
    w.shutdown().await?;
    Ok(())
}

async fn read_text(p: &dyn TransferProvider, path: &str) -> Result<String, ProviderError> {
    let mut r = p.read_file(path, 0).await?;
    let mut s = String::new();
    r.read_to_string(&mut s).await?;
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider::local::LocalProvider;

    /// A fresh folder for one test, removed afterwards.
    struct Tmp(std::path::PathBuf);
    impl Tmp {
        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn setup() -> (Tmp, LocalProvider, Bin, String) {
        let tmp = Tmp(std::env::temp_dir().join(format!("fp-bin-{}", rand::random::<u64>())));
        std::fs::create_dir_all(tmp.path()).unwrap();
        let root = tmp.path().to_string_lossy().replace('\\', "/");
        std::fs::create_dir_all(tmp.path().join("www/img")).unwrap();
        std::fs::write(tmp.path().join("www/index.html"), "<h1>hi</h1>").unwrap();
        std::fs::write(tmp.path().join("www/img/logo.png"), "png").unwrap();
        let bin = Bin::at(join(&root, BIN_DIR));
        (tmp, LocalProvider::new(), bin, root)
    }

    #[tokio::test]
    async fn a_deleted_file_can_be_put_back() {
        let (_t, p, bin, root) = setup();
        let file = join(&root, "www/index.html");
        let item = bin.put(&p, &file, 1_700_000_000, "abc").await.unwrap();
        assert_eq!((item.name.as_str(), item.is_dir, item.size), ("index.html", false, Some(11)));
        assert!(p.stat(&file).await.is_err());
        let listed = bin.list(&p).await.unwrap();
        assert_eq!(listed, vec![item.clone()]);
        assert_eq!(bin.restore(&p, &item.id).await.unwrap(), file);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "<h1>hi</h1>");
        assert!(bin.list(&p).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_folder_goes_whole_and_comes_back_beside_a_new_one() {
        let (_t, p, bin, root) = setup();
        let folder = join(&root, "www/img");
        let item = bin.put(&p, &folder, 1_700_000_000, "f1").await.unwrap();
        assert!(item.is_dir);
        // Meanwhile a new img folder was made.
        std::fs::create_dir_all(format!("{}/www/img", root)).unwrap();
        let back = bin.restore(&p, &item.id).await.unwrap();
        assert_eq!(back, join(&root, "www/img (restored)"));
        assert_eq!(std::fs::read_to_string(format!("{}/logo.png", back)).unwrap(), "png");
    }

    #[tokio::test]
    async fn old_items_are_erased_and_the_bin_is_not_put_in_itself() {
        let (_t, p, bin, root) = setup();
        let old = bin.put(&p, &join(&root, "www/index.html"), 1_000, "old").await.unwrap();
        let new = bin.put(&p, &join(&root, "www/img"), 2_000_000, "new").await.unwrap();
        assert_eq!(bin.list(&p).await.unwrap().iter().map(|i| i.id.clone()).collect::<Vec<_>>(), vec![new.id.clone(), old.id.clone()]);
        // 31 days after the old one: only it is older than 30 days.
        assert_eq!(bin.erase_older_than(&p, 30, 1_000 + 31 * 86_400).await.unwrap(), 1);
        assert_eq!(bin.list(&p).await.unwrap().len(), 1);
        assert!(bin.put(&p, &join(&bin.root, &new.id), 3_000_000, "x").await.is_err());
        assert!(bin.erase(&p, "../www").await.is_err());
    }
}
