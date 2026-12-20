use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;

fn git_command() -> Command {
    let mut cmd = Command::new("git");
    #[cfg(windows)]
    {
        // Don't flash a console window for every refresh.
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    // Never block on a credential or pager prompt.
    cmd.env("GIT_TERMINAL_PROMPT", "0").env("GIT_OPTIONAL_LOCKS", "0");
    cmd
}

fn status_label(x: char, y: char) -> &'static str {
    match (x, y) {
        ('?', '?') => "untracked",
        // Merge conflicts need attention in the working tree.
        ('U', _) | (_, 'U') | ('A', 'A') | ('D', 'D') => "modified",
        // Unstaged working-tree changes win over staged ones ("MM", " M").
        (_, y) if y != ' ' => "modified",
        _ => "staged",
    }
}

/// Precedence when several files under one folder have different states.
fn rank(status: &str) -> u8 {
    match status {
        "modified" => 3,
        "staged" => 2,
        "untracked" => 1,
        _ => 0,
    }
}

fn git_status_blocking(path: &str) -> Result<HashMap<String, String>, String> {
    let dir = Path::new(path);
    if !dir.exists() {
        return Err("Path does not exist".to_string());
    }
    let Ok(dir_canonical) = dunce_canonicalize(dir) else {
        return Ok(HashMap::new());
    };
    // Most folders are in no repository: look for a .git above before
    // starting git (a process start for every folder opened).
    if !dir_canonical.ancestors().any(|d| d.join(".git").exists()) {
        return Ok(HashMap::new());
    }

    let root_output = match git_command()
        .args(["rev-parse", "--show-toplevel"])
        .current_dir(&dir_canonical)
        .output()
    {
        Ok(o) => o,
        // git not installed: no status, not an error.
        Err(_) => return Ok(HashMap::new()),
    };
    if !root_output.status.success() {
        return Ok(HashMap::new()); // not a git repository
    }
    let repo_root_str = String::from_utf8_lossy(&root_output.stdout).trim().to_string();
    let Ok(repo_root) = dunce_canonicalize(Path::new(&repo_root_str)) else {
        return Ok(HashMap::new());
    };

    // -z: NUL-separated, paths unquoted; renames are "new\0old".
    let status_output = git_command()
        .args(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--", "."])
        .current_dir(&dir_canonical)
        .output()
        .map_err(|e| format!("Failed to execute git status: {}", e))?;
    if !status_output.status.success() {
        return Ok(HashMap::new());
    }

    let stdout = String::from_utf8_lossy(&status_output.stdout);
    let mut records = stdout.split('\0');
    let mut statuses: HashMap<String, String> = HashMap::new();

    while let Some(record) = records.next() {
        if record.len() < 4 {
            continue;
        }
        let mut chars = record.chars();
        let x = chars.next().unwrap_or(' ');
        let y = chars.next().unwrap_or(' ');
        let rel = &record[3..];
        if x == 'R' || x == 'C' || y == 'R' || y == 'C' {
            records.next(); // skip the original path
        }

        let label = status_label(x, y);
        let full: PathBuf = repo_root.join(rel.trim_end_matches('/'));
        // Show the state on the entry that is directly inside `dir`: the
        // file itself, or the subfolder that contains it.
        let Ok(rel_to_dir) = full.strip_prefix(&dir_canonical) else { continue };
        let Some(first) = rel_to_dir.components().next() else { continue };
        let name = first.as_os_str().to_string_lossy().to_string();

        let entry = statuses.entry(name).or_insert_with(|| label.to_string());
        if rank(label) > rank(entry) {
            *entry = label.to_string();
        }
    }

    Ok(statuses)
}

/// Canonicalize without the `\\?\` prefix on Windows, so paths compare equal
/// to what git prints.
fn dunce_canonicalize(p: &Path) -> std::io::Result<PathBuf> {
    let c = p.canonicalize()?;
    #[cfg(windows)]
    {
        let s = c.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            if !rest.starts_with("UNC\\") {
                return Ok(PathBuf::from(rest));
            }
        }
    }
    Ok(c)
}

/// Git state of the entries in a local folder, keyed by entry name.
#[tauri::command]
pub async fn get_git_status(path: String) -> Result<HashMap<String, String>, String> {
    tokio::task::spawn_blocking(move || git_status_blocking(&path))
        .await
        .map_err(|e| e.to_string())?
}
