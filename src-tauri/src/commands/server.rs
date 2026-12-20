//! Small helpers that ask the server itself: user and group names, links,
//! recently changed files and packed folder downloads.

use crate::commands::sudo::{valid_link_target, SYMLINK};
use crate::state::{ActiveConnection, AppState};
use filepilot_core::provider::{parse_id_names, shell_quote, ID_NAMES_COMMAND};
use serde::Serialize;
use std::collections::HashMap;
use std::time::Duration;
use tauri::State;

async fn connection(state: &AppState, connection_id: &str) -> Result<ActiveConnection, String> {
    state
        .connections
        .read()
        .await
        .get(connection_id)
        .cloned()
        .ok_or_else(|| format!("Connection {} not found", connection_id))
}

#[derive(Debug, Serialize, Default)]
pub struct IdNames {
    pub users: HashMap<String, String>,
    pub groups: HashMap<String, String>,
}

/// User and group names by id, for the Owner and Group columns (SFTP lists
/// ids). Empty where the server runs no commands (FTP, cloud, SFTP-only
/// accounts) or does not answer within a few seconds.
#[tauri::command]
pub async fn id_names(state: State<'_, AppState>, connection_id: String) -> Result<IdNames, String> {
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    // An account limited to SFTP may never answer a command: do not wait long.
    let out = match tokio::time::timeout(Duration::from_secs(4), provider.exec(ID_NAMES_COMMAND, None)).await {
        Ok(Ok(Some(out))) => out,
        _ => return Ok(IdNames::default()),
    };
    let (users, groups) = parse_id_names(&out.stdout);
    Ok(IdNames { users, groups })
}

/// Make a symbolic link at `link` (a full path) to `target` (absolute, or
/// relative to the link's folder). `replace` swaps an existing link, never a
/// real file. On servers this needs SSH (SFTP); errors that mean "not
/// allowed" say "Permission denied", so the page can offer sudo.
#[tauri::command]
pub async fn create_symlink(
    state: State<'_, AppState>,
    connection_id: String,
    target: String,
    link: String,
    replace: bool,
) -> Result<(), String> {
    valid_link_target(&target)?;
    if connection_id == "local" {
        return local_symlink(&target, &link, replace);
    }
    super::file_ops::check_write_freeze(&state, &connection_id).await?;
    if !link.starts_with('/') {
        return Err(format!("Not a full path on the server: {}", link));
    }
    let cmd = format!(
        "sh -c {} sh {} {} {}",
        shell_quote(SYMLINK),
        shell_quote(&target),
        shell_quote(&link),
        if replace { "replace" } else { "new" }
    );
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    let out = provider
        .exec(&cmd, None)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Links can only be made on SFTP (SSH) servers".to_string())?;
    if out.exit_status == 0 {
        Ok(())
    } else {
        let msg = out.stderr.trim();
        Err(if msg.is_empty() { "The server could not make the link".to_string() } else { msg.to_string() })
    }
}

fn local_symlink(target: &str, link: &str, replace: bool) -> Result<(), String> {
    let link_path = std::path::Path::new(link);
    if let Ok(meta) = std::fs::symlink_metadata(link_path) {
        let name = link_path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if !meta.file_type().is_symlink() {
            return Err(format!("{} already exists and is not a link", name));
        }
        if !replace {
            return Err(format!("A link named {} is already there", name));
        }
        // A link to a folder is removed as a folder on Windows.
        std::fs::remove_file(link_path).or_else(|_| std::fs::remove_dir(link_path)).map_err(|e| e.to_string())?;
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link_path).map_err(|e| e.to_string())
    }
    #[cfg(windows)]
    {
        let resolved = link_path.parent().map(|d| d.join(target)).unwrap_or_else(|| target.into());
        let made = if resolved.is_dir() {
            std::os::windows::fs::symlink_dir(target, link_path)
        } else {
            std::os::windows::fs::symlink_file(target, link_path)
        };
        made.map_err(|e| {
            if e.raw_os_error() == Some(1314) {
                "Windows only lets you make links with Developer Mode on (Settings → For developers) or as administrator".to_string()
            } else {
                e.to_string()
            }
        })
    }
}

