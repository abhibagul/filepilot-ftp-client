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
//!
//! Some servers give a login folder nobody may write to (chrooted SFTP: only
//! a folder inside it is writable). Then the bin goes at the top of the
//! deleted item's first folder under the login folder, unless that folder
//! looks like a website (public_html, www…): there it asks before erasing,
//! as without a bin. Listing looks in every such bin.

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
    /// The bin it is in (set when listed; a connection can have more than one).
    #[serde(default)]
    pub bin: String,
}

/// Folders served as websites: no bin goes there, it would publish what was deleted.
const WEB_ROOTS: &[&str] = &["public_html", "www", "htdocs", "html", "httpdocs", "web", "wwwroot", "public", "site", "sites", "domains"];

/// A bin outside the login folder still refuses to be served, in case it is
/// under a website after all (Apache reads this; others ignore it).
const DENY_WEB: &str = "Require all denied\nDeny from all\n";

/// How many folders of the login folder are looked through for bins.
const MAX_FALLBACK_SCAN: usize = 60;

/// Where a connection's bin is.
#[derive(Debug, Clone)]
pub struct Bin {
    /// The bin in the login folder (where it goes when it can).
    pub root: String,
    /// The login folder, to find other bins inside it.
    home: Option<String>,
}

/// Is `path` (with `/`) the same as or below `dir`?
fn under(path: &str, dir: &str) -> bool {
    let d = dir.trim_end_matches('/');
    d.is_empty() || path == d || path.starts_with(&format!("{}/", d))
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
        Bin { root: join(&home, BIN_DIR), home: Some(home) }
    }

    /// A bin at `root` only (no other bins looked for).
    pub fn at(root: impl Into<String>) -> Bin {
        Bin { root: root.into(), home: None }
    }

    /// A bin at `root` in the login folder `home`, which may hold other bins.
    pub fn in_home(home: impl Into<String>) -> Bin {
        let home = home.into();
        Bin { root: join(&home, BIN_DIR), home: Some(home) }
    }

    /// Is `path` in a bin (deleting there erases for good)?
    pub fn contains(&self, path: &str) -> bool {
        let p = path.trim_end_matches('/');
        p == self.root || p.starts_with(&format!("{}/", self.root)) || p.split('/').any(|c| c == BIN_DIR)
    }

    /// The bin to use for `path` when the login folder's cannot be made: at
    /// the top of its first folder under the login folder, never a website's.
    fn fallback_for(&self, path: &str) -> Option<String> {
        let home = self.home.as_deref()?;
        let p = path.trim_end_matches('/');
        if !under(p, home) || p == home.trim_end_matches('/') {
            return None;
        }
        let rest = p[home.trim_end_matches('/').len()..].trim_start_matches('/');
        let mut parts = rest.split('/');
        let top = parts.next()?;
        // The item itself is directly in the login folder: no folder to use.
        parts.next()?;
        if WEB_ROOTS.iter().any(|w| top.eq_ignore_ascii_case(w)) {
            return None;
        }
        Some(join(&join(home, top), BIN_DIR))
    }

    /// Every bin of the connection that exists: the login folder's, and those
    /// at the top of its folders (used where the login folder is read-only).
    pub async fn roots(&self, p: &dyn TransferProvider) -> Vec<String> {
        let mut roots = vec![self.root.clone()];
        let Some(home) = self.home.as_deref() else { return roots };
        // A login folder with its own bin is writable: no others are made.
        if matches!(p.stat(&self.root).await, Ok(e) if e.entry_type == EntryType::Directory) {
            return roots;
        }
        let Ok(entries) = p.list_dir(home).await else { return roots };
        for e in entries.iter().filter(|e| e.entry_type == EntryType::Directory && e.name != BIN_DIR).take(MAX_FALLBACK_SCAN) {
            let candidate = join(&join(home, e.name.trim_end_matches('/')), BIN_DIR);
            if p.stat(&candidate).await.is_ok() {
                roots.push(candidate);
            }
        }
        roots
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
        let mut root = self.root.clone();
        let mut dir = join(&root, &id);
        if let Err(first) = p.mkdir(&dir, true).await {
            // The login folder is read-only: the top of the item's own folder.
            let Some(other) = self.fallback_for(path) else { return Err(first) };
            dir = join(&other, &id);
            p.mkdir(&dir, true).await.map_err(|_| first)?;
            let _ = write_text(p, &join(&other, ".htaccess"), DENY_WEB).await;
            root = other;
        }
        if let Err(e) = p.rename(path, &join(&dir, &name)).await {
            // Leave no empty folder behind.
            let _ = p.rmdir(&dir, true).await;
            return Err(e);
        }
        let item = BinItem {
            id,
            name,
            original_path: path.trim_end_matches('/').to_string(),
            deleted_at: now,
            is_dir,
            size: if is_dir { None } else { entry.size },
            bin: root,
        };
        // Without its note the item is still listed (from its folder), only
        // without where it came from, so a failure here is not fatal.
        let _ = write_text(p, &join(&dir, META), &serde_json::to_string(&item).unwrap_or_default()).await;
        Ok(item)
    }

    /// What is in the bins, newest first.
    pub async fn list(&self, p: &dyn TransferProvider) -> Result<Vec<BinItem>, ProviderError> {
        let mut items = Vec::new();
        for root in self.roots(p).await {
            items.extend(self.list_one(p, &root).await?);
        }
        items.sort_by_key(|i| std::cmp::Reverse(i.deleted_at));
        Ok(items)
    }

    /// What is in the bin at `root`.
    async fn list_one(&self, p: &dyn TransferProvider, root: &str) -> Result<Vec<BinItem>, ProviderError> {
        let entries = match p.list_dir(root).await {
            Ok(e) => e,
            Err(ProviderError::NotFound(_)) => return Ok(vec![]),
            // Not every server says "not found" for a missing folder (FTP: 550).
            Err(e) => {
                // Only a bin folder that is there but cannot be read is an error.
                return match p.stat(root).await {
                    Ok(x) if x.entry_type == EntryType::Directory => Err(e),
                    _ => Ok(vec![]),
                };
            }
        };
        let mut items = Vec::new();
        for e in entries.iter().filter(|e| e.entry_type == EntryType::Directory) {
            let id = e.name.trim_end_matches('/').to_string();
            let dir = join(root, &id);
            match read_text(p, &join(&dir, META)).await.ok().and_then(|t| serde_json::from_str::<BinItem>(&t).ok()) {
                Some(mut item) => {
                    item.id = id;
                    item.bin = root.to_string();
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
                            bin: root.to_string(),
                        });
                    }
                }
            }
        }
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
        let dir = join(if item.bin.is_empty() { &self.root } else { &item.bin }, id);
        p.rename(&join(&dir, &item.name), &target).await?;
        let _ = p.rmdir(&dir, true).await;
        Ok(target)
    }

    /// Erase an item from the bin for good (from whichever bin holds it).
    pub async fn erase(&self, p: &dyn TransferProvider, id: &str) -> Result<(), ProviderError> {
        if id.is_empty() || id.contains('/') || id.contains("..") {
            return Err(ProviderError::Other("Not an item of the bin".into()));
        }
        for root in self.roots(p).await {
            let dir = join(&root, id);
            if p.stat(&dir).await.is_ok() {
                return p.rmdir(&dir, true).await;
            }
        }
        Err(ProviderError::NotFound(format!("{} is no longer in the bin", id)))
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

    /// A login folder where no bin can be made (here: a file is in the way,
    /// as a read-only folder would refuse it), with uploads/ writable.
    fn read_only_home() -> (Tmp, LocalProvider, Bin, String) {
        let (t, p, _, root) = setup();
        std::fs::write(t.path().join(BIN_DIR), "not a folder").unwrap();
        std::fs::create_dir_all(t.path().join("uploads/site")).unwrap();
        std::fs::write(t.path().join("uploads/site/a.txt"), "keep me").unwrap();
        std::fs::write(t.path().join("top.txt"), "top").unwrap();
        (t, p, Bin::in_home(root.clone()), root)
    }

    #[tokio::test]
    async fn a_read_only_login_folder_puts_the_bin_in_the_top_folder() {
        let (_t, p, bin, root) = read_only_home();
        let file = join(&root, "uploads/site/a.txt");
        let item = bin.put(&p, &file, 1_700_000_000, "ro").await.unwrap();
        let other = join(&root, &format!("uploads/{}", BIN_DIR));
        assert_eq!(item.bin, other);
        // It refuses to be served, should uploads/ be a website after all.
        assert!(std::fs::read_to_string(format!("{}/.htaccess", other)).unwrap().contains("denied"));
        // Listed, put back and erased from there.
        let listed = bin.list(&p).await.unwrap();
        assert_eq!(listed.iter().map(|i| (i.id.as_str(), i.bin.as_str())).collect::<Vec<_>>(), vec![(item.id.as_str(), other.as_str())]);
        assert_eq!(bin.restore(&p, &item.id).await.unwrap(), file);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "keep me");
        let again = bin.put(&p, &file, 1_700_000_100, "r2").await.unwrap();
        bin.erase(&p, &again.id).await.unwrap();
        assert!(bin.list(&p).await.unwrap().is_empty());
        // Deleting inside that bin erases for good.
        assert!(bin.contains(&join(&other, "x")));
    }

    #[tokio::test]
    async fn no_bin_in_a_website_or_for_what_is_directly_in_the_login_folder() {
        let (_t, p, bin, root) = read_only_home();
        std::fs::create_dir_all(format!("{}/public_html", root)).unwrap();
        std::fs::write(format!("{}/public_html/index.php", root), "<?php").unwrap();
        // A website folder would publish the bin: refused, the file stays.
        assert!(bin.put(&p, &join(&root, "public_html/index.php"), 1, "w").await.is_err());
        assert!(p.stat(&join(&root, "public_html/index.php")).await.is_ok());
        assert!(p.stat(&join(&root, &format!("public_html/{}", BIN_DIR))).await.is_err());
        // Directly in the login folder: there is no folder to use.
        assert!(bin.put(&p, &join(&root, "top.txt"), 1, "t").await.is_err());
        assert!(p.stat(&join(&root, "top.txt")).await.is_ok());
    }
}
