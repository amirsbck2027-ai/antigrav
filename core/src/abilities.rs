//! Makes every account work like the real app: same skills, slash commands, subagents, plugins,
//! MCP servers and memory files the user set up for that CLI. Extra accounts get the shared parts
//! of the main install linked into their own folder before each run. Sign-in files are never shared.
use crate::config::Agent;
use crate::util::{exists, home};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

pub struct Roots {
    pub main: PathBuf,
    pub own: PathBuf,
    pub main_json: Option<PathBuf>,
    pub own_json: Option<PathBuf>,
    pub main_home: Option<PathBuf>,
    pub own_home: Option<PathBuf>,
}

pub fn roots(a: &Agent, profile: &Path) -> Option<Roots> {
    let h = home();
    match a.provider.as_str() {
        "claude" => {
            let env_dir = std::env::var("CLAUDE_CONFIG_DIR").ok();
            let main = env_dir.clone().map(PathBuf::from).unwrap_or_else(|| h.join(".claude"));
            let own = if a.use_default_login { main.clone() } else { profile.to_path_buf() };
            let main_json = if env_dir.is_some() { main.join(".claude.json") } else { h.join(".claude.json") };
            let own_json = if a.use_default_login { main_json.clone() } else { profile.join(".claude.json") };
            Some(Roots { main, own, main_json: Some(main_json), own_json: Some(own_json), main_home: None, own_home: None })
        }
        "codex" => {
            let main = std::env::var("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|_| h.join(".codex"));
            let own = if a.use_default_login { main.clone() } else { profile.to_path_buf() };
            Some(Roots { main, own, main_json: None, own_json: None, main_home: None, own_home: None })
        }
        "antigravity" | "gemini" => {
            let main = h.join(".gemini");
            let own = if a.use_default_login { main.clone() } else { profile.join(".gemini") };
            let own_home = if a.use_default_login { h.clone() } else { profile.to_path_buf() };
            Some(Roots { main, own, main_json: None, own_json: None, main_home: Some(h), own_home: Some(own_home) })
        }
        _ => None,
    }
}

fn share_spec(p: &str) -> (&'static [&'static str], &'static [&'static str]) {
    match p {
        "claude" => (&["skills", "commands", "agents", "plugins", "output-styles"], &["CLAUDE.md", "settings.json"]),
        "codex" => (&["skills", "prompts", "rules"], &["AGENTS.md"]),
        "antigravity" => (&["antigravity/skills", "antigravity/global_workflows", "skills"], &["GEMINI.md", "antigravity/mcp_config.json", "settings.json"]),
        "gemini" => (&["extensions", "commands", "skills"], &["GEMINI.md", "settings.json"]),
        _ => (&[], &[]),
    }
}

pub fn link_dir(src: &Path, dst: &Path) -> bool {
    if !src.exists() || exists(dst) {
        return false;
    }
    if let Some(p) = dst.parent() {
        let _ = std::fs::create_dir_all(p);
    }
    #[cfg(windows)]
    {
        // A directory junction needs no admin rights.
        let ok = crate::util::std_command("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(dst)
            .arg(src)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        return ok;
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(src, dst).is_ok()
    }
}

fn mtime(p: &Path) -> Option<f64> {
    p.metadata().ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as f64)
}

/// Copies a small file when the account has none, or when its copy came from us and the main one changed.
fn copy_file(src: &Path, dst: &Path, stamps: &mut Map<String, Value>, key: &str) -> bool {
    let Ok(st) = src.metadata() else { return false };
    if !st.is_file() || st.len() > 512 * 1024 {
        return false;
    }
    let src_m = mtime(src).unwrap_or(0.0);
    if exists(dst) {
        let dm = mtime(dst).unwrap_or(0.0);
        match stamps.get(key) {
            None => return false,
            Some(o) => {
                if (dm - o["dst"].as_f64().unwrap_or(0.0)).abs() > 2000.0 || o["src"].as_f64() == Some(src_m) {
                    return false;
                }
            }
        }
    }
    if let Some(p) = dst.parent() {
        let _ = std::fs::create_dir_all(p);
    }
    if std::fs::copy(src, dst).is_err() {
        return false;
    }
    stamps.insert(key.into(), json!({ "src": src_m, "dst": mtime(dst).unwrap_or(0.0) }));
    true
}

