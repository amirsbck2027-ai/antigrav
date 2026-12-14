//! App config: accounts, settings and folders. Saved as config.json in the data folder.
use crate::util::{data_dir, home, legacy_dir, read_json, write_json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::PathBuf;

pub const COLORS: [&str; 8] = ["#d9875f", "#8ea3d4", "#8fb996", "#b79ad0", "#d48c8c", "#7fb5bf", "#cdb06e", "#a3ab8e"];

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Limits {
    pub tokens5h: f64,
    pub tokens_week: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Agent {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub account_label: String,
    pub cli_path: String,
    pub model: String,
    pub approval: String,
    pub use_default_login: bool,
    pub share_setup: bool,
    pub plain_output: bool,
    pub extra_args: String,
    pub limits: Limits,
    pub daily_prompts: i64,
    pub color: String,
    /// Only in the cloud copy: the one login it was given (token or key).
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub cloud_env: Map<String, Value>,
}

impl Default for Agent {
    fn default() -> Self {
        Agent {
            id: String::new(),
            name: "Agent".into(),
            provider: "custom".into(),
            account_label: String::new(),
            cli_path: String::new(),
            model: String::new(),
            approval: "auto_edit".into(),
            use_default_login: false,
            share_setup: true,
            plain_output: false,
            extra_args: String::new(),
            limits: Limits::default(),
            daily_prompts: 0,
            color: COLORS[0].into(),
            cloud_env: Map::new(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub agents: Vec<Agent>,
    pub brain_dir: String,
    pub default_workspace: String,
    pub settings: Map<String, Value>,
    pub theme: String,
    #[serde(skip_serializing_if = "Value::is_null")]
    pub remote: Value,
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub colab_tokens: Map<String, Value>,
    pub colab_auto: bool,
    pub colab_sig: String,
    /// Recent folders picked in the app, newest first.
    pub recent: Vec<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

pub fn default_settings() -> Map<String, Value> {
    let v = json!({
        "sendKey": "enter",
        "notifyDone": true,
        "density": "comfortable",
        "fontSize": 13.5,
        "refreshMin": 5,
        "warnPct": 80,
        "teamMaxPct": 98,
        "defaultApproval": "auto_edit",
        "shareSetup": true,
        "autoUpdate": true,
        "githubForAgents": true,
        "githubPush": "direct",
        "caveman": "full",
        "sideOpen": true,
        "userName": "",
        "accent": "mono",
        "radius": "balanced",
        "glow": 100,
        "horizon": "balanced",
        "glyphs": true,
        "mascots": true,
        "motion": "standard",
        "steps": "default",
        "contrast": "default",
        "font": "google",
        "skills": "auto",
        "saver": "smart",
        "autoEffort": true,
        "preview": "iphone-17-pro",
        "phoneAlerts": true,
        "statusBar": true,
        "sideGroup": "date"
    });
    v.as_object().cloned().unwrap()
}

fn one_of(v: &Value, opts: &[&str]) -> bool {
    v.as_str().map(|s| opts.contains(&s)).unwrap_or(false)
}

/// Only known settings with sane values get saved.
pub fn setting_ok(k: &str, v: &Value) -> bool {
    let num = |lo: f64, hi: f64| v.as_f64().map(|n| n >= lo && n <= hi).unwrap_or(false);
    let in_nums = |list: &[f64]| v.as_f64().map(|n| list.contains(&n)).unwrap_or(false);
    match k {
        "sendKey" => one_of(v, &["enter", "mod-enter"]),
        "density" => one_of(v, &["comfortable", "compact"]),
        "fontSize" => in_nums(&[12.5, 13.5, 14.5, 15.5]),
        "refreshMin" => in_nums(&[2.0, 5.0, 10.0, 30.0]),
        "warnPct" => num(50.0, 99.0),
        "teamMaxPct" => num(50.0, 100.0),
        "defaultApproval" => one_of(v, &["safe", "auto_edit", "full"]),
        "githubPush" => one_of(v, &["direct", "branch"]),
        "caveman" => one_of(v, &["off", "lite", "full", "ultra"]),
        "userName" => v.as_str().map(|s| s.chars().count() <= 40).unwrap_or(false),
        "accent" => one_of(v, &["model", "cobalt", "iris", "amber", "mono", "google"]),
        "radius" => one_of(v, &["sharp", "balanced", "soft"]),
        "glow" => in_nums(&[0.0, 35.0, 70.0, 100.0]),
        "horizon" => one_of(v, &["subtle", "balanced", "vivid"]),
        "motion" => one_of(v, &["off", "subtle", "standard", "ultra"]),
        "steps" => one_of(v, &["default", "verbose"]),
        "contrast" => one_of(v, &["default", "strong"]),
        "font" => one_of(v, &["google", "system", "mono"]),
        "skills" => one_of(v, &["auto", "ask", "off"]),
        "saver" => one_of(v, &["off", "smart", "max"]),
        "preview" => v.as_str().map(|s| s.len() < 40).unwrap_or(false),
        "panelW" => num(320.0, 1600.0),
        "sideGroup" => one_of(v, &["date", "project"]),
        "skipVersion" => v.as_str().map(|s| s.len() < 40).unwrap_or(false),
        "theme" => v.is_null() || theme_ok(v),
        "themes" => v.as_array().map(|a| a.len() <= 12 && a.iter().all(|t| t["name"].as_str().map(|n| !n.is_empty() && n.chars().count() <= 30).unwrap_or(false) && theme_ok(&t["theme"]))).unwrap_or(false),
        "autoEffort" | "notifyDone" | "phoneAlerts" | "statusBar" | "shareSetup" | "autoUpdate" | "githubForAgents" | "sideOpen" | "glyphs" | "mascots" | "composerUsage" => v.is_boolean(),
        _ => false,
    }
}

/// A custom theme: a few colors only, each a #rrggbb value.
fn theme_ok(v: &Value) -> bool {
    let Some(o) = v.as_object() else { return false };
    let hex = |x: &Value| x.as_str().map(|s| s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())).unwrap_or(false);
    o.len() <= 10 && o.iter().all(|(k, x)| ["accent", "bg", "surface", "text", "g1", "g2", "g3", "g4"].contains(&k.as_str()) && hex(x))
}

pub fn config_file() -> PathBuf {
    data_dir().join("config.json")
}

impl Config {
    pub fn load() -> Config {
        migrate_legacy();
        let mut c: Config = read_json(&config_file()).unwrap_or_default();
        let dd = data_dir();
        if c.brain_dir.is_empty() {
            c.brain_dir = dd.join("brain").to_string_lossy().into();
        }
        if c.default_workspace.is_empty() {
            c.default_workspace = home().join("DriftProjects").to_string_lossy().into();
        }
        let mut s = default_settings();
        for (k, v) in std::mem::take(&mut c.settings) {
            if setting_ok(&k, &v) {
                s.insert(k, v);
            }
        }
        c.settings = s;
        if c.theme.is_empty() {
            c.theme = "prism".into();
        }
        let _ = std::fs::create_dir_all(&c.default_workspace);
        c
    }

    pub fn save(&self) {
        let _ = write_json(&config_file(), self);
    }

    pub fn agent(&self, id: &str) -> Option<&Agent> {
        self.agents.iter().find(|a| a.id == id)
    }

    pub fn s_str(&self, k: &str) -> String {
        self.settings.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string()
    }
    pub fn s_bool(&self, k: &str) -> bool {
        self.settings.get(k).and_then(|v| v.as_bool()).unwrap_or(false)
    }
    pub fn s_num(&self, k: &str, d: f64) -> f64 {
        self.settings.get(k).and_then(|v| v.as_f64()).unwrap_or(d)
    }

    pub fn note_recent(&mut self, dir: &str) {
        if dir.is_empty() {
            return;
        }
        self.recent.retain(|d| d != dir);
        self.recent.insert(0, dir.to_string());
        self.recent.truncate(12);
    }
}

/// First start of Drift on a machine that had the old Hivemind app: bring chats, accounts,
/// usage, brain and each account's own sign-in folder over. The old folder is left as it was.
fn migrate_legacy() {
    let new = data_dir();
    let old = legacy_dir();
    if new.join("config.json").exists() || !old.join("config.json").exists() {
        return;
    }
    let _ = std::fs::create_dir_all(&new);
    for f in ["config.json", "threads.json", "usage.json"] {
        let _ = std::fs::copy(old.join(f), new.join(f));
    }
    for d in ["profiles", "brain", "attachments"] {
        copy_dir(&old.join(d), &new.join(d), 0);
    }
    // Paths inside config that pointed at the old folder now point at the new one.
    if let Some(mut c) = read_json::<Value>(&new.join("config.json")) {
        let o = old.to_string_lossy().to_string();
        let n = new.to_string_lossy().to_string();
        if let Some(b) = c.get("brainDir").and_then(|v| v.as_str()) {
            if b.starts_with(&o) {
                c["brainDir"] = Value::String(b.replacen(&o, &n, 1));
            }
        }
        let _ = write_json(&new.join("config.json"), &c);
    }
}

fn copy_dir(src: &std::path::Path, dst: &std::path::Path, depth: usize) {
    let Ok(rd) = std::fs::read_dir(src) else { return };
    let _ = std::fs::create_dir_all(dst);
    for e in rd.flatten() {
        let p = e.path();
        let to = dst.join(e.file_name());
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_symlink() {
            // Shared skill folders are links into the main install; they are made again on the next run.
            continue;
        } else if ft.is_dir() {
            if depth < 12 {
                copy_dir(&p, &to, depth + 1);
            }
        } else {
            let _ = std::fs::copy(&p, &to);
        }
    }
}
