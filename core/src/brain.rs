//! The shared brain: a folder of markdown files every agent reads before it works and writes to after.
//!   project.md, decisions.md, tasks.md, notes.md, pages/*.md, activity/YYYY-MM-DD.md
use crate::util::{day_key, now_ms, short, stamp};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};

static MARKER_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?im)^[ \t]*BRAIN:(DECISION|NOTE|TASK|DONE|FACT|PAGE)\b[:\s]*(.+?)[ \t]*$").unwrap());
static LINK_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]").unwrap());
static MDLINK_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\]\(([^)\s]+\.md)\)").unwrap());
static BAD_NAME: Lazy<Regex> = Lazy::new(|| Regex::new(r#"[\\/:*?"<>|#^\[\]]+"#).unwrap());
static WS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
static TID: Lazy<Regex> = Lazy::new(|| Regex::new(r"\bT(\d+)\b").unwrap());

#[derive(Serialize, Clone)]
pub struct NoteFile {
    pub path: String,
    pub name: String,
    pub folder: String,
    pub size: u64,
    pub mtime: i64,
}

pub struct Brain {
    pub dir: PathBuf,
}

pub fn clean_title(t: &str) -> String {
    let c = BAD_NAME.replace_all(t, " ");
    WS.replace_all(&c, " ").trim().chars().take(80).collect()
}

impl Brain {
    pub fn new(dir: &str) -> Brain {
        let b = Brain { dir: PathBuf::from(dir) };
        b.seed();
        b
    }

    pub fn set_dir(&mut self, dir: &str) {
        self.dir = PathBuf::from(dir);
        self.seed();
    }

    fn seed(&self) {
        let _ = std::fs::create_dir_all(self.dir.join("activity"));
        let seed = [
            ("README.md", "# Drift brain\n\nShared memory for all agents. Edit project.md to tell every AI about your project.\n\n- [[project]]\n- [[decisions]]\n- [[tasks]]\n- [[notes]]\n"),
            ("project.md", "# Project\n\nWrite facts, goals and rules here. Every agent reads this before each turn.\n"),
            ("decisions.md", "# Decisions\n\nBinding unless the user changes them.\n\n"),
            ("tasks.md", "# Tasks\n\n"),
            ("notes.md", "# Notes\n\n"),
        ];
        for (name, body) in seed {
            let f = self.dir.join(name);
            if !f.exists() {
                let _ = std::fs::write(f, body);
            }
        }
    }

    pub fn file(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    pub fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.file(name)).unwrap_or_default()
    }

    /// Any .md path inside the brain folder, sub folders allowed.
    pub fn safe_name(name: &str) -> Result<String, String> {
        let n = name.replace('\\', "/");
        let n = n.trim_start_matches('/').to_string();
        if !n.to_lowercase().ends_with(".md") || n.split('/').any(|p| p == ".." || p.is_empty() || p.starts_with('.')) {
            return Err("bad brain file name".into());
        }
        Ok(n)
    }

    pub fn write(&self, name: &str, text: &str) -> Result<(), String> {
        let n = Self::safe_name(name)?;
        let f = self.file(&n);
        if let Some(p) = f.parent() {
            let _ = std::fs::create_dir_all(p);
        }
        std::fs::write(f, text).map_err(|e| e.to_string())
    }

    pub fn append(&self, name: &str, line: &str) {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(self.file(name)) {
            let _ = if line.ends_with('\n') { write!(f, "{line}") } else { writeln!(f, "{line}") };
        }
    }

    /// Every note in the vault, newest first.
    pub fn list(&self) -> Vec<NoteFile> {
        let mut out = Vec::new();
        self.walk(&self.dir, "", 0, &mut out);
        out.sort_by(|a, b| b.mtime.cmp(&a.mtime));
        out
    }

    fn walk(&self, base: &Path, rel: &str, depth: usize, out: &mut Vec<NoteFile>) {
        let Ok(rd) = std::fs::read_dir(base.join(rel)) else { return };
        for e in rd.flatten() {
            if out.len() >= 800 {
                return;
            }
            let name = e.file_name().to_string_lossy().to_string();
            let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            let Ok(md) = std::fs::metadata(e.path()) else { continue };
            if md.is_dir() {
                if !name.starts_with('.') && !["node_modules", ".trash"].contains(&name.as_str()) && depth < 5 {
                    self.walk(base, &r, depth + 1, out);
                }
            } else if name.to_lowercase().ends_with(".md") {
                let mtime = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0);
                out.push(NoteFile { path: r, name: name[..name.len() - 3].to_string(), folder: rel.to_string(), size: md.len(), mtime });
            }
        }
    }

    /// Notes, [[links]] between them, missing notes they point at, and which agents wrote where.
    pub fn graph(&self, agent_names: &[String]) -> Value {
        let files = self.list();
        let mut by_name: HashMap<String, String> = HashMap::new();
        for f in &files {
            let k = f.name.to_lowercase();
            if !by_name.contains_key(&k) || f.folder.is_empty() {
                by_name.insert(k, f.path.clone());
            }
            by_name.insert(f.path.to_lowercase().trim_end_matches(".md").to_string(), f.path.clone());
        }
        let mut nodes: Vec<Value> = files.iter().map(|f| json!({"id": f.path, "name": f.name, "folder": f.folder, "size": f.size, "mtime": f.mtime, "type": "note"})).collect();
        let mut links = Vec::new();
        let mut ghosts: Vec<Value> = Vec::new();
        let mut ghost_ids = HashSet::new();
        let mut seen = HashSet::new();
        let mut mentions = Vec::new();
        for f in &files {
            if f.size > 1024 * 1024 {
                continue;
            }
            let text = self.read(&f.path);
            let mut targets: Vec<String> = LINK_RE.captures_iter(&text).map(|c| c[1].to_string()).collect();
            for c in MDLINK_RE.captures_iter(&text) {
                if !c[1].starts_with("http") {
                    targets.push(c[1].replace("%20", " "));
                }
            }
            for target in targets {
                let t = target.trim().trim_end_matches(".md").trim_start_matches("./").to_string();
                if t.is_empty() {
                    continue;
                }
                let joined = if f.folder.is_empty() { t.clone() } else { format!("{}/{}", f.folder, t) };
                let to = by_name.get(&t.to_lowercase()).or_else(|| by_name.get(&joined.to_lowercase())).cloned().unwrap_or_else(|| {
                    let g = format!("ghost:{}", t.to_lowercase());
                    if ghost_ids.insert(g.clone()) {
                        ghosts.push(json!({"id": g, "name": t.rsplit('/').next().unwrap_or(&t), "folder": "", "type": "ghost"}));
                    }
                    g
                });
                let key = format!("{}>{}", f.path, to);
                if to != f.path && seen.insert(key) {
                    links.push(json!({"source": f.path, "target": to}));
                }
            }
            for a in agent_names {
                if text.contains(&format!("**{a}**")) || text.contains(&format!("({a})")) {
                    mentions.push(json!({"agent": a, "note": f.path}));
                }
            }
        }
        nodes.extend(ghosts);
        json!({ "nodes": nodes, "links": links, "mentions": mentions })
    }

    pub fn add_page(&self, title: &str, text: &str, by: &str) -> Option<String> {
        let clean = clean_title(title);
        if clean.is_empty() {
            return None;
        }
        let f = format!("pages/{clean}.md");
        if !self.file(&f).exists() {
            let _ = self.write(&f, &format!("# {}\n\nPart of [[project]].\n\n", title.trim()));
        }
        self.append(&f, &format!("- {text}  _({by}, {})_", stamp()));
        Some(f)
    }

    pub fn log(&self, agent: &str, text: &str) {
        let day = day_key(now_ms());
        let f = format!("activity/{day}.md");
        if !self.file(&f).exists() {
            let _ = std::fs::write(self.file(&f), format!("# Activity {day}\n\nDaily log for [[tasks]], [[decisions]] and [[notes]].\n\n"));
        }
        let clean: String = WS.replace_all(text, " ").trim().chars().take(300).collect();
        self.append(&f, &format!("- {} **{agent}** {clean}", &stamp()[11..]));
    }

    pub fn recent_activity(&self, n: usize) -> Vec<String> {
        let mut files: Vec<String> = std::fs::read_dir(self.file("activity"))
            .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|f| f.ends_with(".md")).collect())
            .unwrap_or_default();
        files.sort();
        let mut lines: Vec<String> = Vec::new();
        for f in files.iter().rev() {
            if lines.len() >= n {
                break;
            }
            let body = std::fs::read_to_string(self.file(&format!("activity/{f}"))).unwrap_or_default();
            let tag = f.trim_end_matches(".md");
            let day: Vec<&str> = body.lines().filter(|l| l.starts_with("- ")).collect();
            for l in day.iter().rev() {
                if lines.len() >= n {
                    break;
                }
                lines.insert(0, format!("{tag} {}", &l[2..]));
            }
        }
        lines
    }

    pub fn open_tasks(&self) -> Vec<String> {
        self.read("tasks.md").lines().filter(|l| l.starts_with("- [ ]")).map(String::from).collect()
    }

    pub fn last_lines(&self, name: &str, n: usize) -> Vec<String> {
        let all: Vec<String> = self.read(name).lines().filter(|l| l.starts_with("- ")).map(String::from).collect();
        all[all.len().saturating_sub(n)..].to_vec()
    }

    fn next_task_id(&self) -> String {
        let max = TID.captures_iter(&self.read("tasks.md")).filter_map(|c| c[1].parse::<u64>().ok()).max().unwrap_or(0);
        format!("T{}", max + 1)
    }

    pub fn add_task(&self, text: &str, by: &str) -> String {
        let id = self.next_task_id();
        self.append("tasks.md", &format!("- [ ] {id} {text}  _(by {by}, {})_", stamp()));
        id
    }

    pub fn complete_task(&self, r: &str, by: &str) -> bool {
        let text = self.read("tasks.md");
        let mut lines: Vec<String> = text.split('\n').map(String::from).collect();
        let id = TID.find(r).map(|m| m.as_str().to_string());
        let needle = r.to_lowercase();
        for l in lines.iter_mut() {
            if !l.starts_with("- [ ]") {
                continue;
            }
            let ok = match &id {
                Some(id) => Regex::new(&format!(r"\b{id}\b")).map(|re| re.is_match(l)).unwrap_or(false),
                None => l.to_lowercase().contains(&needle),
            };
            if ok {
                *l = format!("{}  _(done by {by})_", l.replacen("- [ ]", "- [x]", 1));
                let _ = std::fs::write(self.file("tasks.md"), lines.join("\n"));
                return true;
            }
        }
        false
    }

    /// Pull BRAIN:* lines out of an answer, apply them, and return the cleaned text.
    pub fn apply_markers(&self, text: &str, agent: &str) -> (String, Vec<Value>) {
        let mut applied = Vec::new();
        let cleaned = MARKER_RE.replace_all(text, |c: &regex::Captures| {
            let kind = c[1].to_uppercase();
            let mut body = c[2].to_string();
            match kind.as_str() {
                "DECISION" => self.append("decisions.md", &format!("- [{}] ({agent}) {body}", stamp())),
                "NOTE" => self.append("notes.md", &format!("- [{}] ({agent}) {body}", stamp())),
                "FACT" => self.append("project.md", &format!("- {body}  _({agent})_")),
                "TASK" => body = format!("{} {body}", self.add_task(&body, agent)),
                "DONE" => {
                    self.complete_task(&body, agent);
                }
                "PAGE" => {
                    static SPLIT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)^(.+?)\s*(?:\||::| - )\s*(.+)$").unwrap());
                    if let Some(m) = SPLIT.captures(&body.clone()) {
                        if let Some(f) = self.add_page(&m[1], &m[2], agent) {
                            body = format!("[[{}]] {}", f.trim_start_matches("pages/").trim_end_matches(".md"), &m[2]);
                        }
                    }
                }
                _ => {}
            }
            self.log(agent, &format!("{}: {body}", kind.to_lowercase()));
            applied.push(json!({"kind": kind, "text": body}));
            String::new()
        });
        static GAPS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\n{3,}").unwrap());
        (GAPS.replace_all(&cleaned, "\n\n").trim().to_string(), applied)
    }

    /// The context block an agent gets in front of its prompt.
    /// `compact` (token saver) keeps the rules and the live view but drops the long lists;
    /// the agent can still read the files in the folder when it needs them.
    pub fn context(&self, agent_name: &str, provider: &str, others: &[Value], compact: bool) -> String {
        let project: String = self.read("project.md").trim().chars().take(if compact { 2000 } else { 6000 }).collect();
        let live = if others.is_empty() {
            "- (no other agent is working right now)".to_string()
        } else {
            others
                .iter()
                .map(|o| {
                    let touched = o["touched"].as_array().map(|a| a.iter().rev().take(8).filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
                    format!(
                        "- {} ({}) is WORKING in {} on: \"{}\"{}",
                        o["name"].as_str().unwrap_or("?"),
                        o["provider"].as_str().unwrap_or("?"),
                        o["workspace"].as_str().unwrap_or("?"),
                        o["task"].as_str().unwrap_or(""),
                        if touched.is_empty() { String::new() } else { format!("; files touched: {touched}") }
                    )
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        let or_none = |v: Vec<String>, none: &str| if v.is_empty() { none.to_string() } else { v.join("\n") };
        let mut out = vec![
            "=== DRIFT SHARED BRAIN ===".to_string(),
            format!("You are \"{agent_name}\" ({provider}), one of several AI agents working for the same user through the Drift app."),
            "Rules: treat Decisions as binding; do not edit files another agent is working on right now (see LIVE); say so plainly if you see a conflict with earlier work.".into(),
            format!("Full brain folder (markdown, read it if you need more): {}", self.dir.display()),
            String::new(),
            "--- PROJECT ---".into(),
            if project.is_empty() { "(empty)".into() } else { project },
            String::new(),
            "--- DECISIONS (latest) ---".into(),
            or_none(self.last_lines("decisions.md", if compact { 10 } else { 30 }), "(none yet)"),
            String::new(),
            "--- OPEN TASKS ---".into(),
            or_none(self.open_tasks().into_iter().take(if compact { 10 } else { 30 }).collect(), "(none)"),
            String::new(),
            "--- LIVE: OTHER AGENTS RIGHT NOW ---".into(),
            live,
        ];
        if !compact {
            let pages: Vec<String> = self.list().into_iter().filter(|f| !f.folder.starts_with("activity")).take(60).map(|f| f.path.trim_end_matches(".md").to_string()).collect();
            out.extend([
                String::new(),
                "--- NOTES FROM OTHER AGENTS ---".into(),
                or_none(self.last_lines("notes.md", 15), "(none)"),
                String::new(),
                "--- RECENT ACTIVITY ---".into(),
                or_none(self.recent_activity(25), "(none)"),
                String::new(),
                "--- NOTES IN THE BRAIN ---".into(),
                if pages.is_empty() { "(none)".into() } else { pages.join(", ") },
            ]);
        }
        out.extend([
            String::new(),
            "--- WRITING TO THE BRAIN ---".into(),
            "At the very end of your reply, add plain lines (not in code blocks) only for what other agents must know:".into(),
            "BRAIN:DECISION <choice> | BRAIN:TASK <todo> | BRAIN:DONE <id like T4> | BRAIN:NOTE <info> | BRAIN:FACT <lasting fact> | BRAIN:PAGE <Title> | <knowledge>".into(),
            "Link ideas with [[Page title]]. Skip these lines if nothing new.".into(),
            "=== END BRAIN ===".into(),
        ]);
        out.join("\n")
    }

    pub fn new_note(&self, title: &str) -> Result<String, String> {
        let clean = clean_title(title);
        if clean.is_empty() {
            return Err("Give the note a name.".into());
        }
        let name = format!("pages/{clean}.md");
        if !self.file(&name).exists() {
            self.write(&name, &format!("# {clean}\n\nRelated: [[project]]\n\n"))?;
        }
        Ok(name)
    }

    pub fn summary(&self) -> Value {
        json!({
            "dir": self.dir.to_string_lossy(),
            "tasks": self.read("tasks.md").lines().filter(|l| l.starts_with("- [ ]") || l.starts_with("- [x]")).collect::<Vec<_>>(),
            "decisions": self.last_lines("decisions.md", 60),
            "notes": self.last_lines("notes.md", 60),
            "activity": self.recent_activity(120),
        })
    }
}

pub fn short_title(goal: &str, n: usize) -> String {
    short(&WS.replace_all(goal, " "), n)
}
