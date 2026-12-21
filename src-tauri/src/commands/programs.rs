//! Programs on this computer that plugins open (PuTTY, a terminal, an
//! editor, a compare tool…), with the "programs" permission. FilePilot
//! starts them itself, never through a shell, and hands over what a plugin
//! must not see: a password or a private key goes in a temporary file only
//! the user can read, deleted soon after.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Where the temporary files live (cleared when FilePilot starts).
fn root() -> PathBuf {
    std::env::temp_dir().join("filepilot-launch")
}

/// Remove what an earlier run of FilePilot left behind.
pub fn clean_old_files() {
    let _ = std::fs::remove_dir_all(root());
}

#[derive(Serialize, Clone, Debug)]
pub struct FoundProgram {
    /// The full path to start.
    pub path: String,
    /// Its file name without the extension, e.g. "putty".
    pub name: String,
    /// The program's icon as a PNG data URL (Windows), when it could be read.
    pub icon: Option<String>,
}

/// `%VAR%`, `$VAR`, `${VAR}` and a leading `~` filled in.
fn expand(s: &str) -> String {
    let mut out = s.trim().to_string();
    if out == "~" || out.starts_with("~/") || out.starts_with("~\\") {
        if let Some(home) = dirs::home_dir() {
            out = format!("{}{}", home.to_string_lossy(), &out[1..]);
        }
    }
    // %VAR%
    let mut result = String::new();
    let mut rest = out.as_str();
    while let Some(start) = rest.find('%') {
        let Some(len) = rest[start + 1..].find('%') else { break };
        let name = &rest[start + 1..start + 1 + len];
        result.push_str(&rest[..start]);
        match std::env::var(name) {
            Ok(v) if !name.is_empty() => result.push_str(&v),
            _ => result.push_str(&rest[start..start + len + 2]),
        }
        rest = &rest[start + len + 2..];
    }
    result.push_str(rest);
    // $VAR and ${VAR}
    let mut out = String::new();
    let chars: Vec<char> = result.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '$' {
            let braced = chars.get(i + 1) == Some(&'{');
            let start = if braced { i + 2 } else { i + 1 };
            let mut end = start;
            while end < chars.len() && (chars[end].is_ascii_alphanumeric() || chars[end] == '_') {
                end += 1;
            }
            let name: String = chars[start..end].iter().collect();
            let closes = !braced || chars.get(end) == Some(&'}');
            if !name.is_empty() && closes {
                if let Ok(v) = std::env::var(&name) {
                    out.push_str(&v);
                    i = if braced { end + 1 } else { end };
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn is_program(p: &Path) -> bool {
    if cfg!(target_os = "macos") && p.extension().is_some_and(|e| e.eq_ignore_ascii_case("app")) {
        return p.is_dir();
    }
    p.is_file()
}

/// A program by its name (searched for on PATH) or its path; None when it is not there.
pub fn resolve(program: &str) -> Option<PathBuf> {
    let expanded = expand(program);
    if expanded.is_empty() {
        return None;
    }
    let p = PathBuf::from(&expanded);
    if expanded.contains('/') || expanded.contains('\\') {
        return is_program(&p).then_some(p);
    }
    let exts: Vec<String> = if cfg!(windows) && p.extension().is_none() {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
            .split(';')
            .filter(|e| !e.is_empty())
            .map(|e| e.to_lowercase())
            .collect()
    } else {
        vec![String::new()]
    };
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        for ext in &exts {
            let candidate = dir.join(format!("{}{}", expanded, ext));
            if is_program(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn found(path: PathBuf) -> FoundProgram {
    let name = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    FoundProgram { icon: super::editors::icon_of(&path), path: path.to_string_lossy().to_string(), name }
}

/// The first of `candidates` (names or paths) that is on this computer.
#[tauri::command]
pub async fn find_program(candidates: Vec<String>) -> Result<Option<FoundProgram>, String> {
    tokio::task::spawn_blocking(move || candidates.iter().take(40).find_map(|c| resolve(c)).map(found))
        .await
        .map_err(|e| e.to_string())
}

/// A program's path, name and icon (to show before it is allowed).
#[tauri::command]
pub async fn program_info(program: String) -> Result<Option<FoundProgram>, String> {
    tokio::task::spawn_blocking(move || resolve(&program).map(found)).await.map_err(|e| e.to_string())
}

/// One word of a command line, or a file FilePilot makes for it.
#[derive(Deserialize, Debug, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LaunchArg {
    Text { value: String },
    /// A temporary file with this text: its path. `executable` (macOS,
    /// Linux) for a script a terminal runs, e.g. a `.command` file.
    TempFile {
        text: String,
        name: Option<String>,
        #[serde(default)]
        executable: bool,
        /// `{{keyFile}}` in the text becomes the path of this key, made as for KeyFile.
        key: Option<KeySource>,
    },
    /// A password in a temporary file only the user can read: its path.
    SecretFile { value: String },
    /// A private key in the format the program reads ("ppk" or "openssh"):
    /// the key file itself when it already is, else a converted copy
    /// without its passphrase in a temporary file.
    KeyFile {
        text: Option<String>,
        path: Option<String>,
        passphrase: Option<String>,
        format: String,
    },
}

#[derive(Deserialize, Debug, Clone)]
pub struct KeySource {
    text: Option<String>,
    path: Option<String>,
    passphrase: Option<String>,
    format: String,
}

#[derive(Serialize, Debug)]
pub struct LaunchOutput {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

/// A file name with nothing that leaves the folder.
fn plain_name(name: Option<&str>, fallback: &str) -> String {
    let n: String = name
        .unwrap_or(fallback)
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' })
        .collect();
    let n = n.trim_start_matches('.').to_string();
    if n.is_empty() { fallback.to_string() } else { n.chars().take(80).collect() }
}

fn write_private(path: &Path, text: &str, executable: bool) -> Result<(), String> {
    std::fs::write(path, text).map_err(|e| format!("Could not write a temporary file: {}", e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = if executable { 0o700 } else { 0o600 };
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = executable;
    Ok(())
}

/// A key file in the format a program reads: the key's own file when it
/// already is one (false), else a file made with `file` (true).
fn key_file(src: &KeySource, file: &mut dyn FnMut(String, &str, bool) -> Result<String, String>) -> Result<(String, bool), String> {
    use filepilot_core::keyfile::{key_format, parse_private_key, to_openssh, to_ppk, KeyFormat};
    let wanted = match src.format.as_str() {
        "ppk" => KeyFormat::Ppk,
        "openssh" => KeyFormat::OpenSsh,
        other => return Err(format!("Unknown key format \"{}\" (use \"ppk\" or \"openssh\")", other)),
    };
    let inline = src.text.as_deref().filter(|t| !t.trim().is_empty());
    let source = match (inline, src.path.as_deref().filter(|p| !p.trim().is_empty())) {
        (Some(t), _) => t.to_string(),
        (None, Some(p)) => std::fs::read_to_string(expand(p)).map_err(|e| format!("Could not read the key file {}: {}", p, e))?,
        _ => return Err("This connection has no private key".into()),
    };
    let kind = key_format(&source).ok_or("The connection's key file is not a private key")?;
    let ext = if wanted == KeyFormat::Ppk { "key.ppk" } else { "key" };
    if kind == wanted {
        // Already as the program reads it: the file itself (it asks for a passphrase if it has one).
        return match (inline, &src.path) {
            (None, Some(p)) => Ok((expand(p), false)),
            _ => Ok((file(ext.into(), &source, false)?, true)),
        };
    }
    let key = parse_private_key(&source, src.passphrase.as_deref())?;
    let converted = if wanted == KeyFormat::Ppk { to_ppk(&key)? } else { to_openssh(&key)? };
    Ok((file(ext.into(), &converted, false)?, true))
}

/// The command line's words, with the files made in `dir`.
fn build_args(args: &[LaunchArg], dir: &Path) -> Result<(Vec<String>, bool), String> {
    let mut out = Vec::new();
    let mut made = false;
    let mut n = 0;
    let mut file = |name: String, text: &str, executable: bool| -> Result<String, String> {
        if !dir.exists() {
            std::fs::create_dir_all(dir).map_err(|e| format!("Could not make a temporary folder: {}", e))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
            }
        }
        n += 1;
        let path = dir.join(format!("{}-{}", n, name));
        write_private(&path, text, executable)?;
        Ok(path.to_string_lossy().to_string())
    };
    for a in args {
        match a {
            LaunchArg::Text { value } => out.push(value.clone()),
            LaunchArg::TempFile { text, name, executable, key } => {
                let text = match key {
                    Some(src) if text.contains("{{keyFile}}") => {
                        let (p, _) = key_file(src, &mut file)?;
                        text.replace("{{keyFile}}", &p)
                    }
                    _ => text.clone(),
                };
                out.push(file(plain_name(name.as_deref(), "file.txt"), &text, *executable)?);
                made = true;
            }
            LaunchArg::SecretFile { value } => {
                out.push(file("password".into(), value, false)?);
                made = true;
            }
            LaunchArg::KeyFile { text, path, passphrase, format } => {
                let src = KeySource { text: text.clone(), path: path.clone(), passphrase: passphrase.clone(), format: format.clone() };
                let (p, was_made) = key_file(&src, &mut file)?;
                out.push(p);
                made |= was_made;
            }
        }
    }
    Ok((out, made))
}

/// Delete the temporary files after `secs` (the program has read them by then).
fn remove_later(dir: PathBuf, secs: u64) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(secs));
        let _ = std::fs::remove_dir_all(dir);
    });
}

const MAX_OUTPUT: usize = 1024 * 1024;

fn text_of(bytes: &[u8]) -> String {
    let cut = &bytes[..bytes.len().min(MAX_OUTPUT)];
    String::from_utf8_lossy(cut).to_string()
}

/// Start `program` with `args`. With `wait`, its exit code and output once
/// it ends (it gets no window), else nothing as soon as it started.
#[tauri::command]
pub async fn launch_program(
    program: String,
    args: Vec<LaunchArg>,
    cwd: Option<String>,
    wait: Option<bool>,
    timeout_secs: Option<u64>,
    keep_files_secs: Option<u64>,
) -> Result<Option<LaunchOutput>, String> {
    let path = resolve(&program).ok_or_else(|| format!("{} is not on this computer", program))?;
    let dir = root().join(uuid::Uuid::new_v4().to_string());
    let (words, made) = build_args(&args, &dir)?;
    let keep = keep_files_secs.unwrap_or(60).clamp(5, 3600);
    let wait = wait.unwrap_or(false);

    let app_bundle = cfg!(target_os = "macos") && path.extension().is_some_and(|e| e.eq_ignore_ascii_case("app"));
    let mut cmd = if app_bundle {
        let mut c = tokio::process::Command::new("open");
        if wait {
            c.arg("-W");
        }
        c.arg("-a").arg(&path);
        c
    } else {
        tokio::process::Command::new(&path)
    };
    cmd.args(&words);
    if let Some(dir) = cwd.filter(|c| !c.trim().is_empty()) {
        let d = PathBuf::from(expand(&dir));
        if !d.is_dir() {
            return Err(format!("The folder {} is not there", dir));
        }
        cmd.current_dir(d);
    }
    #[cfg(windows)]
    {
        // A console program gets its own window, unless its output is read.
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(if wait { CREATE_NO_WINDOW } else { CREATE_NEW_CONSOLE });
    }
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or(program);
    if !wait {
        cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        let mut child = cmd.spawn().map_err(|e| format!("Could not start {}: {}", name, e))?;
        if made {
            remove_later(dir, keep);
        }
        // Reaped when it ends.
        tokio::spawn(async move {
            let _ = child.wait().await;
        });
        return Ok(None);
    }
    cmd.stdin(std::process::Stdio::null()).kill_on_drop(true);
    let limit = Duration::from_secs(timeout_secs.unwrap_or(60).clamp(1, 600));
    let run = cmd.output();
    let result = tokio::time::timeout(limit, run).await;
    let _ = tokio::fs::remove_dir_all(&dir).await;
    match result {
        Err(_) => Err(format!("{} did not finish within {} seconds", name, limit.as_secs())),
        Ok(Err(e)) => Err(format!("Could not start {}: {}", name, e)),
        Ok(Ok(out)) => Ok(Some(LaunchOutput { code: out.status.code(), stdout: text_of(&out.stdout), stderr: text_of(&out.stderr) })),
    }
}

/// A file of a server as a file on this computer (for a program to open):
/// downloaded to a temporary folder, kept until FilePilot closes.
#[tauri::command]
pub async fn local_copy(app: tauri::AppHandle, connection_id: String, path: String) -> Result<String, String> {
    let dir = root().join("copies").join(uuid::Uuid::new_v4().to_string());
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    let local = dir.join(super::external_edit::safe_name(&path));
    super::external_edit::download(&app, &connection_id, &path, &local).await?;
    Ok(local.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn variables_are_filled_in() {
        std::env::set_var("FP_TEST_DIR", "/opt/x");
        assert_eq!(expand("%FP_TEST_DIR%/bin/a"), "/opt/x/bin/a");
        assert_eq!(expand("$FP_TEST_DIR/a"), "/opt/x/a");
        assert_eq!(expand("${FP_TEST_DIR}/a"), "/opt/x/a");
        assert_eq!(expand("%NOT_SET_FP%/a"), "%NOT_SET_FP%/a");
        assert_eq!(expand("100% sure"), "100% sure");
    }

    #[test]
    fn programs_are_found_on_path_and_by_path() {
        let me = std::env::current_exe().unwrap();
        assert_eq!(resolve(&me.to_string_lossy()), Some(me.clone()));
        assert!(resolve("/no/such/program").is_none());
        assert!(resolve("no-such-program-fp-xyz").is_none());
        #[cfg(windows)]
        assert!(resolve("cmd").is_some_and(|p| p.to_string_lossy().to_lowercase().ends_with("cmd.exe")));
        #[cfg(unix)]
        assert!(resolve("sh").is_some());
    }

    #[test]
    fn names_stay_in_their_folder() {
        assert_eq!(plain_name(Some("../../evil.sh"), "f"), "_.._evil.sh");
        assert_eq!(plain_name(Some("cd.command"), "f"), "cd.command");
        assert_eq!(plain_name(None, "file.txt"), "file.txt");
    }

    #[test]
    fn files_are_made_and_keys_converted() {
        let dir = std::env::temp_dir().join(format!("fp-launch-test-{}", uuid::Uuid::new_v4()));
        let key = include_str!("../../../core/src/keyfile/testdata/openssh-ed25519");
        let (words, made) = build_args(
            &[
                LaunchArg::Text { value: "-ssh".into() },
                LaunchArg::SecretFile { value: "s3cret".into() },
                LaunchArg::KeyFile { text: Some(key.into()), path: None, passphrase: None, format: "ppk".into() },
                LaunchArg::KeyFile { text: Some(key.into()), path: None, passphrase: None, format: "openssh".into() },
                LaunchArg::TempFile { text: "cd /var/www".into(), name: Some("cd.sh".into()), executable: true, key: None },
                LaunchArg::TempFile {
                    text: "ssh -i \"{{keyFile}}\" host".into(),
                    name: Some("go.command".into()),
                    executable: true,
                    key: Some(KeySource { text: Some(key.into()), path: None, passphrase: None, format: "openssh".into() }),
                },
            ],
            &dir,
        )
        .unwrap();
        assert!(made);
        assert_eq!(words[0], "-ssh");
        assert_eq!(std::fs::read_to_string(&words[1]).unwrap(), "s3cret");
        assert!(std::fs::read_to_string(&words[2]).unwrap().starts_with("PuTTY-User-Key-File-3: ssh-ed25519"));
        assert!(std::fs::read_to_string(&words[3]).unwrap().contains("BEGIN OPENSSH PRIVATE KEY"));
        assert!(words[4].ends_with("cd.sh"));
        let script = std::fs::read_to_string(&words[5]).unwrap();
        let key_path = script.trim_start_matches("ssh -i \"").split('"').next().unwrap().to_string();
        assert!(std::fs::read_to_string(key_path).unwrap().contains("BEGIN OPENSSH PRIVATE KEY"));
        let _ = std::fs::remove_dir_all(&dir);
        // A key file already in the wanted format is used as it is.
        let keyfile = Path::new(env!("CARGO_MANIFEST_DIR")).join("../core/src/keyfile/testdata/rsa-v2.ppk");
        let (words, made) = build_args(
            &[LaunchArg::KeyFile { text: None, path: Some(keyfile.to_string_lossy().to_string()), passphrase: None, format: "ppk".into() }],
            &dir,
        )
        .unwrap();
        assert!(!made && words[0] == keyfile.to_string_lossy());
        assert!(!dir.exists());
    }
}

#[cfg(test)]
mod launch_tests {
    use super::*;

    #[tokio::test]
    async fn a_program_runs_and_its_output_comes_back() {
        #[cfg(windows)]
        let (program, args) = ("cmd", vec!["/c".to_string(), "type".to_string()]);
        #[cfg(unix)]
        let (program, args) = ("cat", vec![]);
        let mut words: Vec<LaunchArg> = args.into_iter().map(|value| LaunchArg::Text { value }).collect();
        words.push(LaunchArg::TempFile { text: "hello from a file".into(), name: Some("t.txt".into()), executable: false, key: None });
        let out = launch_program(program.into(), words, None, Some(true), Some(20), None).await.unwrap().unwrap();
        assert_eq!(out.code, Some(0));
        assert_eq!(out.stdout.trim(), "hello from a file");
        assert!(launch_program("no-such-program-fp".into(), vec![], None, Some(true), None, None).await.unwrap_err().contains("not on this computer"));
    }
}
