//! Models and the reasoning levels each CLI really accepts for them.
use crate::config::Agent;
use crate::util::home;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const LEVELS: [&str; 9] = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
const STD: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];
const SIX: [&str; 6] = ["low", "medium", "high", "xhigh", "max", "ultra"];

fn m(id: &str, name: &str, desc: &str, efforts: &[&str], def: &str) -> Value {
    json!({ "id": id, "name": name, "desc": desc, "efforts": efforts, "def": def })
}

fn claude() -> Vec<Value> {
    vec![
        m("fable", "Fable", "Newest and most capable", &STD, ""),
        m("opus", "Opus", "Deep work, big refactors", &STD, ""),
        m("sonnet", "Sonnet", "Fast, strong everyday coding", &STD, ""),
        m("haiku", "Haiku", "Quickest, small tasks", &[], ""),
    ]
}

fn codex() -> Vec<Value> {
    vec![
        m("gpt-6.3-astra", "GPT-6.3-Astra", "Most capable", &["low", "medium", "high", "xhigh", "max", "ultra", "persistent"], "low"),
        m("gpt-6.2-sol", "GPT-6.2-Sol", "Fast, go-to for coding", &SIX, "low"),
        m("gpt-6.2-astra", "GPT-6.2-Astra", "Previous generation, complex work", &SIX, "low"),
        m("gpt-6-astra", "GPT-6-Astra", "Previous generation", &SIX, "low"),
        m("gpt-6.1-sol", "GPT-6.1-Sol", "Previous generation, everyday work", &SIX, "low"),
        m("gpt-6.1-terra", "GPT-6.1 Terra", "Visual understanding, computer use", &SIX, "low"),
        m("gpt-6-luna", "GPT-6-Luna", "Fast and cheap, easy tasks", &STD, "medium"),
        m("gpt-5.5", "GPT-5.5", "Legacy coding model", &["low", "medium", "high", "xhigh"], "medium"),
    ]
}

fn copilot() -> Vec<Value> {
    vec![
        m("auto", "Auto", "Copilot picks", &[], ""),
        m("claude-sonnet-5.5", "Claude Sonnet 5.5", "", &STD, ""),
        m("gpt-6.2-sol", "GPT-6.2-Sol", "", &STD, ""),
    ]
}

/// Codex keeps a fresh catalog in <CODEX_HOME>/models_cache.json.
fn codex_cache(home: &Path) -> Option<Vec<Value>> {
    let raw: Value = serde_json::from_str(&std::fs::read_to_string(home.join("models_cache.json")).ok()?).ok()?;
    let list = if raw.is_array() { raw.as_array()? } else { raw["models"].as_array()? };
    let out: Vec<Value> = list
        .iter()
        .filter(|x| x["slug"].is_string() && x["visibility"] != "hide")
        .map(|x| {
            let eff: Vec<String> = x["supported_reasoning_levels"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|e| e.as_str().map(String::from).or_else(|| e["effort"].as_str().map(String::from)))
                .filter(|e| LEVELS.contains(&e.as_str()))
                .collect();
            json!({
                "id": x["slug"], "name": x["display_name"].as_str().or(x["slug"].as_str()),
                "desc": x["description"].as_str().unwrap_or("").chars().take(80).collect::<String>(),
                "efforts": eff, "def": x["default_reasoning_level"].as_str().unwrap_or(""),
            })
        })
        .collect();
    (!out.is_empty()).then_some(out)
}

pub fn catalog(a: &Agent, profile: &Path) -> Value {
    match a.provider.as_str() {
        "claude" => json!({ "models": claude(), "efforts": STD, "live": false }),
        "copilot" => json!({ "models": copilot(), "efforts": STD, "live": false }),
        "codex" => {
            let h: PathBuf = if a.use_default_login { std::env::var("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|_| home().join(".codex")) } else { profile.to_path_buf() };
            match codex_cache(&h) {
                Some(l) => json!({ "models": l, "efforts": STD, "live": true }),
                None => json!({ "models": codex(), "efforts": STD, "live": false }),
            }
        }
        _ => json!({ "models": [], "efforts": [], "live": false }),
    }
}
