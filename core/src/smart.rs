//! Small helpers that make a turn cheaper or better aimed, with no model call:
//! a thinking level guessed from the request, and a short map of the project.
use once_cell::sync::Lazy;
use regex::Regex;
use std::path::Path;

static HARD: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\b(refactor|re-?architect|architecture|migrat\w*|debug\w*|root cause|race condition|deadlock|memory leak|security|vulnerab\w*|optimi[sz]\w*|performance|concurren\w*|why (does|is|did)\w*|doesn'?t work|not working|broken|crash\w*|flaky|design (a|the)|from scratch|whole (app|project|codebase)|end[- ]to[- ]end)\b").unwrap()
});
static EASY: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^\s*(rename|typo|fix (the )?typo|add a comment|change (the )?(text|label|color|colour|title)|bump|format|lint|commit|push|run|show|list|hi|hello|hey|thanks|thank you|ok|okay)\b").unwrap()
});

/// A thinking level for a request sent on Auto, or None to leave the model's own default.
/// Easy, short asks go low (fewer thinking tokens); hard ones go high (better answers).
/// Only levels in `allowed` are returned.
pub fn guess_effort(text: &str, allowed: &[String]) -> Option<String> {
    let t = text.trim();
    if t.is_empty() || t.starts_with('/') {
        return None;
    }
    let words = t.split_whitespace().count();
    let has = |e: &str| allowed.iter().any(|x| x == e);
    let hard = HARD.find_iter(t).count();
    let want = if hard >= 2 || (hard >= 1 && words > 40) || words > 250 {
        "high"
    } else if hard == 0 && words <= 12 && EASY.is_match(t) && !t.contains('?') && !t.contains("```") {
        "low"
    } else {
        return None;
    };
    has(want).then(|| want.to_string())
}

const SKIP: [&str; 22] = [
    "node_modules", ".git", "target", "dist", "build", "out", ".next", ".nuxt", ".expo", ".venv", "venv", "__pycache__", ".cache", "coverage", ".turbo", ".gradle", "Pods", ".idea", ".vscode", "vendor", ".svelte-kit", ".parcel-cache",
];

/// The top two levels of the project folder, so a fresh session knows where things are
/// without spending tool calls listing folders. Empty when the folder has nothing useful.
pub fn repo_map(workspace: &str) -> String {
    let root = Path::new(workspace);
    if workspace.is_empty() || !root.is_dir() {
        return String::new();
    }
    let list = |dir: &Path| -> Vec<(String, bool)> {
        let mut v: Vec<(String, bool)> = match std::fs::read_dir(dir) {
            Ok(r) => r
                .flatten()
                .take(400)
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().to_string();
                    let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
                    let hidden = name.starts_with('.') && !matches!(name.as_str(), ".github" | ".env.example");
                    (!hidden && !SKIP.contains(&name.as_str())).then_some((name, is_dir))
                })
                .collect(),
            Err(_) => vec![],
        };
        v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.to_lowercase().cmp(&b.0.to_lowercase())));
        v
    };
    let top = list(root);
    if top.is_empty() {
        return String::new();
    }
    let mut lines = Vec::new();
    let mut left = 70usize;
    for (name, is_dir) in top.iter().take(40) {
        if left == 0 {
            break;
        }
        if !is_dir {
            lines.push(name.clone());
            left -= 1;
            continue;
        }
        let kids = list(&root.join(name));
        let shown: Vec<String> = kids.iter().take(12).map(|(n, d)| if *d { format!("{n}/") } else { n.clone() }).collect();
        let more = kids.len().saturating_sub(shown.len());
        lines.push(format!("{name}/ {}{}", shown.join(" "), if more > 0 { format!(" …+{more}") } else { String::new() }));
        left = left.saturating_sub(1 + shown.len() / 4);
    }
    if top.len() > 40 {
        lines.push(format!("…+{} more", top.len() - 40));
    }
    format!("=== PROJECT MAP (top two levels of {workspace}; read files as you need them) ===\n{}", lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all() -> Vec<String> {
        ["low", "medium", "high", "xhigh", "max"].iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn effort_guesses() {
        // Questions keep the model's own default: a real answer needs real thought.
        assert_eq!(guess_effort("what is this file for?", &all()), None);
        assert_eq!(guess_effort("commit and push", &all()).as_deref(), Some("low"));
        assert_eq!(guess_effort("fix typo in readme", &all()).as_deref(), Some("low"));
        assert_eq!(guess_effort("The login page crashes and the session refresh is broken, debug it and find the root cause", &all()).as_deref(), Some("high"));
        assert_eq!(guess_effort("add a settings page with a dark mode switch and save it to local storage", &all()), None);
        assert_eq!(guess_effort("/review", &all()), None);
        assert_eq!(guess_effort("what is this?", &["medium".to_string()]), None);
    }

    #[test]
    fn map_skips_junk() {
        let d = std::env::temp_dir().join(format!("drift-map-{}", std::process::id()));
        std::fs::create_dir_all(d.join("src/ui")).unwrap();
        std::fs::create_dir_all(d.join("node_modules/x")).unwrap();
        std::fs::write(d.join("src/main.rs"), "").unwrap();
        std::fs::write(d.join("README.md"), "").unwrap();
        let m = repo_map(d.to_str().unwrap());
        assert!(m.contains("src/ ui/ main.rs"), "{m}");
        assert!(m.contains("README.md"));
        assert!(!m.contains("node_modules"));
        assert_eq!(repo_map(""), "");
    }
}