fn merge_claude_mcp(main: &Path, own: &Path) -> bool {
    let (Ok(a), Ok(b)) = (std::fs::read_to_string(main), std::fs::read_to_string(own)) else { return false };
    let (Ok(a), Ok(mut b)) = (serde_json::from_str::<Value>(&a), serde_json::from_str::<Value>(&b)) else { return false };
    let have = b["mcpServers"].as_object().cloned().unwrap_or_default();
    let add: Vec<(String, Value)> = a["mcpServers"].as_object().into_iter().flatten().filter(|(k, _)| !have.contains_key(*k)).map(|(k, v)| (k.clone(), v.clone())).collect();
    if add.is_empty() {
        return false;
    }
    let mut m = have;
    m.extend(add);
    b["mcpServers"] = Value::Object(m);
    std::fs::write(own, serde_json::to_string_pretty(&b).unwrap_or_default()).is_ok()
}

fn merge_codex_toml(main: &Path, own: &Path) -> bool {
    let Ok(m) = std::fs::read_to_string(main) else { return false };
    if !own.exists() {
        if let Some(p) = own.parent() {
            let _ = std::fs::create_dir_all(p);
        }
        return std::fs::copy(main, own).is_ok();
    }
    let o = std::fs::read_to_string(own).unwrap_or_default();
    static H: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*\[([^\]]+)\]\s*$").unwrap());
    let mut blocks: Vec<(String, Vec<String>)> = Vec::new();
    let mut cur: Option<usize> = None;
    for line in m.lines() {
        if let Some(h) = H.captures(line) {
            let name = h[1].trim().to_string();
            cur = if name.starts_with("mcp_servers.") {
                blocks.push((name, vec![line.to_string()]));
                Some(blocks.len() - 1)
            } else {
                None
            };
        } else if let Some(i) = cur {
            blocks[i].1.push(line.to_string());
        }
    }
    let missing: Vec<String> = blocks.iter().filter(|(n, _)| !o.contains(&format!("[{n}]"))).map(|(_, l)| l.join("\n").trim_end().to_string()).collect();
    if missing.is_empty() {
        return false;
    }
    use std::io::Write;
    std::fs::OpenOptions::new().append(true).open(own).and_then(|mut f| write!(f, "\n{}\n", missing.join("\n\n"))).is_ok()
}

/// Run before each turn and before sign-in. Cheap when nothing changed.
pub fn sync_shared(a: &Agent, profile: &Path) -> Vec<String> {
    let mut done = Vec::new();
    if a.use_default_login || !a.share_setup {
        return done;
    }
    let Some(r) = roots(a, profile) else { return done };
    let (dirs, files) = share_spec(&a.provider);
    let stamp_file = profile.join(".drift-share.json");
    let mut stamps: Map<String, Value> = std::fs::read_to_string(&stamp_file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    for d in dirs {
        if link_dir(&r.main.join(d), &r.own.join(d)) {
            done.push(d.to_string());
        }
    }
    for f in files {
        if copy_file(&r.main.join(f), &r.own.join(f), &mut stamps, f) {
            done.push(f.to_string());
        }
    }
    if let (Some(mj), Some(oj)) = (&r.main_json, &r.own_json) {
        if merge_claude_mcp(mj, oj) {
            done.push("mcpServers".into());
        }
    }
    if a.provider == "codex" && merge_codex_toml(&r.main.join("config.toml"), &r.own.join("config.toml")) {
        done.push("config.toml".into());
    }
    if let (Some(mh), Some(oh)) = (&r.main_home, &r.own_home) {
        if copy_file(&mh.join(".gitconfig"), &oh.join(".gitconfig"), &mut stamps, ".gitconfig") {
            done.push(".gitconfig".into());
        }
        if link_dir(&mh.join(".agents/skills"), &oh.join(".agents/skills")) {
            done.push(".agents/skills".into());
        }
    }
    let _ = std::fs::write(stamp_file, Value::Object(stamps).to_string());
    done
}

// ---------------- scanning ----------------
pub fn frontmatter(text: &str) -> (Map<String, Value>, String) {
    static FM: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)^---\r?\n(.*?)\r?\n---").unwrap());
    static KV: Lazy<Regex> = Lazy::new(|| Regex::new(r"^([\w-]+):\s*(.*)$").unwrap());
    let mut out = Map::new();
    if let Some(m) = FM.captures(text) {
        for line in m[1].lines() {
            if let Some(kv) = KV.captures(line) {
                out.insert(kv[1].to_string(), json!(kv[2].trim().trim_matches(|c| c == '"' || c == '\'').trim()));
            }
        }
        let body = text[m.get(0).unwrap().end()..].trim().to_string();
        return (out, body);
    }
    (out, text.trim().to_string())
}

