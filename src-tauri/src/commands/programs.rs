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
        /// `{{keyFile}}` in the text becomes the path of the connection's key in this format.
        key_format: Option<String>,
    },
    /// The connection's password in a temporary file only the user can read: its path.
    Password,
    /// The connection's private key in the format the program reads ("ppk"
    /// or "openssh"): the key file itself when it already is, else a
    /// converted copy without its passphrase in a temporary file.
    Key { format: String },
}

/// The connection a program is opened for, as the app holds it: its
/// password may be a keychain reference, its options may name secrets kept
/// in the keychain. Resolved here, never in the page.
#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct LaunchConnection {
    pub password: Option<String>,
    pub profile_id: Option<String>,
    #[serde(default)]
    pub options: std::collections::HashMap<String, String>,
}

/// The connection's secrets, resolved.
#[derive(Debug, Clone, Default)]
pub struct Secrets {
    pub password: Option<String>,
    pub key_text: Option<String>,
    pub key_path: Option<String>,
    pub passphrase: Option<String>,
}

impl Secrets {
    fn from_options(password: Option<String>, options: &std::collections::HashMap<String, String>) -> Self {
        let get = |k: &str| options.get(k).map(|v| v.to_string()).filter(|v| !v.trim().is_empty());
        let key_text = get("private_key");
        Secrets {
            password: password.filter(|p| !p.is_empty()),
            key_path: if key_text.is_some() { None } else { get("private_key_path") },
            key_text,
            passphrase: get("private_key_passphrase"),
        }
    }
}

struct KeySource<'a> {
    secrets: &'a Secrets,
    format: &'a str,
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
    use filepilot_core::keyfile::{is_protected, key_format, parse_private_key, to_openssh, to_ppk, KeyFormat};
    let wanted = match src.format {
        "ppk" => KeyFormat::Ppk,
        "openssh" => KeyFormat::OpenSsh,
        other => return Err(format!("Unknown key format \"{}\" (use \"ppk\" or \"openssh\")", other)),
    };
    let inline = src.secrets.key_text.as_deref().filter(|t| !t.trim().is_empty());
    let source = match (inline, src.secrets.key_path.as_deref().filter(|p| !p.trim().is_empty())) {
        (Some(t), _) => t.to_string(),
        (None, Some(p)) => std::fs::read_to_string(expand(p)).map_err(|e| format!("Could not read the key file {}: {}", p, e))?,
        _ => return Err("This connection has no private key".into()),
    };
    let kind = key_format(&source).ok_or("The connection's key file is not a private key")?;
    let ext = if wanted == KeyFormat::Ppk { "key.ppk" } else { "key" };
    // Protected, and FilePilot has its passphrase: an open copy, so the program does not ask for it.
    let open_copy = is_protected(&source) && src.secrets.passphrase.as_deref().is_some_and(|p| !p.is_empty());
    // ssh reads OpenSSH keys and RSA ones in PEM, not every PEM kind (an Ed25519 one in PKCS#8): those are rewritten.
    let readable = wanted == KeyFormat::Ppk || source.contains("BEGIN OPENSSH PRIVATE KEY") || source.contains("BEGIN RSA PRIVATE KEY");
    if kind == wanted && readable && !open_copy {
        // Already as the program reads it: the file itself (it asks for a passphrase if it has one).
        return match (inline, &src.secrets.key_path) {
            (None, Some(p)) => Ok((expand(p), false)),
            _ => Ok((file(ext.into(), &source, false)?, true)),
        };
    }
    let key = parse_private_key(&source, src.secrets.passphrase.as_deref())?;
    let converted = if wanted == KeyFormat::Ppk { to_ppk(&key)? } else { to_openssh(&key)? };
    Ok((file(ext.into(), &converted, false)?, true))
}

