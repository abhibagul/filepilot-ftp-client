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

// ── Git for plugins ("git" permission) ──────────────────────────────────────

/// What a git command does: reads (history, status, diffs), or changes the
/// repository or talks to its remote (asked first, every time).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GitKind {
    Read,
    Change,
}

const READ_COMMANDS: &[&str] = &[
    "log", "show", "diff", "status", "rev-parse", "rev-list", "ls-files", "ls-tree", "blame", "describe", "shortlog", "cat-file",
    "for-each-ref", "merge-base", "name-rev", "show-ref", "count-objects", "whatchanged", "cherry", "range-diff", "grep",
    // Only what is known of the remote changes, never the files: no question.
    "fetch",
];
/// Read when used only to list, change otherwise.
const LISTING_COMMANDS: &[&str] = &["branch", "tag", "remote", "stash", "symbolic-ref", "reflog"];
const CHANGE_COMMANDS: &[&str] = &["pull", "checkout", "switch", "commit", "add", "push", "merge", "restore", "stash", "branch", "tag"];

/// Options no plugin may pass: they point git at other files or programs,
/// write files of their choosing, or read files outside the repository.
const FORBIDDEN: &[&str] = &[
    "-c", "-C", "--config", "--config-env", "--exec-path", "--git-dir", "--work-tree", "--namespace", "--output", "--upload-pack",
    "--receive-pack", "--exec", "--template", "--ext-diff", "--no-index", "--open-files-in-pager", "-O", "-F", "--file", "--super-prefix",
    "--list-cmds", "--pathspec-from-file", "--recurse-submodules",
];

fn forbidden(arg: &str) -> bool {
    FORBIDDEN.iter().any(|f| arg == *f || (f.starts_with("--") && arg.starts_with(&format!("{}=", f))))
        // Short options glued to their value: -C/path, -cfoo=bar, -Ffile, -Ofile.
        || (arg.len() > 2 && !arg.starts_with("--") && ["-c", "-C", "-F", "-O"].iter().any(|f| arg.starts_with(f)))
}

/// Check a plugin's git command line, and say whether it changes anything.
pub fn check_git_args(args: &[String]) -> Result<GitKind, String> {
    let sub = args.first().map(|s| s.as_str()).ok_or("Which git command? (e.g. [\"log\", \"-n\", \"20\"])")?;
    if let Some(bad) = args.iter().find(|a| forbidden(a)) {
        return Err(format!("git {} is not allowed for plugins (the option {})", sub, bad));
    }
    if args.iter().any(|a| a.contains('\0') || a.len() > 4096) || args.len() > 400 {
        return Err("That git command line is not allowed".into());
    }
    if READ_COMMANDS.contains(&sub) {
        return Ok(GitKind::Read);
    }
    if LISTING_COMMANDS.contains(&sub) {
        let rest: Vec<&str> = args[1..].iter().map(|s| s.as_str()).collect();
        let listing = match sub {
            "branch" | "tag" => rest.iter().all(|a| {
                a.starts_with('-')
                    && !["-d", "-D", "--delete", "-m", "-M", "--move", "-c", "--copy", "-f", "--force", "-u", "--set-upstream-to", "--unset-upstream", "-a=", "-s", "--sign", "--annotate", "-m="]
                        .iter()
                        .any(|bad| a == bad || a.starts_with(&format!("{}=", bad)))
            }) && !(sub == "tag" && rest.iter().any(|a| *a == "-a" || *a == "-m")),
            "remote" => rest.is_empty() || rest == ["-v"] || rest.first() == Some(&"get-url") || rest.first() == Some(&"show"),
            "stash" => rest.first().is_some_and(|a| *a == "list" || *a == "show"),
            "symbolic-ref" => rest.iter().filter(|a| !a.starts_with('-')).count() <= 1,
            "reflog" => rest.first().is_none_or(|a| *a == "show" || a.starts_with('-')),
            _ => false,
        };
        if listing {
            return Ok(GitKind::Read);
        }
    }
    if CHANGE_COMMANDS.contains(&sub) {
        return Ok(GitKind::Change);
    }
    Err(format!("git {} is not one of the commands plugins may run", sub))
}