/// Files under `root` changed in the last `minutes`, newest first (at most
/// 2,000; a walk stops after 100,000 entries or 30 seconds).
#[tauri::command]
pub async fn find_changed(
    state: State<'_, AppState>,
    connection_id: String,
    root: String,
    minutes: u64,
) -> Result<filepilot_core::changed::Changed, String> {
    use filepilot_core::changed::changed_since;
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    if connection_id == "local" {
        let local = filepilot_core::provider::local::LocalProvider::new();
        return Ok(changed_since(&local, &root, minutes, 2000, 100_000, deadline).await);
    }
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    Ok(changed_since(&**provider, &root, minutes, 2000, 100_000, deadline).await)
}

// ── Download packed ─────────────────────────────────────────────────────
//
// A folder of many small files downloads much faster as one archive: the
// server packs it (tar + gzip) into a private temporary folder, the normal
// transfer engine downloads that one file (progress, pause, resume), and it
// is unpacked here. Both temporary copies are removed afterwards.

/// Pack `$2` (in folder `$1`) into a fresh private temporary folder; print
/// the archive's path and size. tar's exit 1 ("a file changed while it was
/// read") still gives a usable archive.
const PACK: &str = r#"command -v tar >/dev/null 2>&1 || { echo "This server has no tar command" >&2; exit 3; }
d=$(mktemp -d "${TMPDIR:-/tmp}/.filepilot-pack-XXXXXXXX") || exit 4
chmod 700 "$d"
tar -czf "$d/$2.tar.gz" --exclude=.filepilot-bin -C "$1" -- "$2"; s=$?
if [ "$s" -gt 1 ]; then rm -rf -- "$d"; exit "$s"; fi
echo "$d/$2.tar.gz"; wc -c < "$d/$2.tar.gz"; exit "$s""#;

#[derive(Debug, Serialize)]
pub struct Packed {
    /// The archive on the server.
    pub archive: String,
    pub bytes: u64,
    /// Packed, but some files changed meanwhile.
    pub warning: Option<String>,
}

/// Is `archive` one of ours (so removing its folder is safe)?
fn is_pack_archive(archive: &str) -> bool {
    archive.starts_with('/')
        && !archive.split('/').any(|c| c == "..")
        && archive.rsplit('/').nth(1).is_some_and(|dir| dir.starts_with(".filepilot-pack-"))
        && archive.ends_with(".tar.gz")
}

#[tauri::command]
pub async fn pack_remote(state: State<'_, AppState>, connection_id: String, folder: String) -> Result<Packed, String> {
    let folder = folder.trim_end_matches('/').to_string();
    if !folder.starts_with('/') || folder.split('/').any(|c| c == "..") || folder.is_empty() {
        return Err(format!("Not a folder that can be packed: {}", folder));
    }
    let (parent, name) = folder.rsplit_once('/').map(|(p, n)| (if p.is_empty() { "/" } else { p }, n)).unwrap_or(("/", folder.as_str()));
    let cmd = format!("sh -c {} sh {} {}", shell_quote(PACK), shell_quote(parent), shell_quote(name));
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    let out = provider
        .exec(&cmd, None)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Packing needs an SFTP (SSH) server".to_string())?;
    if out.exit_status > 1 {
        let msg = out.stderr.trim();
        return Err(if msg.is_empty() { format!("Packing failed (tar exit {})", out.exit_status) } else { msg.to_string() });
    }
    let mut lines = out.stdout.lines();
    let archive = lines.next().unwrap_or("").trim().to_string();
    let bytes = lines.next().and_then(|l| l.trim().parse().ok()).unwrap_or(0);
    if !is_pack_archive(&archive) {
        return Err("The server did not say where the archive is".into());
    }
    Ok(Packed {
        archive,
        bytes,
        warning: (out.exit_status == 1).then(|| "Some files changed while they were packed; the copy may not have their latest version".to_string()),
    })
}

/// Remove a packed archive's temporary folder on the server.
#[tauri::command]
pub async fn cleanup_pack(state: State<'_, AppState>, connection_id: String, archive: String) -> Result<(), String> {
    if !is_pack_archive(&archive) {
        return Err("Not a FilePilot archive".into());
    }
    let dir = archive.rsplit_once('/').map(|(d, _)| d).unwrap_or(&archive);
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    let _ = provider.exec(&format!("rm -rf -- {}", shell_quote(dir)), None).await;
    Ok(())
}