/// The command line's words, with the files made in `dir`.
fn build_args(args: &[LaunchArg], dir: &Path, secrets: &Secrets) -> Result<(Vec<String>, bool), String> {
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
            LaunchArg::TempFile { text, name, executable, key_format } => {
                let text = match key_format {
                    Some(format) if text.contains("{{keyFile}}") => {
                        let (p, _) = key_file(&KeySource { secrets, format }, &mut file)?;
                        text.replace("{{keyFile}}", &p)
                    }
                    _ => text.clone(),
                };
                out.push(file(plain_name(name.as_deref(), "file.txt"), &text, *executable)?);
                made = true;
            }
            LaunchArg::Password => {
                let password = secrets.password.as_deref().ok_or("This connection has no password FilePilot could hand over")?;
                out.push(file("password".into(), password, false)?);
                made = true;
            }
            LaunchArg::Key { format } => {
                let (p, was_made) = key_file(&KeySource { secrets, format }, &mut file)?;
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
#[allow(clippy::too_many_arguments)]
pub async fn launch_program(
    state: tauri::State<'_, crate::AppState>,
    program: String,
    args: Vec<LaunchArg>,
    connection: Option<LaunchConnection>,
    cwd: Option<String>,
    wait: Option<bool>,
    timeout_secs: Option<u64>,
    keep_files_secs: Option<u64>,
) -> Result<Option<LaunchOutput>, String> {
    let path = resolve(&program).ok_or_else(|| format!("{} is not on this computer", program))?;
    // The connection's password and key, from the keychain when they are kept there.
    let needs = args.iter().any(|a| matches!(a, LaunchArg::Password | LaunchArg::Key { .. } | LaunchArg::TempFile { key_format: Some(_), .. }));
    let secrets = match connection.filter(|_| needs) {
        Some(c) => resolve_secrets(&state, c).await?,
        None => Secrets::default(),
    };
    launch(path, program, &args, &secrets, cwd, wait, timeout_secs, keep_files_secs).await
}

async fn resolve_secrets(state: &crate::AppState, c: LaunchConnection) -> Result<Secrets, String> {
    let mut options = c.options;
    let password = match state.get_db().await {
        Ok(pool) => {
            crate::secrets::hydrate_options(state, &pool, c.profile_id.as_deref(), c.password.as_deref(), &mut options).await?;
            crate::secrets::resolve_request_secret(state, &pool, c.password.as_deref()).await?
        }
        Err(_) => c.password,
    };
    Ok(Secrets::from_options(password, &options))
}

#[allow(clippy::too_many_arguments)]
async fn launch(
    path: PathBuf,
    program: String,
    args: &[LaunchArg],
    secrets: &Secrets,
    cwd: Option<String>,
    wait: Option<bool>,
    timeout_secs: Option<u64>,
    keep_files_secs: Option<u64>,
) -> Result<Option<LaunchOutput>, String> {
    let dir = root().join(uuid::Uuid::new_v4().to_string());
    let (words, made) = build_args(args, &dir, secrets)?;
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
        let mut options = std::collections::HashMap::new();
        options.insert("private_key".to_string(), key.to_string());
        let secrets = Secrets::from_options(Some("s3cret".into()), &options);
        let (words, made) = build_args(
            &[
                LaunchArg::Text { value: "-ssh".into() },
                LaunchArg::Password,
                LaunchArg::Key { format: "ppk".into() },
                LaunchArg::Key { format: "openssh".into() },
                LaunchArg::TempFile { text: "cd /var/www".into(), name: Some("cd.sh".into()), executable: true, key_format: None },
                LaunchArg::TempFile {
                    text: "ssh -i \"{{keyFile}}\" host".into(),
                    name: Some("go.command".into()),
                    executable: true,
                    key_format: Some("openssh".into()),
                },
            ],
            &dir,
            &secrets,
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
        let mut options = std::collections::HashMap::new();
        options.insert("private_key_path".to_string(), keyfile.to_string_lossy().to_string());
        let (words, made) = build_args(&[LaunchArg::Key { format: "ppk".into() }], &dir, &Secrets::from_options(None, &options)).unwrap();
        assert!(!made && words[0] == keyfile.to_string_lossy());
        assert!(!dir.exists());
        // Nothing to hand over: said, not guessed.
        assert!(build_args(&[LaunchArg::Password], &dir, &Secrets::default()).unwrap_err().contains("no password"));
        assert!(build_args(&[LaunchArg::Key { format: "ppk".into() }], &dir, &Secrets::default()).unwrap_err().contains("no private key"));
    }
}

#[cfg(test)]
mod key_tests {
    use super::*;
    use filepilot_core::keyfile::{is_protected, public_key_line};

    const KEYS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../core/src/keyfile/testdata/");

    /// Every kind of key a connection may keep, saved file or pasted (kept in
    /// the keychain), with or without a passphrase: PuTTY and ssh each get a
    /// key of their own kind they can open without asking.
    #[test]
    fn every_stored_key_reaches_putty_and_ssh() {
        let keys = [
            ("rsa-v2.ppk", None),
            ("rsa-v3.ppk", None),
            ("ed25519-v3.ppk", None),
            ("rsa-v3-pass.ppk", Some("correct horse")),
            ("ed25519-v2-pass.ppk", Some("correct horse")),
            ("rsa-pkcs1.pem", None),
            ("rsa-pkcs1-pass.pem", Some("correct horse")),
            ("rsa-pkcs8.pem", None),
            ("rsa-pkcs8-pass.pem", Some("correct horse")),
            ("ed25519-pkcs8.pem", None),
            ("keygen-rsa.pem", None),
            ("openssh-ed25519", None),
            ("openssh-rsa-pass", Some("correct horse")),
        ];
        let dump = std::env::var("FP_KEY_DUMP").ok();
        for (name, pass) in keys {
            let text = std::fs::read_to_string(format!("{KEYS}{name}")).unwrap();
            let want = public_key_line(&text, pass).unwrap();
            let want: Vec<&str> = want.split(' ').take(2).collect();
            for stored_as_file in [true, false] {
                let mut options = std::collections::HashMap::new();
                if let Some(p) = pass {
                    options.insert("private_key_passphrase".to_string(), p.to_string());
                }
                if stored_as_file {
                    options.insert("private_key_path".to_string(), format!("{KEYS}{name}"));
                } else {
                    options.insert("private_key".to_string(), text.clone());
                }
                let secrets = Secrets::from_options(None, &options);
                for format in ["ppk", "openssh"] {
                    let dir = std::env::temp_dir().join(format!("fp-key-test-{}", uuid::Uuid::new_v4()));
                    let (words, _) = build_args(&[LaunchArg::Key { format: format.into() }], &dir, &secrets).unwrap();
                    let got = std::fs::read_to_string(&words[0]).unwrap();
                    assert_eq!(got.starts_with("PuTTY-User-Key-File-"), format == "ppk", "{name} as {format}");
                    assert!(!is_protected(&got), "{name} as {format}: the program would ask for the passphrase");
                    let line = public_key_line(&got, None).unwrap();
                    assert_eq!(line.split(' ').take(2).collect::<Vec<_>>(), want, "{name} as {format}");
                    if let (Some(d), true) = (&dump, stored_as_file) {
                        std::fs::write(format!("{d}/{name}.{format}"), &got).unwrap();
                    }
                    let _ = std::fs::remove_dir_all(&dir);
                }
            }
        }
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
        words.push(LaunchArg::TempFile { text: "hello from a file".into(), name: Some("t.txt".into()), executable: false, key_format: None });
        let path = resolve(program).unwrap();
        let out = launch(path, program.into(), &words, &Secrets::default(), None, Some(true), Some(20), None).await.unwrap().unwrap();
        assert_eq!(out.code, Some(0));
        assert_eq!(out.stdout.trim(), "hello from a file");
    }
}

// ── Programs that keep running (Tor) ───────────────────────────────────────

/// A program a plugin keeps running in the background: FilePilot reads what
/// it writes and stops it when asked, when the plugin is turned off, and
/// when FilePilot closes.
struct Background {
    child: std::sync::Arc<tokio::sync::Mutex<tokio::process::Child>>,
    lines: std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<String>>>,
    exit: std::sync::Arc<std::sync::Mutex<Option<Option<i32>>>>,
    dir: PathBuf,
}

fn background() -> &'static std::sync::Mutex<std::collections::HashMap<String, Background>> {
    static MAP: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, Background>>> = std::sync::OnceLock::new();
    MAP.get_or_init(Default::default)
}

const KEPT_LINES: usize = 300;

/// Windows: a job that ends every program put in it when FilePilot ends,
/// even when FilePilot is killed rather than closed (its last handle goes).
#[cfg(windows)]
fn tie_to_filepilot(child: &tokio::process::Child) {
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    static JOB: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    // SAFETY: plain Win32 calls; the job handle is kept for FilePilot's life on purpose.
    let job = *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return 0;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        job as usize
    });
    if let (true, Some(handle)) = (job != 0, child.raw_handle()) {
        // SAFETY: both handles are valid while `child` lives.
        unsafe {
            AssignProcessToJobObject(job as _, handle as _);
        }
    }
}

