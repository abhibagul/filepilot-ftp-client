//! File names this computer cannot hold. Linux servers allow names such as
//! `a:b.txt`, `what?.png`, `CON` or `notes.` that Windows refuses, and
//! `Index.php` next to `index.php`, which Windows and macOS treat as one
//! file (so one copy would overwrite the other). Downloads give such files
//! a name that works here, and the transfer report lists every change.

use std::collections::HashSet;

/// Does this computer's disk refuse Windows' characters and device names?
pub const STRICT_CHARS: bool = cfg!(target_os = "windows");
/// Does it treat names differing only in case as the same file?
pub const CASE_INSENSITIVE: bool = cfg!(any(target_os = "windows", target_os = "macos"));

/// `name` changed only as far as Windows needs: `< > : " / \ | ? *` and
/// control characters become `_`, trailing dots and spaces go, and device
/// names (CON, NUL, COM1…, also with an extension) get a `_` in front.
pub fn windows_safe_name(name: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    while s.ends_with(' ') || s.ends_with('.') {
        s.pop();
    }
    if s.is_empty() {
        s = "unnamed".to_string();
    }
    let stem = s.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit() && stem.as_bytes()[3] != b'0');
    if reserved {
        s.insert(0, '_');
    }
    s
}

/// Names given out in one folder, to keep them apart where case is ignored.
#[derive(Debug, Default)]
pub struct FolderNames {
    taken: HashSet<String>,
}

impl FolderNames {
    /// The name to use here for `name`: safe for this computer and not
    /// already given to another file of this folder (else " (2)", " (3)"…
    /// before the extension).
    pub fn name_for(&mut self, name: &str, strict_chars: bool, case_insensitive: bool) -> String {
        let base = if strict_chars { windows_safe_name(name) } else { name.to_string() };
        let key = |n: &str| if case_insensitive { n.to_lowercase() } else { n.to_string() };
        if self.taken.insert(key(&base)) {
            return base;
        }
        let (stem, ext) = match base.rfind('.') {
            Some(i) if i > 0 => (&base[..i], &base[i..]),
            _ => (base.as_str(), ""),
        };
        for n in 2.. {
            let candidate = format!("{} ({}){}", stem, n, ext);
            if self.taken.insert(key(&candidate)) {
                return candidate;
            }
        }
        unreachable!()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_names_windows_can_hold() {
        assert_eq!(windows_safe_name("a:b.txt"), "a_b.txt");
        assert_eq!(windows_safe_name("what?*.png"), "what__.png");
        assert_eq!(windows_safe_name("notes. "), "notes");
        assert_eq!(windows_safe_name("CON"), "_CON");
        assert_eq!(windows_safe_name("nul.txt"), "_nul.txt");
        assert_eq!(windows_safe_name("com1.log"), "_com1.log");
        assert_eq!(windows_safe_name("com0.log"), "com0.log");
        assert_eq!(windows_safe_name("console.log"), "console.log");
        assert_eq!(windows_safe_name("..."), "unnamed");
        assert_eq!(windows_safe_name("index.php"), "index.php");
    }

    #[test]
    fn keeps_names_apart_in_a_folder() {
        let mut f = FolderNames::default();
        assert_eq!(f.name_for("index.php", true, true), "index.php");
        assert_eq!(f.name_for("Index.php", true, true), "Index (2).php");
        assert_eq!(f.name_for("INDEX.PHP", true, true), "INDEX (3).PHP");
        // a:b and a_b would land on the same name.
        assert_eq!(f.name_for("a_b", true, true), "a_b");
        assert_eq!(f.name_for("a:b", true, true), "a_b (2)");
        // Where case matters, nothing changes.
        let mut g = FolderNames::default();
        assert_eq!(g.name_for("README", false, false), "README");
        assert_eq!(g.name_for("readme", false, false), "readme");
    }
}