fn first_line(body: &str) -> String {
    body.lines().find(|l| !l.trim().is_empty() && !l.starts_with('#')).or(body.lines().next()).unwrap_or("").trim().chars().take(160).collect()
}

fn read_safe(f: &Path, max: u64) -> Option<String> {
    let st = f.metadata().ok()?;
    if !st.is_file() || st.len() > max {
        return None;
    }
    std::fs::read_to_string(f).ok()
}

fn desc_of(fm: &Map<String, Value>, body: &str) -> String {
    fm.get("description").and_then(|v| v.as_str()).map(String::from).unwrap_or_else(|| first_line(body)).chars().take(200).collect()
}

fn scan_skills(dir: &Path, source: &str, prefix: &str) -> Vec<Value> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir(dir) else { return out };
    for e in rd.flatten() {
        let p = e.path();
        if !p.is_dir() {
            continue;
        }
        let file = p.join("SKILL.md");
        let Some(text) = read_safe(&file, 64 * 1024) else { continue };
        let (fm, body) = frontmatter(&text);
        let name = fm.get("name").and_then(|v| v.as_str()).map(String::from).unwrap_or_else(|| e.file_name().to_string_lossy().into());
        out.push(json!({ "kind": "skill", "name": format!("{prefix}{name}"), "desc": desc_of(&fm, &body), "source": source, "file": file }));
    }
    out
}

fn scan_commands(dir: &Path, source: &str, kind: &str, prefix: &str, depth: usize) -> Vec<Value> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir(dir) else { return out };
    for e in rd.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if p.is_dir() && depth < 2 && !name.ends_with(".md") {
            out.extend(scan_commands(&p, source, kind, &format!("{prefix}{name}:"), depth + 1));
        } else if name.ends_with(".md") {
            let Some(text) = read_safe(&p, 64 * 1024) else { continue };
            let (fm, body) = frontmatter(&text);
            out.push(json!({ "kind": kind, "name": format!("{prefix}{}", name.trim_end_matches(".md")), "desc": desc_of(&fm, &body), "source": source, "file": p,
                "args": fm.get("argument-hint").and_then(|v| v.as_str()).unwrap_or("") }));
        }
    }
    out
}

fn mcp_from_json(file: &Path, source: &str, key: &str) -> Vec<Value> {
    let Some(t) = read_safe(file, 4 * 1024 * 1024) else { return vec![] };
    let Ok(j) = serde_json::from_str::<Value>(&t) else { return vec![] };
    j[key].as_object().into_iter().flatten().map(|(n, v)| {
        let d = v["url"].as_str().or(v["command"].as_str()).or(v["type"].as_str()).unwrap_or("");
        json!({ "kind": "mcp", "name": n, "desc": d, "source": source })
    }).collect()
}

