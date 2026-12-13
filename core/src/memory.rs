//! Project memory: short notes the user keeps for one folder ("we use pnpm", "API lives in
//! /server"). Every account that works in that folder gets them at the top of its prompt.
//! Kept in Drift's data folder, not in the project, so it never ends up in a commit.
use crate::util::{data_dir, sha256_hex};
use std::path::PathBuf;

pub const MAX: usize = 8000;

fn key(workspace: &str) -> String {
    let w = workspace.trim().trim_end_matches(['/', '\\']);
    let w = if cfg!(windows) { w.to_lowercase().replace('/', "\\") } else { w.to_string() };
    sha256_hex(w.as_bytes())[..24].to_string()
}

fn file(workspace: &str) -> PathBuf {
    data_dir().join("memory").join(format!("{}.md", key(workspace)))
}

pub fn get(workspace: &str) -> String {
    if workspace.trim().is_empty() {
        return String::new();
    }
    std::fs::read_to_string(file(workspace)).unwrap_or_default()
}

pub fn set(workspace: &str, text: &str) -> Result<(), String> {
    if workspace.trim().is_empty() {
        return Err("Pick a folder first.".into());
    }
    let t: String = text.trim().chars().take(MAX).collect();
    let f = file(workspace);
    if t.is_empty() {
        let _ = std::fs::remove_file(&f);
        return Ok(());
    }
    std::fs::create_dir_all(f.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(&f, format!("{t}\n")).map_err(|e| e.to_string())
}

/// Adds one line, skipping exact repeats.
pub fn add(workspace: &str, line: &str) -> Result<String, String> {
    let line = line.trim().trim_start_matches("- ").trim();
    if line.is_empty() {
        return Err("Nothing to remember.".into());
    }
    let cur = get(workspace);
    if cur.lines().any(|l| l.trim().trim_start_matches("- ").trim() == line) {
        return Ok(cur);
    }
    let next = if cur.trim().is_empty() { format!("- {line}") } else { format!("{}\n- {line}", cur.trim_end()) };
    set(workspace, &next)?;
    Ok(get(workspace))
}

/// The block that goes into a prompt, or nothing.
pub fn prompt_block(workspace: &str) -> String {
    let m = get(workspace);
    if m.trim().is_empty() {
        return String::new();
    }
    format!("=== PROJECT MEMORY (the user's notes for this folder; follow them) ===\n{}\n", m.trim())
}

#[cfg(test)]
mod tests {
    #[test]
    fn add_and_read() {
        let d = std::env::temp_dir().join(format!("drift-mem-{}", std::process::id()));
        std::env::set_var("DRIFT_DATA", &d);
        let ws = "/tmp/some/project";
        assert_eq!(super::get(ws), "");
        super::add(ws, "use pnpm").unwrap();
        super::add(ws, "- use pnpm").unwrap();
        super::add(ws, "API in /server").unwrap();
        assert_eq!(super::get(ws).trim(), "- use pnpm\n- API in /server");
        assert!(super::prompt_block(ws).contains("API in /server"));
        super::set(ws, "").unwrap();
        assert_eq!(super::get(ws), "");
        let _ = std::fs::remove_dir_all(d);
    }
}
