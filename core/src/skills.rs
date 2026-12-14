//! Skill library. Drift downloads the free ECC skill pack (github.com/affaan-m/everything-claude-code, MIT),
//! indexes every SKILL.md, sorts the skills into groups, and for each prompt picks the skill that fits best.
//! The pick costs one line in the prompt: the agent opens the skill file itself only when it is used.
use crate::abilities::frontmatter;
use crate::util::{data_dir, now_ms, read_json, write_json};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};

pub const ECC_ZIP: &str = "https://codeload.github.com/affaan-m/everything-claude-code/zip/refs/heads/main";
pub const ECC_REPO: &str = "https://github.com/affaan-m/everything-claude-code";

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Skill {
    pub name: String,
    pub desc: String,
    pub cat: String,
    pub file: String,
    pub source: String,
}

#[derive(Serialize, Deserialize, Default)]
pub struct Index {
    pub at: i64,
    pub skills: Vec<Skill>,
    #[serde(default)]
    pub disabled: Vec<String>,
}

/// Groups, checked in order; the first group whose words match the skill's name or description wins.
const CATS: &[(&str, &[&str])] = &[
    ("Mobile", &["android", "ios", "swift", "flutter", "dart", "react native", "expo", "kotlin multiplatform", "compose", "mobile", "xcode", "liquid-glass", "foundation-models"]),
    ("Frontend & UI", &["frontend", "react", "vue", "angular", "svelte", "css", "tailwind", "ui", "ux", "design", "a11y", "accessibility", "animation", "motion", "interface", "component", "slides", "landing", "web design", "next.js", "nextjs"]),
    ("Testing & QA", &["test", "tdd", "e2e", "qa", "regression", "verification", "playwright", "benchmark", "eval", "coverage"]),
    ("Security", &["security", "secure", "vulnerab", "auth", "hipaa", "phi", "compliance", "threat", "audit", "secret", "gdpr"]),
    ("DevOps & Cloud", &["docker", "kubernetes", "deploy", "ci", "cd", "pipeline", "infra", "terraform", "cloud", "aws", "gcp", "azure", "homelab", "network", "vpn", "dns", "observability", "canary", "release", "github-ops", "git"]),
    ("Data & ML", &["data", "sql", "postgres", "mysql", "clickhouse", "database", "migration", "ml", "machine learning", "training", "inference", "analytics", "etl", "scrap", "pandas"]),
    ("Backend & APIs", &["api", "backend", "server", "rest", "graphql", "django", "fastapi", "laravel", "spring", "express", "node", "bun", "microservice", "hexagonal", "architecture", "mcp-server", "endpoint"]),
    ("AI & Agents", &["agent", "llm", "prompt", "claude", "model", "rag", "harness", "autonomous", "loop", "council", "context", "token", "cost"]),
    ("Languages", &["golang", "go ", "rust", "python", "java", "kotlin", "c++", "cpp", "csharp", "c#", ".net", "dotnet", "typescript", "javascript", "php", "ruby", "fsharp", "scala", "elixir"]),
    ("Docs & Writing", &["doc", "writing", "article", "readme", "content", "blog", "copy", "brand", "voice", "tour", "onboarding", "i18n", "translation"]),
    ("Business & Ops", &["market", "sales", "investor", "finance", "billing", "customer", "email", "lead", "growth", "campaign", "ops", "procurement", "logistics", "legal", "contract", "trade"]),
];

pub fn category(name: &str, desc: &str) -> &'static str {
    let hit = |hay: &str, w: &str| hay.contains(&format!(" {w}"));
    let n = format!(" {} ", name.replace(['-', '_'], " ").to_lowercase());
    // Testing and security say what kind of skill it is, so they win anywhere in the name.
    for (cat, words) in CATS.iter().filter(|(c, _)| *c == "Testing & QA" || *c == "Security") {
        if words.iter().any(|w| hit(&n, w)) {
            return cat;
        }
    }
    // Then the first word of the name that belongs to a group.
    for word in n.split_whitespace() {
        let one = format!(" {word} ");
        if let Some((cat, _)) = CATS.iter().find(|(_, ws)| ws.iter().any(|w| hit(&one, w))) {
            return cat;
        }
    }
    let d = format!(" {} ", desc.to_lowercase());
    CATS.iter().find(|(_, ws)| ws.iter().any(|w| hit(&d, w))).map(|(c, _)| *c).unwrap_or("Other")
}