#[cfg(not(windows))]
fn tie_to_filepilot(_child: &tokio::process::Child) {}

#[derive(Serialize, Debug, Clone)]
pub struct BackgroundStatus {
    pub running: bool,
    /// Its exit code once it ended (None while running, or when it was stopped).
    pub code: Option<i32>,
    /// The last lines it wrote (output and errors).
    pub lines: Vec<String>,
}

fn keep_lines(reader: impl tokio::io::AsyncRead + Unpin + Send + 'static, lines: std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<String>>>) {
    tokio::spawn(async move {
        use tokio::io::AsyncBufReadExt;
        let mut r = tokio::io::BufReader::new(reader).lines();
        while let Ok(Some(line)) = r.next_line().await {
            let mut l = lines.lock().unwrap_or_else(|e| e.into_inner());
            if l.len() >= KEPT_LINES {
                l.pop_front();
            }
            l.push_back(line.chars().take(2000).collect());
        }
    });
}

/// Start `program` in the background under `key` ("<plugin id>:<name>").
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn start_background_program(
    state: tauri::State<'_, crate::AppState>,
    key: String,
    program: String,
    args: Vec<LaunchArg>,
    connection: Option<LaunchConnection>,
    cwd: Option<String>,
) -> Result<(), String> {
    if let Some(b) = background().lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        if b.exit.lock().unwrap_or_else(|e| e.into_inner()).is_none() {
            return Err("It is already running".into());
        }
    }
    let path = resolve(&program).ok_or_else(|| format!("{} is not on this computer", program))?;
    let needs = args.iter().any(|a| matches!(a, LaunchArg::Password | LaunchArg::Key { .. } | LaunchArg::TempFile { key_format: Some(_), .. }));
    let secrets = match connection.filter(|_| needs) {
        Some(c) => resolve_secrets(&state, c).await?,
        None => Secrets::default(),
    };
    let dir = root().join(uuid::Uuid::new_v4().to_string());
    let (words, _) = build_args(&args, &dir, &secrets)?;
    let mut cmd = tokio::process::Command::new(&path);
    cmd.args(&words).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true);
    if let Some(d) = cwd.filter(|c| !c.trim().is_empty()) {
        cmd.current_dir(expand(&d));
    }
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    // Linux: it ends when FilePilot ends, even when FilePilot is killed.
    #[cfg(target_os = "linux")]
    // SAFETY: prctl only, between fork and exec.
    unsafe {
        cmd.pre_exec(|| {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
            Ok(())
        });
    }
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or(program);
    let mut child = cmd.spawn().map_err(|e| format!("Could not start {}: {}", name, e))?;
    tie_to_filepilot(&child);
    let lines = std::sync::Arc::new(std::sync::Mutex::new(std::collections::VecDeque::new()));
    if let Some(out) = child.stdout.take() {
        keep_lines(out, lines.clone());
    }
    if let Some(err) = child.stderr.take() {
        keep_lines(err, lines.clone());
    }
    let child = std::sync::Arc::new(tokio::sync::Mutex::new(child));
    let exit = std::sync::Arc::new(std::sync::Mutex::new(None));
    {
        // Note when it ends by itself.
        let (child, exit) = (child.clone(), exit.clone());
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(500)).await;
                let mut c = child.lock().await;
                match c.try_wait() {
                    Ok(Some(status)) => {
                        *exit.lock().unwrap_or_else(|e| e.into_inner()) = Some(status.code());
                        break;
                    }
                    Ok(None) => {}
                    Err(_) => {
                        *exit.lock().unwrap_or_else(|e| e.into_inner()) = Some(None);
                        break;
                    }
                }
            }
        });
    }
    if let Some(old) = background().lock().unwrap_or_else(|e| e.into_inner()).insert(key, Background { child, lines, exit, dir }) {
        let _ = std::fs::remove_dir_all(old.dir);
    }
    Ok(())
}