/// What git prints may hold a remote's address with a token in it
/// (https://user:token@host/…): never handed to a plugin.
fn hide_credentials(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("://") {
        let (before, after) = rest.split_at(i + 3);
        out.push_str(before);
        let end = after.find(|c: char| c.is_whitespace() || c == '/' ).unwrap_or(after.len());
        let authority = &after[..end];
        match authority.rfind('@') {
            Some(at) => out.push_str(&authority[at + 1..]),
            None => out.push_str(authority),
        }
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

#[derive(serde::Serialize, Debug)]
pub struct GitOutput {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
    pub kind: GitKind,
}

const GIT_OUTPUT_MAX: usize = 32 * 1024 * 1024;
/// Before every plugin's command: no pager, no colours, names as they are.
const GIT_PRELUDE: &[&str] = &["--no-pager", "-c", "core.quotepath=false", "-c", "color.ui=never", "-c", "core.pager=cat"];

fn cut(bytes: &[u8]) -> String {
    String::from_utf8_lossy(&bytes[..bytes.len().min(GIT_OUTPUT_MAX)]).to_string()
}

/// Which kind a plugin's git command is (the app asks first for changes).
#[tauri::command]
pub async fn git_command_kind(args: Vec<String>) -> Result<GitKind, String> {
    check_git_args(&args)
}

/// Run a plugin's git command in a folder on this computer.
#[tauri::command]
pub async fn run_git(cwd: String, args: Vec<String>, timeout_secs: Option<u64>) -> Result<GitOutput, String> {
    let kind = check_git_args(&args)?;
    let dir = PathBuf::from(&cwd);
    if !dir.is_dir() {
        return Err(format!("The folder {} is not there", cwd));
    }
    let mut cmd = tokio::process::Command::new("git");
    cmd.args(GIT_PRELUDE).args(&args).current_dir(&dir).env("GIT_TERMINAL_PROMPT", "0").stdin(std::process::Stdio::null()).kill_on_drop(true);
    if kind == GitKind::Read {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let limit = std::time::Duration::from_secs(timeout_secs.unwrap_or(if kind == GitKind::Read { 60 } else { 600 }).clamp(1, 1800));
    let out = match tokio::time::timeout(limit, cmd.output()).await {
        Err(_) => return Err(format!("git {} did not finish within {} seconds", args[0], limit.as_secs())),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => return Err("Git is not installed on this computer (git-scm.com)".into()),
        Ok(Err(e)) => return Err(format!("Could not run git: {}", e)),
        Ok(Ok(o)) => o,
    };
    let clean = |s: String| if args[0] == "remote" { hide_credentials(&s) } else { s };
    Ok(GitOutput { code: out.status.code().unwrap_or(-1), stdout: clean(cut(&out.stdout)), stderr: hide_credentials(&cut(&out.stderr)), kind })
}

/// `s` as one word for the server's shell.
fn sh_word(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Run a plugin's git command in a folder on an SSH server.
#[tauri::command]
pub async fn run_git_remote(
    state: tauri::State<'_, crate::AppState>,
    credentials: crate::commands::ssh::SshCredentials,
    cwd: String,
    args: Vec<String>,
) -> Result<GitOutput, String> {
    let kind = check_git_args(&args)?;
    let words: Vec<String> = GIT_PRELUDE.iter().map(|s| s.to_string()).chain(args.iter().cloned()).map(|a| sh_word(&a)).collect();
    let optional = if kind == GitKind::Read { "GIT_OPTIONAL_LOCKS=0 " } else { "" };
    let command = format!("cd -- {} && GIT_TERMINAL_PROMPT=0 {}git {}", sh_word(&cwd), optional, words.join(" "));
    let (_, out) = crate::commands::ssh::run_on_session(&state, &credentials, command).await?;
    if out.exit_status == 127 && out.stderr.contains("git") {
        return Err("Git is not installed on the server".into());
    }
    let clean = |s: String| if args[0] == "remote" { hide_credentials(&s) } else { s };
    Ok(GitOutput { code: out.exit_status, stdout: clean(out.stdout), stderr: hide_credentials(&out.stderr), kind })
}

/// The folder at or above `path` (on this computer) that holds `name`, e.g. ".git".
#[tauri::command]
pub async fn find_upward(path: String, name: String) -> Result<Option<String>, String> {
    if name.is_empty() || name.contains(['/', '\\']) || name == ".." {
        return Err("Not a name".into());
    }
    Ok(Path::new(&path).ancestors().find(|d| d.join(&name).exists()).map(|d| d.to_string_lossy().to_string()))
}

#[cfg(test)]
mod plugin_git_tests {
    use super::*;

    fn kind(args: &[&str]) -> Result<GitKind, String> {
        check_git_args(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn reading_runs_changing_is_asked_and_the_rest_is_refused() {
        assert_eq!(kind(&["log", "-n", "50", "--format=%H%x00%s"]), Ok(GitKind::Read));
        assert_eq!(kind(&["show", "abc123:src/main.rs"]), Ok(GitKind::Read));
        assert_eq!(kind(&["branch", "-a", "-v"]), Ok(GitKind::Read));
        assert_eq!(kind(&["branch", "-D", "old"]), Ok(GitKind::Change));
        assert_eq!(kind(&["branch", "new-feature"]), Ok(GitKind::Change));
        assert_eq!(kind(&["remote", "-v"]), Ok(GitKind::Read));
        assert_eq!(kind(&["remote", "add", "x", "url"]).unwrap_err(), "git remote is not one of the commands plugins may run");
        assert_eq!(kind(&["stash", "list"]), Ok(GitKind::Read));
        assert_eq!(kind(&["stash", "pop"]), Ok(GitKind::Change));
        assert_eq!(kind(&["pull", "--ff-only"]), Ok(GitKind::Change));
        assert_eq!(kind(&["fetch", "--quiet"]), Ok(GitKind::Read));
        assert_eq!(kind(&["commit", "-m", "Fix"]), Ok(GitKind::Change));
        for bad in [
            vec!["log", "--output=/tmp/x"],
            vec!["diff", "--no-index", "/etc/passwd", "/dev/null"],
            vec!["-c", "core.sshCommand=evil", "fetch"],
            vec!["fetch", "--upload-pack=evil"],
            vec!["log", "-C/etc"],
            vec!["commit", "-F", "/etc/passwd"],
            vec!["config", "--get", "user.email"],
            vec!["clean", "-fdx"],
            vec!["reset", "--hard"],
            vec!["submodule", "foreach", "evil"],
        ] {
            assert!(kind(&bad).is_err(), "{:?} should be refused", bad);
        }
        assert!(kind(&[]).is_err());
    }

    #[test]
    fn tokens_in_remote_addresses_are_hidden() {
        assert_eq!(
            hide_credentials("origin\thttps://abhi:ghp_SECRET@github.com/a/b.git (fetch)\nup\tgit@github.com:a/b.git (push)"),
            "origin\thttps://github.com/a/b.git (fetch)\nup\tgit@github.com:a/b.git (push)"
        );
    }

    #[tokio::test]
    async fn git_runs_in_a_repository() {
        let dir = std::env::temp_dir().join(format!("fp-git-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let git = |a: &[&str]| std::process::Command::new("git").args(a).current_dir(&dir).output().unwrap();
        if git(&["init", "-q"]).status.code() != Some(0) {
            return; // no git here
        }
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        git(&["add", "."]);
        git(&["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "First"]);
        let out = run_git(dir.to_string_lossy().to_string(), vec!["log".into(), "--format=%s".into()], None).await.unwrap();
        assert_eq!((out.code, out.stdout.trim(), out.kind), (0, "First", GitKind::Read));
        let found = find_upward(dir.join("sub/deeper").to_string_lossy().to_string(), ".git".into()).await.unwrap();
        assert_eq!(found.map(PathBuf::from), Some(dir.clone()));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
