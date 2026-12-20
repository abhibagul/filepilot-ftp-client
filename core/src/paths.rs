//! Well-known on-disk locations used by FilePilot.
//!
//! Everything lives under the per-user application data directory
//! (`%APPDATA%\com.filepilot.app` on Windows, `~/Library/Application Support/com.filepilot.app`
//! on macOS, `~/.local/share/com.filepilot.app` on Linux), which matches the
//! directory Tauri uses for the app identifier `com.filepilot.app`.
//!
//! Never write next to the current working directory: for an installed app that
//! is usually `C:\Program Files\…` or `C:\Windows\System32`, which is either
//! read-only or the wrong place for user data.

use std::path::PathBuf;

const APP_IDENTIFIER: &str = "com.filepilot.app";

/// Root of all FilePilot user data. `FILEPILOT_DATA_DIR` replaces it, for
/// tests that run the app next to a real installation (scripts/e2e).
pub fn app_data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("FILEPILOT_DATA_DIR").filter(|d| !d.is_empty()) {
        return PathBuf::from(dir);
    }
    dirs::data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join(APP_IDENTIFIER)
}

/// Directory holding pre-overwrite and revert backups.
pub fn backups_dir() -> PathBuf {
    app_data_dir().join("backups")
}

/// Directory holding SSH keys provisioned by corporate vaults.
pub fn keys_dir() -> PathBuf {
    app_data_dir().join("keys")
}

/// File storing trusted SSH host key fingerprints.
pub fn known_hosts_file() -> PathBuf {
    app_data_dir().join("known_hosts.json")
}

/// A name a server listed that no real file can have, only an attack: empty,
/// `.` or `..`, with a `/` or a NUL in it, or with a `..` step between
/// backslashes (which Windows would follow out of the download folder).
/// Such entries are left out of listings and folder copies.
pub fn is_unsafe_listed_name(name: &str) -> bool {
    let name = name.trim_end_matches('/');
    name.is_empty()
        || name == "."
        || name == ".."
        || name.contains('/')
        || name.contains('\0')
        || name.split('\\').any(|step| step == ".." || step == ".")
}

/// Turn an arbitrary remote path into a safe single file-name component.
pub fn sanitize_for_filename(path: &str) -> String {
    let cleaned: String = path
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ' || c == '_');
    let mut out = if trimmed.is_empty() { "file".to_string() } else { trimmed.to_string() };
    // Keep names well below common path limits.
    if out.len() > 120 {
        let mut cut = 120;
        while !out.is_char_boundary(cut) {
            cut -= 1;
        }
        out.truncate(cut);
    }
    out
}

#[cfg(test)]
mod listed_name_tests {
    use super::is_unsafe_listed_name;

    #[test]
    fn names_that_could_leave_the_download_folder_are_unsafe() {
        for bad in ["", ".", "..", "../x", "a/b", "..\\evil.exe", "a\\..\\..\\b", "x\0y"] {
            assert!(is_unsafe_listed_name(bad), "{bad:?}");
        }
        for ok in ["index.html", "a b", "..hidden", "notes..txt", "a\\b.txt", "folder/", "$RECYCLE.BIN", "über.png"] {
            assert!(!is_unsafe_listed_name(ok), "{ok:?}");
        }
    }
}