#[tauri::command]
pub async fn background_program_status(key: String) -> Result<Option<BackgroundStatus>, String> {
    let map = background().lock().unwrap_or_else(|e| e.into_inner());
    Ok(map.get(&key).map(|b| {
        let exit = *b.exit.lock().unwrap_or_else(|e| e.into_inner());
        BackgroundStatus {
            running: exit.is_none(),
            code: exit.flatten(),
            lines: b.lines.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned().collect(),
        }
    }))
}

/// Stop the background programs whose key is `key`, or starts with `key` when it ends with ":" (a plugin's all).
#[tauri::command]
pub async fn stop_background_program(key: String) -> Result<bool, String> {
    let taken: Vec<Background> = {
        let mut map = background().lock().unwrap_or_else(|e| e.into_inner());
        let keys: Vec<String> = map.keys().filter(|k| **k == key || (key.ends_with(':') && k.starts_with(&key))).cloned().collect();
        keys.iter().filter_map(|k| map.remove(k)).collect()
    };
    let any = !taken.is_empty();
    for b in taken {
        let _ = b.child.lock().await.kill().await;
        let _ = std::fs::remove_dir_all(&b.dir);
    }
    Ok(any)
}

/// When FilePilot closes: stop them all.
pub fn stop_all_background() {
    let taken: Vec<Background> = background().lock().unwrap_or_else(|e| e.into_inner()).drain().map(|(_, b)| b).collect();
    for b in taken {
        if let Ok(mut c) = b.child.try_lock() {
            let _ = c.start_kill();
        }
        let _ = std::fs::remove_dir_all(&b.dir);
    }
}

