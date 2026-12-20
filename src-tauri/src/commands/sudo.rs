//! Doing as superuser (sudo) what a server refused for permission: upload,
//! rename, delete, new folder, save an edited file, change permissions.
//!
//! It runs on the file browser's own SSH connection (the provider's command
//! channel), so it works wherever the files do. The page can only ask for
//! one of a fixed set of operations, each a fixed script with its paths
//! quoted as arguments. The password (the connection's saved one, or one
//! typed for this) goes to sudo on the command's input: never in a command
//! line, the logs, the history or back to the page.

use crate::commands::ssh::{saved_password, SshCredentials};
use crate::logger::{emit_log, LogLevel};
use crate::state::AppState;
use filepilot_core::provider::shell_quote;
use serde::Deserialize;
use tauri::State;

/// Where uploads and saves finished with sudo wait: one fresh private folder each.
pub const SUDO_TEMP_PREFIX: &str = "/tmp/.filepilot-";

/// Move `$1` (a copy in a temporary folder) to `$2`, keeping the owner and
/// mode of the file it replaces (or, for a new file, the folder's owner),
/// then remove the temporary folder.
const MOVE_INTO_PLACE: &str = r#"t="$1"; d="$2"; dir=$(dirname -- "$d")
if [ -e "$d" ]; then ref="$d"; mode=$(stat -c %a -- "$d" 2>/dev/null); else ref="$dir"; mode=""; fi
owner=$(stat -c %u:%g -- "$ref" 2>/dev/null)
mv -f -- "$t" "$d" || exit 1
[ -n "$owner" ] && chown -- "$owner" "$d" 2>/dev/null
[ -n "$mode" ] && chmod -- "$mode" "$d" 2>/dev/null
rmdir -- "$(dirname -- "$t")" 2>/dev/null
exit 0"#;

/// Move `$1` into the bin folder `$2` (made if needed) and give it to the
/// user who ran sudo, so the bin stays theirs to empty.
const TO_BIN: &str = r#"mkdir -p -- "$2" || exit 1
mv -- "$1" "$2/" || exit 1
[ -n "$SUDO_USER" ] && chown -R -- "$SUDO_USER" "$2" 2>/dev/null
exit 0"#;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SudoOp {
    /// An uploaded or saved copy from its temporary folder to `dest`.
    MoveIntoPlace { temp: String, dest: String },
    Rename { from: String, to: String },
    Remove { path: String },
    Mkdir { path: String },
    Chmod { path: String, mode: String },
    /// A folder and everything in it: `dir_mode` for folders, `file_mode` for files.
    ChmodTree { path: String, dir_mode: String, file_mode: String },
    /// Delete to the bin: `path` into `bin_dir` (a new folder of the bin).
    ToBin { path: String, bin_dir: String },
    /// A symbolic link at `link` to `target`; `replace` swaps an existing link.
    Symlink { target: String, link: String, #[serde(default)] replace: bool },
}

/// Make the link `$2` to `$1`. With `$3` = replace, an existing link is
/// swapped (`ln -sfn`), but never a real file or folder.
pub const SYMLINK: &str = r#"if [ -L "$2" ]; then [ "$3" = replace ] || { echo "A link named $(basename -- "$2") is already there" >&2; exit 1; }
elif [ -e "$2" ]; then echo "$(basename -- "$2") already exists and is not a link" >&2; exit 1; fi
ln -sfn -- "$1" "$2" && [ -L "$2" ]"#;

/// Check a link's target: any path, but one line.
pub fn valid_link_target(target: &str) -> Result<(), String> {
    if target.is_empty() || target.contains('\n') || target.contains('\0') {
        Err("Not a link target".into())
    } else {
        Ok(())
    }
}

fn absolute(p: &str) -> Result<(), String> {
    if p.starts_with('/') && !p.split('/').any(|c| c == "..") && !p.trim_end_matches('/').is_empty() {
        Ok(())
    } else {
        Err(format!("Not a full path on the server: {}", p))
    }
}

fn valid_temp(path: &str) -> bool {
    path.starts_with(SUDO_TEMP_PREFIX) && !path.split('/').any(|p| p == "..") && path[SUDO_TEMP_PREFIX.len()..].contains('/')
}

