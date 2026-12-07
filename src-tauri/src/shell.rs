//! Quoting helpers for commands run on a remote POSIX shell over SSH.

/// Quote `s` as one POSIX shell word. Inside single quotes nothing is
/// interpreted (`$()`, backticks, `\`), so the only character to handle is the
/// single quote itself: `'` → `'\''`.
pub fn quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        if c == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(c);
        }
    }
    out.push('\'');
    out
}

/// Quote a path argument so it can never be taken for an option of the
/// command it is passed to (`-rf` → `./-rf`).
pub fn quote_path(path: &str) -> String {
    if path.starts_with('-') {
        quote(&format!("./{}", path))
    } else {
        quote(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_plain_and_hostile_input() {
        assert_eq!(quote("abc"), "'abc'");
        assert_eq!(quote("it's"), "'it'\\''s'");
        assert_eq!(quote("$(rm -rf ~)"), "'$(rm -rf ~)'");
        assert_eq!(quote("a\"b`c`"), "'a\"b`c`'");
        assert_eq!(quote(""), "''");
    }

    #[test]
    fn leading_dash_paths_are_not_options() {
        assert_eq!(quote_path("-rf"), "'./-rf'");
        assert_eq!(quote_path("/tmp/-x"), "'/tmp/-x'");
    }
}