/// A folder of the plugin's own on this computer (made when needed), for
/// what a program it starts keeps (e.g. Tor's state).
#[tauri::command]
pub async fn plugin_data_folder(plugin_id: String) -> Result<String, String> {
    if plugin_id.is_empty() || !plugin_id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')) || plugin_id.starts_with('.') {
        return Err("Not a plugin id".into());
    }
    let dir = filepilot_core::paths::app_data_dir().join("plugin-data").join(&plugin_id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not make the plugin's folder: {}", e))?;
    Ok(dir.to_string_lossy().to_string())
}

#[cfg(test)]
mod background_tests {
    use super::*;

    #[tokio::test]
    async fn a_background_program_is_read_and_stopped() {
        // Not through the command (it needs the app's state): the same steps.
        #[cfg(windows)]
        let (prog, args) = ("cmd", vec!["/c", "echo ready & ping -n 30 127.0.0.1 >nul"]);
        #[cfg(unix)]
        let (prog, args) = ("sh", vec!["-c", "echo ready; sleep 30"]);
        let path = resolve(prog).unwrap();
        let mut cmd = tokio::process::Command::new(&path);
        cmd.args(&args).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true);
        let mut child = cmd.spawn().unwrap();
        let lines = std::sync::Arc::new(std::sync::Mutex::new(std::collections::VecDeque::new()));
        keep_lines(child.stdout.take().unwrap(), lines.clone());
        let key = "test.plugin:prog".to_string();
        background().lock().unwrap().insert(
            key.clone(),
            Background { child: std::sync::Arc::new(tokio::sync::Mutex::new(child)), lines: lines.clone(), exit: Default::default(), dir: std::env::temp_dir().join("fp-none") },
        );
        for _ in 0..40 {
            if !lines.lock().unwrap().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let st = background_program_status(key.clone()).await.unwrap().unwrap();
        assert!(st.running && st.lines.iter().any(|l| l.trim() == "ready"));
        assert!(stop_background_program("test.plugin:".into()).await.unwrap());
        assert!(background_program_status(key).await.unwrap().is_none());
    }
}