#[derive(Debug, Serialize, Default)]
pub struct Unpacked {
    pub files: u64,
    /// `(name in the archive, name used here)`.
    pub renamed: Vec<(String, String)>,
    /// Links in the archive, which are not made here.
    pub links_skipped: u64,
}

/// Unpack a .tar.gz into `dest_dir`: never outside it, links left out, names
/// this computer cannot hold changed (see filepilot_core::winname).
pub fn unpack_into(archive: &std::path::Path, dest_dir: &std::path::Path) -> Result<Unpacked, String> {
    use filepilot_core::winname::{windows_safe_name, STRICT_CHARS};
    use std::path::Component;
    let file = std::fs::File::open(archive).map_err(|e| e.to_string())?;
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(file));
    std::fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;
    let root = dest_dir.canonicalize().map_err(|e| e.to_string())?;
    let mut out = Unpacked::default();
    for entry in tar.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        let kind = entry.header().entry_type();
        if kind.is_symlink() || kind.is_hard_link() {
            out.links_skipped += 1;
            continue;
        }
        if !(kind.is_file() || kind.is_dir()) {
            continue;
        }
        let path = entry.path().map_err(|e| e.to_string())?.into_owned();
        let mut target = root.clone();
        let mut changed = false;
        let mut ok = true;
        for c in path.components() {
            match c {
                Component::Normal(part) => {
                    let part = part.to_string_lossy();
                    let safe = if STRICT_CHARS { windows_safe_name(&part) } else { part.to_string() };
                    changed |= safe != part;
                    target.push(safe);
                }
                Component::CurDir => {}
                _ => ok = false,
            }
        }
        if !ok || target == root {
            continue;
        }
        if kind.is_dir() {
            std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
            continue;
        }
        let parent = target.parent().ok_or("bad path")?;
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        // A link already in the folder must not lead the file elsewhere.
        if !parent.canonicalize().map_err(|e| e.to_string())?.starts_with(&root) {
            continue;
        }
        entry.unpack(&target).map_err(|e| format!("{}: {}", path.display(), e))?;
        out.files += 1;
        if changed {
            out.renamed.push((path.to_string_lossy().to_string(), target.strip_prefix(&root).unwrap_or(&target).to_string_lossy().to_string()));
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn unpack_packed(archive: String, dest_dir: String) -> Result<Unpacked, String> {
    tokio::task::spawn_blocking(move || unpack_into(std::path::Path::new(&archive), std::path::Path::new(&dest_dir)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_archives_are_cleaned_up() {
        assert!(is_pack_archive("/tmp/.filepilot-pack-AbC123/site.tar.gz"));
        assert!(is_pack_archive("/home/u/tmp/.filepilot-pack-x/my site.tar.gz"));
        assert!(!is_pack_archive("/var/www/site.tar.gz"));
        assert!(!is_pack_archive("/tmp/.filepilot-pack-x/../../etc/x.tar.gz"));
        assert!(!is_pack_archive("tmp/.filepilot-pack-x/a.tar.gz"));
        assert!(!is_pack_archive("/tmp/.filepilot-pack-x/a.zip"));
    }

    #[test]
    fn unpacks_safely() {
        let dir = std::env::temp_dir().join(format!("fp-unpack-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let archive = dir.join("a.tar.gz");
        {
            let gz = flate2::write::GzEncoder::new(std::fs::File::create(&archive).unwrap(), flate2::Compression::fast());
            let mut b = tar::Builder::new(gz);
            let mut add = |path: &str, data: &[u8]| {
                let mut h = tar::Header::new_gnu();
                h.set_size(data.len() as u64);
                h.set_mode(0o644);
                h.set_entry_type(tar::EntryType::Regular);
                // Write the name raw, so "../" survives into the archive.
                h.as_old_mut().name[..path.len()].copy_from_slice(path.as_bytes());
                h.set_cksum();
                b.append(&h, data).unwrap();
            };
            add("site/index.php", b"<?php");
            add("site/css/a.css", b"body{}");
            add("../escape.txt", b"no");
            let mut link = tar::Header::new_gnu();
            link.set_entry_type(tar::EntryType::Symlink);
            link.set_size(0);
            b.append_link(&mut link, "site/evil", "/etc/passwd").unwrap();
            b.into_inner().unwrap().finish().unwrap();
        }
        let dest = dir.join("out");
        let r = unpack_into(&archive, &dest).unwrap();
        assert_eq!(r.files, 2);
        assert_eq!(r.links_skipped, 1);
        assert_eq!(std::fs::read_to_string(dest.join("site/index.php")).unwrap(), "<?php");
        assert!(dest.join("site/css/a.css").exists());
        assert!(!dir.join("escape.txt").exists());
        assert!(!dest.join("site/evil").exists());
        std::fs::remove_dir_all(&dir).ok();
    }
}

// ── Copy within one place (paste) ─────────────────────────────────────────

/// Is `to` the folder `from` or inside it (a folder copied into itself)?
fn inside(from: &str, to: &str) -> bool {
    let norm = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let (f, t) = (norm(from), norm(to));
    t == f || t.starts_with(&format!("{}/", f))
}

/// Copy a file or folder on this computer, folders with all they hold.
fn copy_local_tree(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    let meta = std::fs::symlink_metadata(from)?;
    if meta.is_dir() {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            copy_local_tree(&entry.path(), &to.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(from, to).map(|_| ())
    }
}

/// Copy `from` to `to` where both are: this computer (no connection), or one
/// server, by the server itself (cloud storage's own copy, or `cp -a` over
/// SSH), so nothing passes through this computer. `false`: this server
/// cannot, so the caller copies it as a transfer.
#[tauri::command]
pub async fn copy_within(state: State<'_, AppState>, connection_id: Option<String>, from: String, to: String) -> Result<bool, String> {
    if inside(&from, &to) {
        return Err("A folder cannot be copied into itself".into());
    }
    let Some(connection_id) = connection_id.filter(|c| c != "local") else {
        let (f, t) = (std::path::PathBuf::from(&from), std::path::PathBuf::from(&to));
        tokio::task::spawn_blocking(move || copy_local_tree(&f, &t))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("Could not copy: {}", e))?;
        return Ok(true);
    };
    super::file_ops::check_write_freeze(&state, &connection_id).await?;
    let conn = connection(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    match provider.copy(&from, &to).await {
        Ok(()) => return Ok(true),
        Err(filepilot_core::provider::ProviderError::Unsupported(_)) => {}
        // Some stores copy files only: try the server's shell next.
        Err(_) if provider.stat(&from).await.map(|e| e.entry_type == filepilot_core::provider::EntryType::Directory).unwrap_or(false) => {}
        Err(e) => return Err(e.to_string()),
    }
    let cmd = format!("cp -a -- {} {}", shell_quote(&from), shell_quote(&to));
    match provider.exec(&cmd, None).await {
        Ok(Some(out)) if out.exit_status == 0 => Ok(true),
        Ok(Some(out)) => Err(format!("The server could not copy it: {}", out.stderr.trim())),
        // No commands on this server (FTP, SFTP-only accounts).
        Ok(None) | Err(_) => Ok(false),
    }
}

#[cfg(test)]
mod paste_tests {
    use super::*;

    #[test]
    fn a_folder_is_not_copied_into_itself() {
        assert!(inside("/var/www/site", "/var/www/site"));
        assert!(inside("/var/www/site", "/var/www/site/sub/site"));
        assert!(!inside("/var/www/site", "/var/www/site - Copy"));
        assert!(!inside("/var/www/site", "/var/www/sites"));
        assert!(inside("C:\\Work\\A", "c:/work/a/b"));
    }

    #[test]
    fn copies_a_folder_on_this_computer() {
        let tmp = std::env::temp_dir().join(format!("fp-paste-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(tmp.join("src/inner")).unwrap();
        std::fs::write(tmp.join("src/a.txt"), "a").unwrap();
        std::fs::write(tmp.join("src/inner/b.txt"), "b").unwrap();
        copy_local_tree(&tmp.join("src"), &tmp.join("src - Copy")).unwrap();
        assert_eq!(std::fs::read_to_string(tmp.join("src - Copy/inner/b.txt")).unwrap(), "b");
        assert_eq!(std::fs::read_to_string(tmp.join("src/a.txt")).unwrap(), "a");
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