fn mcp_from_toml(file: &Path, source: &str) -> Vec<Value> {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?m)^\s*\[mcp_servers\."?([^\]."]+)"?\s*\]"#).unwrap());
    let Some(t) = read_safe(file, 1024 * 1024) else { return vec![] };
    let mut seen = HashSet::new();
    RE.captures_iter(&t).filter(|c| seen.insert(c[1].to_string())).map(|c| json!({ "kind": "mcp", "name": &c[1], "desc": "", "source": source })).collect()
}

fn claude_plugins(dir: &Path) -> Vec<Value> {
    let mut out = Vec::new();
    let Some(t) = read_safe(&dir.join("plugins/installed_plugins.json"), 2 * 1024 * 1024) else { return out };
    let Ok(j) = serde_json::from_str::<Value>(&t) else { return out };
    let map = if j["plugins"].is_object() { &j["plugins"] } else { &j };
    for (key, val) in map.as_object().into_iter().flatten() {
        let entry = if val.is_array() { &val[0] } else { val };
        let name = key.split('@').next().unwrap_or(key);
        out.push(json!({ "kind": "plugin", "name": name, "desc": key, "source": "plugin" }));
        if let Some(at) = entry["installPath"].as_str().or(entry["path"].as_str()) {
            let at = Path::new(at);
            if at.exists() {
                let src = format!("plugin {name}");
                out.extend(scan_skills(&at.join("skills"), &src, &format!("{name}:")));
                out.extend(scan_commands(&at.join("commands"), &src, "command", &format!("{name}:"), 0));
                out.extend(scan_commands(&at.join("agents"), &src, "agent", &format!("{name}:"), 0));
            }
        }
    }
    out
}

fn memory(list: &[PathBuf]) -> Vec<Value> {
    list.iter().filter(|f| f.exists()).map(|f| json!({ "kind": "memory", "name": f.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(), "desc": f, "source": "memory" })).collect()
}

/// Everything this account can use, from its own folder, the shared main install and the project.
pub fn scan(a: &Agent, profile: &Path, workspace: &str) -> Value {
    let Some(r) = roots(a, profile) else { return json!({ "items": [] }) };
    let share = !a.use_default_login && a.share_setup;
    let mut dirs = vec![r.own.clone()];
    if share && r.main != r.own {
        dirs.push(r.main.clone());
    }
    let ws = Some(Path::new(workspace)).filter(|p| !workspace.is_empty() && p.exists());
    let mut items: Vec<Value> = Vec::new();
    let h = home();
    match a.provider.as_str() {
        "claude" => {
            for d in &dirs {
                items.extend(scan_skills(&d.join("skills"), "personal", ""));
                items.extend(scan_commands(&d.join("commands"), "personal", "command", "", 0));
                items.extend(scan_commands(&d.join("agents"), "personal", "agent", "", 0));
                items.extend(claude_plugins(d));
            }
            if let Some(oj) = &r.own_json { items.extend(mcp_from_json(oj, "personal", "mcpServers")); }
            if share { if let Some(mj) = &r.main_json { items.extend(mcp_from_json(mj, "personal", "mcpServers")); } }
            if let Some(ws) = ws {
                items.extend(scan_skills(&ws.join(".claude/skills"), "project", ""));
                items.extend(scan_commands(&ws.join(".claude/commands"), "project", "command", "", 0));
                items.extend(scan_commands(&ws.join(".claude/agents"), "project", "agent", "", 0));
                items.extend(mcp_from_json(&ws.join(".mcp.json"), "project", "mcpServers"));
            }
            let mut mem = vec![r.own.join("CLAUDE.md")];
            if let Some(ws) = ws { mem.push(ws.join("CLAUDE.md")); mem.push(ws.join(".claude/CLAUDE.md")); }
            items.extend(memory(&mem));
        }
        "codex" => {
            for d in &dirs {
                items.extend(scan_skills(&d.join("skills"), "personal", ""));
                items.extend(scan_commands(&d.join("prompts"), "personal", "command", "", 0));
                items.extend(mcp_from_toml(&d.join("config.toml"), "personal"));
            }
            items.extend(scan_skills(&h.join(".agents/skills"), "personal", ""));
            if let Some(ws) = ws {
                items.extend(scan_skills(&ws.join(".codex/skills"), "project", ""));
                items.extend(scan_skills(&ws.join(".agents/skills"), "project", ""));
            }
            let mut mem = vec![r.own.join("AGENTS.md")];
            if let Some(ws) = ws { mem.push(ws.join("AGENTS.md")); }
            items.extend(memory(&mem));
        }
        _ => {
            for d in &dirs {
                items.extend(scan_skills(&d.join("antigravity/skills"), "personal", ""));
                items.extend(scan_skills(&d.join("skills"), "personal", ""));
                items.extend(scan_commands(&d.join("antigravity/global_workflows"), "personal", "workflow", "", 0));
                items.extend(scan_commands(&d.join("commands"), "personal", "command", "", 0));
                items.extend(mcp_from_json(&d.join("antigravity/mcp_config.json"), "personal", "mcpServers"));
                items.extend(mcp_from_json(&d.join("settings.json"), "personal", "mcpServers"));
            }
            items.extend(scan_skills(&h.join(".agents/skills"), "personal", ""));
            if let Some(ws) = ws {
                for base in [".agent", ".agents", ".gemini"] {
                    items.extend(scan_skills(&ws.join(base).join("skills"), "project", ""));
                    items.extend(scan_commands(&ws.join(base).join("workflows"), "project", "workflow", "", 0));
                }
            }
            let mut mem = vec![r.own.join("GEMINI.md")];
            if let Some(ws) = ws { mem.push(ws.join("GEMINI.md")); mem.push(ws.join("AGENTS.md")); }
            items.extend(memory(&mem));
        }
    }
    let mut seen = HashSet::new();
    items.retain(|it| seen.insert(format!("{}:{}", it["kind"].as_str().unwrap_or(""), it["name"].as_str().unwrap_or(""))));
    json!({ "items": items, "shared": share })
}

