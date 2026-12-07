//! Exclude patterns for folder copies and syncs, in the style of
//! `.gitignore`:
//!
//! * `node_modules`, `.git`, `Thumbs.db` — any file or folder with that name;
//! * `*.log`, `~$*`, `cache?` — `*` and `?` wildcards on the name;
//! * `build/output`, `/dist`, `docs/**/*.pdf` — a pattern with a `/` is
//!   matched against the path relative to the synced folder (`**` spans
//!   folders, a leading `/` is optional).
//!
//! Matching ignores case, so `*.jpg` also excludes `PHOTO.JPG`.

/// Whether `text` matches `pattern`. `*` matches within one path segment,
/// `**` across segments (`**/` also matches no folder at all), `?` one
/// character other than `/`.
fn wildcard(pattern: &[char], text: &[char]) -> bool {
    let mut memo = vec![None; (pattern.len() + 1) * (text.len() + 1)];
    matches_at(pattern, text, 0, 0, &mut memo)
}

fn matches_at(pattern: &[char], text: &[char], i: usize, j: usize, memo: &mut Vec<Option<bool>>) -> bool {
    let key = i * (text.len() + 1) + j;
    if let Some(known) = memo[key] {
        return known;
    }
    let result = if i == pattern.len() {
        j == text.len()
    } else if pattern[i] == '*' {
        if i + 1 < pattern.len() && pattern[i + 1] == '*' {
            let rest = i + 2;
            let zero_folders = rest < pattern.len() && pattern[rest] == '/' && matches_at(pattern, text, rest + 1, j, memo);
            zero_folders || (j..=text.len()).any(|k| matches_at(pattern, text, rest, k, memo))
        } else {
            let mut found = false;
            for k in j..=text.len() {
                if matches_at(pattern, text, i + 1, k, memo) {
                    found = true;
                    break;
                }
                if k < text.len() && text[k] == '/' {
                    break;
                }
            }
            found
        }
    } else if j < text.len() && ((pattern[i] == '?' && text[j] != '/') || pattern[i] == text[j]) {
        matches_at(pattern, text, i + 1, j + 1, memo)
    } else {
        false
    };
    memo[key] = Some(result);
    result
}

/// A list of exclude patterns, compiled once.
#[derive(Debug, Clone, Default)]
pub struct ExcludeSet {
    names: Vec<Vec<char>>,
    paths: Vec<Vec<char>>,
}

impl ExcludeSet {
    pub fn new<S: AsRef<str>>(patterns: &[S]) -> Self {
        let mut set = Self::default();
        for raw in patterns {
            let pat = raw.as_ref().trim().replace('\\', "/").to_lowercase();
            let pat = pat.trim_end_matches('/');
            if pat.is_empty() || pat.starts_with('#') {
                continue;
            }
            if pat.contains('/') {
                set.paths.push(pat.trim_start_matches('/').chars().collect());
            } else {
                set.names.push(pat.chars().collect());
            }
        }
        set
    }

    pub fn is_empty(&self) -> bool {
        self.names.is_empty() && self.paths.is_empty()
    }

    /// Whether an entry is excluded. `rel_path` is its path relative to the
    /// synced folder, with `/` separators; its last segment is the name.
    pub fn is_excluded(&self, rel_path: &str) -> bool {
        if self.is_empty() {
            return false;
        }
        let rel = rel_path.replace('\\', "/").to_lowercase();
        let rel = rel.trim_matches('/');
        let name: Vec<char> = rel.rsplit('/').next().unwrap_or(rel).chars().collect();
        if self.names.iter().any(|p| wildcard(p, &name)) {
            return true;
        }
        let path: Vec<char> = rel.chars().collect();
        self.paths.iter().any(|p| wildcard(p, &path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_wildcards() {
        let set = ExcludeSet::new(&["node_modules", "*.log", ".git", "~$*", "cache?"]);
        assert!(set.is_excluded("node_modules"));
        assert!(set.is_excluded("web/node_modules"));
        assert!(set.is_excluded("logs/today.LOG"));
        assert!(set.is_excluded(".git"));
        assert!(!set.is_excluded(".github"));
        assert!(!set.is_excluded("my.gitignore"));
        assert!(set.is_excluded("docs/~$report.docx"));
        assert!(set.is_excluded("cache1"));
        assert!(!set.is_excluded("cache12"));
        assert!(!set.is_excluded("catalog.txt"));
    }

    #[test]
    fn paths() {
        let set = ExcludeSet::new(&["/dist", "build/output/", "docs/**/*.pdf", "a/*/c"]);
        assert!(set.is_excluded("dist"));
        assert!(!set.is_excluded("src/dist"));
        assert!(set.is_excluded("build/output"));
        assert!(set.is_excluded("docs/x.pdf"));
        assert!(set.is_excluded("docs/a/b/x.pdf"));
        assert!(!set.is_excluded("docs/a/b/x.txt"));
        assert!(set.is_excluded("a/b/c"));
        assert!(!set.is_excluded("a/b/b/c"));
    }

    #[test]
    fn empty_and_comments() {
        let set = ExcludeSet::new(&["", "  ", "# note"]);
        assert!(set.is_empty());
        assert!(!set.is_excluded("anything"));
    }
}
