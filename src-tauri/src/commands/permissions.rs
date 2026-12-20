//! Permissions for a whole folder: one mode for its folders, another for
//! its files (the usual 755 / 644), so a site is not broken by folders that
//! can no longer be opened.

use crate::commands::file_ops::check_write_freeze;
use crate::state::AppState;
use filepilot_core::provider::{shell_quote, EntryType, TransferProvider};
use serde::Serialize;
use tauri::State;

#[derive(Debug, Serialize, Default, PartialEq)]
pub struct TreeModes {
    pub folders: u64,
    pub files: u64,
    /// `path: error` of what could not be changed.
    pub failed: Vec<String>,
    /// The server changed them itself (one command over SSH).
    pub by_server: bool,
}

/// A permission mode: three or four octal digits.
pub fn valid_mode(mode: &str) -> Result<(), String> {
    if (3..=4).contains(&mode.len()) && mode.chars().all(|c| ('0'..='7').contains(&c)) {
        Ok(())
    } else {
        Err(format!("Not a permission mode: {}", mode))
    }
}

/// Set by the server: counts what is there, then chmods folders and files.
/// Prints `@@FP <folders> <files>` last; fails with chmod's errors.
pub const TREE_SCRIPT: &str = r#"d=$(find "$1" -type d 2>/dev/null | wc -l); f=$(find "$1" -type f 2>/dev/null | wc -l)
find "$1" -type d -exec chmod -- "$2" {} + ; a=$?
find "$1" -type f -exec chmod -- "$3" {} + ; b=$?
echo "@@FP $d $f"
[ $a -eq 0 ] && [ $b -eq 0 ]"#;

fn counts(stdout: &str) -> Option<(u64, u64)> {
    let line = stdout.lines().rev().find(|l| l.starts_with("@@FP "))?;
    let mut it = line[5..].split_whitespace().map(|n| n.trim().parse::<u64>().ok());
    Some((it.next()??, it.next()??))
}

/// Walk the folder and set each item (servers that cannot run commands).
async fn walk(p: &dyn TransferProvider, root: &str, dir_mode: &str, file_mode: &str) -> TreeModes {
    let mut out = TreeModes::default();
    let mut stack = vec![root.to_string()];
    while let Some(dir) = stack.pop() {
        match p.set_permissions(&dir, dir_mode).await {
            Ok(()) => out.folders += 1,
            Err(e) => out.failed.push(format!("{}: {}", dir, e)),
        }
        let entries = match p.list_dir(&dir).await {
            Ok(e) => e,
            Err(e) => {
                out.failed.push(format!("{}: {}", dir, e));
                continue;
            }
        };
        for e in entries {
            if filepilot_core::paths::is_unsafe_listed_name(&e.name) {
                continue;
            }
            match e.entry_type {
                EntryType::Directory => stack.push(e.path),
                // Links are left alone (their mode means nothing; their target is elsewhere).
                EntryType::File => match p.set_permissions(&e.path, file_mode).await {
                    Ok(()) => out.files += 1,
                    Err(err) => out.failed.push(format!("{}: {}", e.path, err)),
                },
                _ => {}
            }
        }
    }
    out
}

/// Give `path` and everything in it `dir_mode` (folders) and `file_mode` (files).
#[tauri::command]
pub async fn chmod_tree(
    state: State<'_, AppState>,
    connection_id: String,
    path: String,
    dir_mode: String,
    file_mode: String,
) -> Result<TreeModes, String> {
    valid_mode(&dir_mode)?;
    valid_mode(&file_mode)?;
    if path.trim_end_matches('/').is_empty() {
        return Err("Refusing to change the permissions of the whole server".into());
    }
    if connection_id == "local" {
        let local = filepilot_core::provider::local::LocalProvider::new();
        if !local.capabilities().can_chmod {
            return Err("Files on this computer have no Unix permissions".into());
        }
        return Ok(walk(&local, &path, &dir_mode, &file_mode).await);
    }
    check_write_freeze(&state, &connection_id).await?;
    let conn = state
        .connections
        .read()
        .await
        .get(&connection_id)
        .cloned()
        .ok_or_else(|| format!("Connection {} not found", connection_id))?;
    let provider = conn.provider.read().await;

    // Over SSH the server does it all with one command.
    let cmd = format!("sh -c {} sh {} {} {}", shell_quote(TREE_SCRIPT), shell_quote(&path), dir_mode, file_mode);
    if let Ok(Some(out)) = provider.exec(&cmd, None).await {
        let (folders, files) = counts(&out.stdout).unwrap_or((0, 0));
        if out.exit_status == 0 {
            return Ok(TreeModes { folders, files, failed: vec![], by_server: true });
        }
        let errors: Vec<String> = out.stderr.lines().filter(|l| !l.trim().is_empty()).take(20).map(str::to_string).collect();
        // "Operation not permitted": the frontend offers to do it as superuser.
        return Err(if errors.is_empty() { "The server could not change the permissions".into() } else { errors.join("\n") });
    }
    if !provider.capabilities().can_chmod {
        return Err("This server does not let permissions be changed".into());
    }
    Ok(walk(&**provider, &path, &dir_mode, &file_mode).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modes_and_counts() {
        assert!(valid_mode("755").is_ok());
        assert!(valid_mode("0644").is_ok());
        assert!(valid_mode("888").is_err());
        assert!(valid_mode("7").is_err());
        assert!(valid_mode("755; rm").is_err());
        assert_eq!(counts("chmod: x\n@@FP 12 340\n"), Some((12, 340)));
        assert_eq!(counts("nothing"), None);
    }

    #[tokio::test]
    async fn folders_and_files_get_their_own_modes_by_walking() {
        let root = std::env::temp_dir().join(format!("fp-chmod-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("a/b")).unwrap();
        std::fs::write(root.join("a/x.php"), "x").unwrap();
        std::fs::write(root.join("a/b/y.css"), "y").unwrap();
        let local = filepilot_core::provider::local::LocalProvider::new();
        if !local.capabilities().can_chmod {
            return; // Windows: no Unix permissions here.
        }
        let out = walk(&local, &root.to_string_lossy(), "750", "640").await;
        assert_eq!((out.folders, out.files), (3, 2));
        assert!(out.failed.is_empty());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(root.join("a/b")).unwrap().permissions().mode() & 0o777, 0o750);
            assert_eq!(std::fs::metadata(root.join("a/b/y.css")).unwrap().permissions().mode() & 0o777, 0o640);
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