/// "/name args" into a prompt that works headless for every CLI.
pub fn expand_slash(a: &Agent, text: &str, items: &[Value]) -> Option<(String, String)> {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)^/([\w:.-]+)(?:\s+(.*))?$").unwrap());
    let c = RE.captures(text.trim())?;
    let name = c[1].to_string();
    let args = c.get(2).map(|m| m.as_str().trim().to_string()).unwrap_or_default();
    let ok = |x: &&Value| ["command", "workflow", "skill", "agent"].contains(&x["kind"].as_str().unwrap_or(""));
    let it = items.iter().filter(ok).find(|x| x["name"] == name.as_str())
        .or_else(|| items.iter().filter(ok).find(|x| x["name"].as_str().and_then(|n| n.rsplit(':').next()) == Some(name.as_str())))?;
    let iname = it["name"].as_str().unwrap_or("").to_string();
    let label = format!("/{iname}");
    let tail = if args.is_empty() { String::new() } else { format!("\n\n{args}") };
    match it["kind"].as_str() {
        Some("skill") => {
            let r = if a.provider == "codex" { format!("${iname}") } else { format!("the \"{iname}\" skill") };
            Some((format!("Use {r} for this.{tail}"), label))
        }
        Some("agent") => Some((format!("Use the \"{iname}\" subagent for this.{tail}"), label)),
        _ => {
            let body = frontmatter(&read_safe(Path::new(it["file"].as_str().unwrap_or("")), 256 * 1024).unwrap_or_default()).1;
            let parts: Vec<&str> = args.split_whitespace().collect();
            static NUM: Lazy<Regex> = Lazy::new(|| Regex::new(r"\$(\d)").unwrap());
            let mut out = body.replace("$ARGUMENTS", &args);
            out = NUM.replace_all(&out, |c: &regex::Captures| parts.get(c[1].parse::<usize>().unwrap_or(1).saturating_sub(1)).copied().unwrap_or("").to_string()).to_string();
            if !args.is_empty() && !body.contains("$ARGUMENTS") && !NUM.is_match(&body) {
                out.push_str(&tail);
            }
            Some((out, label))
        }
    }
}