pub fn root() -> PathBuf {
    data_dir().join("skills")
}

fn index_file() -> PathBuf {
    root().join("index.json")
}

pub fn load() -> Index {
    read_json(&index_file()).unwrap_or_default()
}

fn save(ix: &Index) {
    let _ = write_json(&index_file(), ix);
}

/// Downloads the ECC pack and keeps only its skills folder and license.
pub async fn install() -> Result<Value, String> {
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(180)).build().map_err(|e| e.to_string())?;
    let bytes = client.get(ECC_ZIP).header("User-Agent", "Drift").send().await.map_err(|e| format!("Download failed: {e}"))?
        .error_for_status().map_err(|e| format!("Download failed: {e}"))?
        .bytes().await.map_err(|e| e.to_string())?;
    let dest = root().join("ecc");
    let tmp = root().join("ecc.tmp");
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let n = tokio::task::spawn_blocking({
        let tmp = tmp.clone();
        move || extract_skills(&bytes, &tmp)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = std::fs::remove_dir_all(&dest);
    std::fs::rename(&tmp, &dest).map_err(|e| e.to_string())?;
    let ix = reindex();
    Ok(json!({ "ok": true, "files": n, "skills": ix.skills.len() }))
}

fn extract_skills(bytes: &[u8], to: &Path) -> Result<usize, String> {
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
    let mut n = 0;
    for i in 0..z.len() {
        let mut f = z.by_index(i).map_err(|e| e.to_string())?;
        let Some(path) = f.enclosed_name() else { continue };
        // <repo>-main/skills/<name>/...  or  <repo>-main/LICENSE
        let rel: PathBuf = path.components().skip(1).collect();
        let s = rel.to_string_lossy().replace('\\', "/");
        let keep = s.starts_with("skills/") || s == "LICENSE";
        if !keep || f.is_dir() || f.size() > 2 * 1024 * 1024 {
            continue;
        }
        let out = to.join(&rel);
        if let Some(p) = out.parent() {
            std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        let mut buf = Vec::new();
        f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
        std::fs::write(out, buf).map_err(|e| e.to_string())?;
        n += 1;
    }
    Ok(n)
}

/// Reads every installed SKILL.md (ECC plus the user's own skills folder) into the index.
pub fn reindex() -> Index {
    let old = load();
    let mut skills = Vec::new();
    for (src, dir) in [("ECC", root().join("ecc/skills")), ("Mine", root().join("mine"))] {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let file = e.path().join("SKILL.md");
            let Ok(text) = std::fs::read_to_string(&file) else { continue };
            let (fm, body) = frontmatter(&text);
            let name = fm.get("name").and_then(|v| v.as_str()).map(String::from).unwrap_or_else(|| e.file_name().to_string_lossy().into());
            let desc: String = fm.get("description").and_then(|v| v.as_str()).map(String::from)
                .unwrap_or_else(|| body.lines().find(|l| !l.trim().is_empty() && !l.starts_with('#')).unwrap_or("").to_string())
                .chars().take(300).collect();
            let cat = category(&name, &desc).to_string();
            skills.push(Skill { name, desc, cat, file: file.to_string_lossy().into(), source: src.into() });
        }
    }
    skills.sort_by(|a, b| a.cat.cmp(&b.cat).then(a.name.cmp(&b.name)));
    let ix = Index { at: now_ms(), skills, disabled: old.disabled };
    save(&ix);
    ix
}

pub fn set_enabled(name: &str, on: bool) -> Index {
    let mut ix = load();
    ix.disabled.retain(|n| n != name);
    if !on {
        ix.disabled.push(name.to_string());
    }
    save(&ix);
    ix
}

pub fn library() -> Value {
    let ix = load();
    let mut cats: HashMap<String, usize> = HashMap::new();
    for s in &ix.skills {
        *cats.entry(s.cat.clone()).or_default() += 1;
    }
    let mut cl: Vec<(String, usize)> = cats.into_iter().collect();
    cl.sort_by(|a, b| b.1.cmp(&a.1));
    json!({
        "installed": !ix.skills.is_empty(), "at": ix.at, "repo": ECC_REPO,
        "categories": cl.into_iter().map(|(c, n)| json!({ "name": c, "count": n })).collect::<Vec<_>>(),
        "skills": ix.skills.iter().map(|s| json!({ "name": s.name, "desc": s.desc, "cat": s.cat, "source": s.source, "on": !ix.disabled.contains(&s.name) })).collect::<Vec<_>>(),
    })
}

// ---------------- picking ----------------
static WORD: Lazy<Regex> = Lazy::new(|| Regex::new(r"[a-z0-9+#.]{2,}").unwrap());
const STOP: &[&str] = &["the", "and", "for", "with", "that", "this", "from", "into", "use", "when", "you", "your", "are", "can", "how", "what", "make", "want", "need",
    "please", "app", "some", "all", "new", "add", "get", "one", "not", "but", "out", "about", "should", "would", "could", "also", "just", "like", "more", "best", "patterns", "including", "using", "help"];

fn words(s: &str) -> Vec<String> {
    WORD.find_iter(&s.to_lowercase()).map(|m| m.as_str().trim_matches('.').to_string()).filter(|w| w.len() > 1 && !STOP.contains(&w.as_str())).collect()
}

fn stem(w: &str) -> &str {
    for suf in ["ing", "ers", "es", "ed", "er", "s"] {
        if w.len() > suf.len() + 3 && w.ends_with(suf) {
            return &w[..w.len() - suf.len()];
        }
    }
    w
}

/// Best skills for one prompt, scored with BM25 over the skill names and descriptions.
/// Names count three times as much as descriptions. Returns at most `n`, above a floor.
pub fn pick(prompt: &str, n: usize) -> Vec<(Skill, f64)> {
    let ix = load();
    let docs: Vec<&Skill> = ix.skills.iter().filter(|s| !ix.disabled.contains(&s.name)).collect();
    if docs.is_empty() {
        return vec![];
    }
    let q: Vec<String> = {
        let mut v: Vec<String> = words(prompt).iter().map(|w| stem(w).to_string()).collect();
        v.sort();
        v.dedup();
        v
    };
    if q.is_empty() {
        return vec![];
    }
    let tf: Vec<HashMap<String, f64>> = docs
        .iter()
        .map(|s| {
            let mut m: HashMap<String, f64> = HashMap::new();
            for w in words(&s.name.replace('-', " ")) {
                *m.entry(stem(&w).to_string()).or_default() += 3.0;
            }
            for w in words(&s.desc) {
                *m.entry(stem(&w).to_string()).or_default() += 1.0;
            }
            m
        })
        .collect();
    let len: Vec<f64> = tf.iter().map(|m| m.values().sum()).collect();
    let avg = len.iter().sum::<f64>() / len.len() as f64;
    let n_docs = docs.len() as f64;
    let (k1, b) = (1.2, 0.75);
    let mut scored: Vec<(usize, f64)> = Vec::new();
    for (i, m) in tf.iter().enumerate() {
        let mut score = 0.0;
        let mut hits = 0;
        for w in &q {
            let Some(f) = m.get(w) else { continue };
            hits += 1;
            let df = tf.iter().filter(|x| x.contains_key(w)).count() as f64;
            let idf = ((n_docs - df + 0.5) / (df + 0.5) + 1.0).ln();
            score += idf * (f * (k1 + 1.0)) / (f + k1 * (1.0 - b + b * len[i] / avg));
        }
        if hits >= 2 || (hits == 1 && score > 4.0) {
            scored.push((i, score));
        }
    }
    scored.sort_by(|a, b| b.1.total_cmp(&a.1));
    // Only clear fits: a loosely matched skill pulls the model off course.
    scored.into_iter().take(n).filter(|(_, s)| *s >= 6.0).map(|(i, s)| (docs[i].clone(), s)).collect()
}

pub fn by_name(name: &str) -> Option<Skill> {
    load().skills.into_iter().find(|s| s.name == name)
}

/// The one line an agent gets for a picked skill.
pub fn prompt_line(s: &Skill) -> String {
    format!("=== SKILL: \"{}\" may fit this request ({}). If it does, read it and use what helps; if not, ignore it. Do not mention the skill in your reply. ===", s.name, s.file)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cats() {
        assert_eq!(category("api-design", "REST API design patterns"), "Backend & APIs");
        assert_eq!(category("android-clean-architecture", "x"), "Mobile");
        assert_eq!(category("django-tdd", "testing"), "Testing & QA");
    }
}