/// The script and its arguments for `op`; refuses odd paths.
fn script(op: &SudoOp) -> Result<(String, Vec<String>, String), String> {
    Ok(match op {
        SudoOp::MoveIntoPlace { temp, dest } => {
            if !valid_temp(temp) {
                return Err("Only files in FilePilot's own temporary folders can be moved with sudo".into());
            }
            absolute(dest)?;
            (MOVE_INTO_PLACE.into(), vec![temp.clone(), dest.clone()], format!("put {} in place", dest))
        }
        SudoOp::Rename { from, to } => {
            absolute(from)?;
            absolute(to)?;
            // -n: never replace something already there.
            (r#"mv -n -- "$1" "$2" && [ ! -e "$1" ]"#.into(), vec![from.clone(), to.clone()], format!("rename {} to {}", from, to))
        }
        SudoOp::Remove { path } => {
            absolute(path)?;
            if path.trim_end_matches('/').matches('/').count() < 2 {
                return Err("Refusing to delete a top-level folder as superuser".into());
            }
            (r#"rm -rf -- "$1""#.into(), vec![path.clone()], format!("delete {}", path))
        }
        SudoOp::Mkdir { path } => {
            absolute(path)?;
            (r#"mkdir -p -- "$1" && [ -n "$SUDO_USER" ] && chown -- "$SUDO_USER" "$1"; [ -d "$1" ]"#.into(), vec![path.clone()], format!("make folder {}", path))
        }
        SudoOp::Chmod { path, mode } => {
            absolute(path)?;
            if mode.is_empty() || mode.len() > 4 || !mode.chars().all(|c| ('0'..='7').contains(&c)) {
                return Err(format!("Not a permission mode: {}", mode));
            }
            (r#"chmod -- "$2" "$1""#.into(), vec![path.clone(), mode.clone()], format!("set permissions {} on {}", mode, path))
        }
        SudoOp::ChmodTree { path, dir_mode, file_mode } => {
            absolute(path)?;
            crate::commands::permissions::valid_mode(dir_mode)?;
            crate::commands::permissions::valid_mode(file_mode)?;
            (
                r#"find "$1" -type d -exec chmod -- "$2" {} + && find "$1" -type f -exec chmod -- "$3" {} +"#.into(),
                vec![path.clone(), dir_mode.clone(), file_mode.clone()],
                format!("set folders to {} and files to {} in {}", dir_mode, file_mode, path),
            )
        }
        SudoOp::Symlink { target, link, replace } => {
            valid_link_target(target)?;
            absolute(link)?;
            let script = format!("{}{}[ -n \"$SUDO_USER\" ] && chown -h -- \"$SUDO_USER\" \"$2\" 2>/dev/null; exit 0", SYMLINK, " || exit 1\n");
            let mode = if *replace { "replace" } else { "new" };
            (script, vec![target.clone(), link.clone(), mode.into()], format!("make the link {} to {}", link, target))
        }
        SudoOp::ToBin { path, bin_dir } => {
            absolute(path)?;
            absolute(bin_dir)?;
            if !bin_dir.contains("/.filepilot-bin/") {
                return Err("Not a folder of the bin".into());
            }
            (TO_BIN.into(), vec![path.clone(), bin_dir.clone()], format!("move {} to the bin", path))
        }
    })
}

/// The whole command: sudo reading the password from its input (`-S`, no
/// prompt, ignoring a cached login so it always reads it), or, with no
/// password to give, only if sudo needs none (`-n`).
fn command(script: &str, args: &[String], with_password: bool) -> String {
    let sudo = if with_password { "sudo -S -p '' -k" } else { "sudo -n" };
    let args: Vec<String> = args.iter().map(|a| shell_quote(a)).collect();
    format!("{} sh -c {} sh {}", sudo, shell_quote(script), args.join(" "))
}

/// What went wrong, in a word the page can act on, or the server's own message.
pub fn classify(stderr: &str, had_password: bool) -> String {
    let s = stderr.to_lowercase();
    if s.contains("a password is required") || (!had_password && s.contains("password")) {
        "SUDO_PASSWORD_NEEDED".into()
    } else if s.contains("incorrect password") || s.contains("sorry, try again") || s.contains("authentication failure") {
        "SUDO_WRONG_PASSWORD".into()
    } else if s.contains("not in the sudoers") || s.contains("not allowed to") || s.contains("may not run sudo") {
        "SUDO_NOT_ALLOWED: this user may not use sudo on this server".into()
    } else if s.contains("tty") {
        "SUDO_NOT_ALLOWED: sudo on this server only works from a terminal (requiretty)".into()
    } else if s.contains("command not found") && s.contains("sudo") {
        "SUDO_NOT_ALLOWED: sudo is not installed on this server".into()
    } else {
        let msg = stderr.trim();
        if msg.is_empty() { "It did not work as superuser either".into() } else { msg.to_string() }
    }
}

async fn provider_of(state: &AppState, connection_id: &str) -> Result<crate::state::ActiveConnection, String> {
    state
        .connections
        .read()
        .await
        .get(connection_id)
        .cloned()
        .ok_or_else(|| format!("Connection {} not found", connection_id))
}

/// Do `op` as superuser. `password`: one the user just typed; else the
/// connection's saved one; with neither, only if sudo needs none. Errors
/// start with SUDO_PASSWORD_NEEDED, SUDO_WRONG_PASSWORD or SUDO_NOT_ALLOWED
/// when sudo itself said no.
#[tauri::command]
pub async fn sudo_run(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    credentials: SshCredentials,
    op: SudoOp,
    password: Option<String>,
) -> Result<(), String> {
    super::file_ops::check_write_freeze(&state, &connection_id).await?;
    let (script, args, what) = script(&op)?;
    let password = match password.filter(|p| !p.is_empty()) {
        Some(p) => Some(p),
        None => saved_password(&state, &credentials).await?,
    };
    let had_password = password.is_some();
    let cmd = command(&script, &args, had_password);
    let input = password.map(|p| format!("{}\n", p));
    emit_log(&app_handle, LogLevel::Command, &format!("as superuser: {}", what));
    let conn = provider_of(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    let out = provider
        .exec(&cmd, input.as_deref().map(str::as_bytes))
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "SUDO_NOT_ALLOWED: sudo needs an SFTP (SSH) connection".to_string())?;
    if out.exit_status == 0 {
        Ok(())
    } else {
        let err = classify(&out.stderr, had_password);
        emit_log(&app_handle, LogLevel::Error, &format!("as superuser: {}", err));
        Err(err)
    }
}

/// A fresh private folder (mode 700) in /tmp for a copy to finish with sudo.
#[tauri::command]
pub async fn sudo_temp_dir(state: State<'_, AppState>, connection_id: String) -> Result<String, String> {
    let dir = format!("{}{}", SUDO_TEMP_PREFIX, uuid::Uuid::new_v4());
    let conn = provider_of(&state, &connection_id).await?;
    let provider = conn.provider.read().await;
    match provider.exec(&format!("mkdir -m 700 -- {}", shell_quote(&dir)), None).await.map_err(|e| e.to_string())? {
        Some(out) if out.exit_status == 0 => Ok(dir),
        Some(out) => Err(format!("Could not make a temporary folder: {}", out.stderr.trim())),
        None => Err("SUDO_NOT_ALLOWED: sudo needs an SFTP (SSH) connection".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_fixed_operations_on_full_paths() {
        assert!(script(&SudoOp::MoveIntoPlace { temp: "/tmp/.filepilot-1/a".into(), dest: "/var/www/a".into() }).is_ok());
        assert!(script(&SudoOp::MoveIntoPlace { temp: "/etc/shadow".into(), dest: "/var/www/a".into() }).is_err());
        assert!(script(&SudoOp::Rename { from: "/var/www/a".into(), to: "relative".into() }).is_err());
        assert!(script(&SudoOp::Remove { path: "/var".into() }).is_err());
        assert!(script(&SudoOp::Remove { path: "/var/www/../../etc".into() }).is_err());
        assert!(script(&SudoOp::Remove { path: "/var/www/old".into() }).is_ok());
        assert!(script(&SudoOp::Chmod { path: "/var/www/a".into(), mode: "755; rm -rf /".into() }).is_err());
        assert!(script(&SudoOp::ToBin { path: "/var/www/a".into(), bin_dir: "/home/u/elsewhere".into() }).is_err());
        // A link may point anywhere (relative too), but lives at a full path.
        assert!(script(&SudoOp::Symlink { target: "releases/42".into(), link: "/var/www/current".into(), replace: true }).is_ok());
        assert!(script(&SudoOp::Symlink { target: "releases/42".into(), link: "current".into(), replace: false }).is_err());
        assert!(script(&SudoOp::Symlink { target: "a\nrm -rf /".into(), link: "/var/www/x".into(), replace: false }).is_err());
        let (_, args, _) = script(&SudoOp::Symlink { target: "/srv/r/1".into(), link: "/var/www/current".into(), replace: false }).unwrap();
        assert_eq!(args, vec!["/srv/r/1", "/var/www/current", "new"]);
    }

    #[test]
    fn the_password_is_never_in_the_command() {
        let (s, a, _) = script(&SudoOp::Rename { from: "/var/www/it's.txt".into(), to: "/var/www/b.txt".into() }).unwrap();
        let cmd = command(&s, &a, true);
        assert!(cmd.starts_with("sudo -S -p '' -k sh -c '"));
        assert!(cmd.ends_with(" sh '/var/www/it'\\''s.txt' '/var/www/b.txt'"));
        assert!(command(&s, &a, false).starts_with("sudo -n sh -c "));
    }

    #[test]
    fn sudo_refusals_are_told_apart() {
        assert_eq!(classify("sudo: a password is required\n", false), "SUDO_PASSWORD_NEEDED");
        assert_eq!(classify("Sorry, try again.\nsudo: 1 incorrect password attempt\n", true), "SUDO_WRONG_PASSWORD");
        assert!(classify("deploy is not in the sudoers file.\n", true).starts_with("SUDO_NOT_ALLOWED"));
        assert_eq!(classify("mv: cannot stat 'x': No such file\n", true), "mv: cannot stat 'x': No such file");
    }
}
