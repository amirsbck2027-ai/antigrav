//! Reads the real plan limits for each subscription, the same numbers the official apps show.
//!  - Claude Code: 5-hour and weekly usage from Anthropic (what /usage shows).
//!  - Codex: 5-hour and weekly usage from ChatGPT (what /status shows), or the last numbers in its session logs.
//!  - Antigravity: `agy usage --json`.
//! Tokens are read from the account's own sign-in folder and only sent to that provider.
use crate::config::Agent;
use crate::util::{command, home, now_ms, quote_cmd, IS_WIN};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

fn read_json_file(f: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(f).ok()?).ok()
}

/// ISO strings, epoch seconds or epoch milliseconds.
pub fn to_ms(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => {
            let f = n.as_f64()?;
            Some(if f < 1e11 { (f * 1000.0) as i64 } else { f as i64 })
        }
        Value::String(s) if s.is_empty() => None,
        Value::String(s) => {
            if let Ok(f) = s.parse::<f64>() {
                return to_ms(&json!(f));
            }
            chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.timestamp_millis())
        }
        _ => None,
    }
}

fn pct(n: f64) -> f64 {
    ((n * 10.0).round() / 10.0).clamp(0.0, 100.0)
}

fn win(id: &str, label: &str, used: f64, resets: Option<i64>) -> Value {
    json!({ "id": id, "label": label, "used": pct(used), "resetsAt": resets })
}

struct HttpErr(u16);

async fn get_json(url: &str, headers: &[(&str, String)]) -> Result<Value, Result<HttpErr, String>> {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(10)).build().map_err(|e| Err(e.to_string()))?;
    let mut rb = client.get(url);
    for (k, v) in headers {
        rb = rb.header(*k, v);
    }
    let r = rb.send().await.map_err(|e| Err(if e.is_timeout() { "timeout".to_string() } else { e.to_string() }))?;
    let st = r.status();
    if !st.is_success() {
        return Err(Ok(HttpErr(st.as_u16())));
    }
    r.json().await.map_err(|e| Err(e.to_string()))
}

fn http_error(e: Result<HttpErr, String>) -> String {
    match e {
        Ok(HttpErr(401 | 403)) => "Sign-in expired. It refreshes the next time this account runs.".into(),
        Ok(HttpErr(429)) => "The provider asked us to slow down. Trying again later.".into(),
        Ok(HttpErr(c)) => format!("Could not read limits (HTTP {c})."),
        Err(t) if t == "timeout" => "The provider did not answer in time.".into(),
        Err(t) => format!("Could not read limits ({t})."),
    }
}

// ---------------- Claude ----------------
fn claude_dir(a: &Agent, profile: &Path) -> PathBuf {
    if a.use_default_login {
        std::env::var("CLAUDE_CONFIG_DIR").map(PathBuf::from).unwrap_or_else(|_| home().join(".claude"))
    } else {
        profile.to_path_buf()
    }
}

pub fn parse_claude(j: &Value) -> Value {
    let names = [("five_hour", "5h", "5-hour limit"), ("seven_day", "week", "Weekly limit"), ("seven_day_opus", "week-opus", "Weekly · Opus"), ("seven_day_sonnet", "week-sonnet", "Weekly · Sonnet")];
    let mut windows = Vec::new();
    for (k, id, label) in names {
        let w = &j[k];
        let Some(u) = w["utilization"].as_f64() else { continue };
        let used = if u <= 1.0 && u.fract() != 0.0 { u * 100.0 } else { u };
        windows.push(win(id, label, used, to_ms(&w["resets_at"])));
    }
    let ex = &j["extra_usage"];
    let note = if ex["is_enabled"].as_bool() == Some(true) && ex["monthly_limit"].as_f64().is_some() {
        format!("Extra usage: {} of {} credits", ex["used_credits"].as_f64().unwrap_or(0.0).round(), ex["monthly_limit"].as_f64().unwrap_or(0.0).round())
    } else {
        String::new()
    };
    json!({ "windows": windows, "note": note })
}

async fn claude_usage(a: &Agent, profile: &Path) -> Value {
    let dir = claude_dir(a, profile);
    let cred = read_json_file(&dir.join(".credentials.json")).or_else(|| read_json_file(&dir.join("credentials.json")));
    let oauth = cred.as_ref().map(|c| c["claudeAiOauth"].clone()).unwrap_or(Value::Null);
    let Some(tok) = oauth["accessToken"].as_str() else {
        return json!({ "error": if cfg!(target_os = "macos") { "Claude keeps the sign-in in the macOS keychain, so the plan limit cannot be read here." } else { "Not signed in yet." } });
    };
    if to_ms(&oauth["expiresAt"]).is_some_and(|t| t < now_ms()) {
        return json!({ "error": "Sign-in token expired. It refreshes the next time this account runs.", "plan": oauth["subscriptionType"] });
    }
    let url = std::env::var("DRIFT_CLAUDE_USAGE_URL").unwrap_or_else(|_| "https://api.anthropic.com/api/oauth/usage".into());
    match get_json(&url, &[("Authorization", format!("Bearer {tok}")), ("anthropic-beta", "oauth-2025-04-20".into()), ("Accept", "application/json".into()), ("User-Agent", "claude-code/2.0.0".into())]).await {
        Ok(j) => {
            let mut r = parse_claude(&j);
            r["plan"] = json!(oauth["subscriptionType"].as_str().unwrap_or(""));
            r
        }
        Err(e) => json!({ "error": http_error(e) }),
    }
}

// ---------------- Codex ----------------
fn codex_dir(a: &Agent, profile: &Path) -> PathBuf {
    if a.use_default_login {
        std::env::var("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|_| home().join(".codex"))
    } else {
        profile.to_path_buf()
    }
}

fn pick<'a>(w: &'a Value, keys: &[&str]) -> &'a Value {
    for k in keys {
        if !w[*k].is_null() {
            return &w[*k];
        }
    }
    &Value::Null
}

fn codex_window(w: &Value, fallback: &str) -> Option<Value> {
    if !w.is_object() {
        return None;
    }
    let used = pick(w, &["used_percent", "usedPercent"]).as_f64()?;
    let secs = pick(w, &["limit_window_seconds", "limitWindowSeconds"]).as_f64().or_else(|| pick(w, &["window_minutes", "window_duration_mins"]).as_f64().map(|m| m * 60.0));
    let mut resets = to_ms(pick(w, &["reset_at", "resetAt", "resets_at", "resetsAt"]));
    if resets.is_none() {
        if let Some(after) = pick(w, &["reset_after_seconds", "resets_in_seconds"]).as_f64() {
            resets = Some(now_ms() + (after * 1000.0) as i64);
        }
    }
    let (mut id, mut label) = (fallback.to_string(), if fallback == "5h" { "5-hour limit".to_string() } else { "Weekly limit".to_string() });
    if let Some(s) = secs {
        let mins = (s / 60.0).ceil() as i64;
        if mins <= 360 {
            id = "5h".into();
            label = "5-hour limit".into();
        } else if mins >= 7 * 1440 - 60 {
            id = "week".into();
            label = "Weekly limit".into();
        } else {
            id = format!("{mins}m");
            label = format!("{}-hour limit", (mins as f64 / 60.0).round());
        }
    }
    Some(win(&id, &label, used, resets))
}

pub fn parse_codex(j: &Value) -> Value {
    let rl = pick(j, &["rate_limit", "rateLimit", "rate_limits", "rateLimits"]);
    let mut windows: Vec<Value> = [
        codex_window(pick(rl, &["primary_window", "primaryWindow", "primary"]), "5h"),
        codex_window(pick(rl, &["secondary_window", "secondaryWindow", "secondary"]), "week"),
    ]
    .into_iter()
    .flatten()
    .collect();
    windows.sort_by_key(|w| if w["id"] == "5h" { 0 } else { 1 });
    let c = &j["credits"];
    let note = if c["has_credits"].as_bool() == Some(true) && !c["balance"].is_null() { format!("Credits: {}", c["balance"]) } else { String::new() };
    json!({ "windows": windows, "note": note, "plan": pick(j, &["plan_type", "planType"]).as_str().unwrap_or("") })
}

fn codex_from_logs(dir: &Path) -> Option<Value> {
    let mut files: Vec<(PathBuf, std::time::SystemTime)> = Vec::new();
    fn walk(d: &Path, depth: usize, files: &mut Vec<(PathBuf, std::time::SystemTime)>) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        let mut ents: Vec<_> = rd.flatten().collect();
        ents.sort_by_key(|e| std::cmp::Reverse(e.file_name()));
        for e in ents {
            if files.len() >= 4 {
                return;
            }
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if p.is_dir() && depth < 3 {
                walk(&p, depth + 1, files);
            } else if name.starts_with("rollout-") && name.ends_with(".jsonl") {
                if let Ok(m) = p.metadata().and_then(|m| m.modified()) {
                    files.push((p, m));
                }
            }
        }
    }
    walk(&dir.join("sessions"), 0, &mut files);
    files.sort_by(|a, b| b.1.cmp(&a.1));
    for (f, m) in files {
        let data = std::fs::read(&f).ok()?;
        let tail = &data[data.len().saturating_sub(512 * 1024)..];
        let text = String::from_utf8_lossy(tail);
        for line in text.lines().rev().filter(|l| l.contains("rate_limits")) {
            let Ok(o) = serde_json::from_str::<Value>(line) else { continue };
            let p = if !o["payload"].is_null() { &o["payload"] } else if !o["msg"].is_null() { &o["msg"] } else { &o };
            let rl = if !p["rate_limits"].is_null() { p["rate_limits"].clone() } else { p["info"]["rate_limits"].clone() };
            if rl.is_null() {
                continue;
            }
            let mut r = parse_codex(&json!({ "rate_limits": rl }));
            if r["windows"].as_array().is_some_and(|w| !w.is_empty()) {
                r["note"] = json!("From the last Codex run");
                r["at"] = json!(m.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0));
                return Some(r);
            }
        }
    }
    None
}

async fn codex_usage(a: &Agent, profile: &Path) -> Value {
    let dir = codex_dir(a, profile);
    let auth = read_json_file(&dir.join("auth.json"));
    let tok = auth.as_ref().map(|a| a["tokens"].clone()).unwrap_or(Value::Null);
    let mut api_err = None;
    if let Some(at) = tok["access_token"].as_str() {
        let mut h = vec![("Authorization", format!("Bearer {at}")), ("User-Agent", "codex-cli".into()), ("OAI-Product-Sku", "codex".into()), ("Accept", "application/json".into())];
        if let Some(acc) = tok["account_id"].as_str() {
            h.push(("ChatGPT-Account-Id", acc.into()));
        }
        let url = std::env::var("DRIFT_CODEX_USAGE_URL").unwrap_or_else(|_| "https://chatgpt.com/backend-api/wham/usage".into());
        match get_json(&url, &h).await {
            Ok(j) => {
                let r = parse_codex(&j);
                if r["windows"].as_array().is_some_and(|w| !w.is_empty()) {
                    return r;
                }
            }
            Err(e) => api_err = Some(e),
        }
    }
    if let Some(r) = codex_from_logs(&dir) {
        return r;
    }
    if auth.is_none() {
        return json!({ "error": "Not signed in yet." });
    }
    if tok.is_null() {
        return json!({ "error": "Signed in with an API key. Plan limits only exist for ChatGPT sign-in." });
    }
    if let Some(Ok(HttpErr(401 | 403))) = api_err {
        return json!({ "error": "Sign-in expired. It refreshes the next time this account runs." });
    }
    json!({ "error": "No limit data yet. It shows after the first run." })
}

// ---------------- Antigravity ----------------
/// Antigravity has two quota pools: Gemini models, and Claude + GPT models.
pub fn pool_of(label: &str) -> &'static str {
    static OTHER: Lazy<Regex> = Lazy::new(|| Regex::new(r"claude|sonnet|opus|haiku|gpt|oss|openai|anthropic").unwrap());
    static GEM: Lazy<Regex> = Lazy::new(|| Regex::new(r"gemini|flash|\bpro\b|google").unwrap());
    let l = label.to_lowercase();
    if OTHER.is_match(&l) {
        "other"
    } else if GEM.is_match(&l) {
        "gemini"
    } else {
        ""
    }
}

pub fn pool_for_model(model: &str) -> &'static str {
    match pool_of(model) {
        "" => "gemini",
        p => p,
    }
}

fn tag_pools(mut r: Value) -> Value {
    if let Some(ws) = r["windows"].as_array_mut() {
        for w in ws {
            let p = pool_of(w["label"].as_str().unwrap_or(""));
            w["pool"] = json!(p);
        }
    }
    r
}

const LABEL_KEYS: [&str; 15] = ["displayName", "display_name", "name", "label", "title", "model", "modelGroup", "model_group", "group", "limit", "limitName", "limit_name", "window", "quota", "id"];

fn slug(s: &str) -> String {
    static NW: Lazy<Regex> = Lazy::new(|| Regex::new(r"\W+").unwrap());
    NW.replace_all(&s.to_lowercase(), "-").to_string()
}

/// Walks any JSON and keeps objects that hold a percentage, named after their labels.
pub fn parse_agy(j: &Value) -> Value {
    static USED: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)used|utili[sz]ation|consumed").unwrap());
    static LEFT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)remaining|left|available|percentage|percent").unwrap());
    static FRAC: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)fraction|ratio").unwrap());
    static GROUP: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^(quotas?|limits?|models?|groups?|usage|data|items|buckets)$").unwrap());
    let mut windows: Vec<Value> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    fn walk(o: &Value, trail: Vec<String>, windows: &mut Vec<Value>, seen: &mut std::collections::HashSet<String>) {
        if windows.len() > 24 {
            return;
        }
        match o {
            Value::Array(a) => a.iter().for_each(|x| walk(x, trail.clone(), windows, seen)),
            Value::Object(m) => {
                let label = LABEL_KEYS.iter().filter_map(|k| m.get(*k).and_then(|v| v.as_str())).find(|s| !s.trim().is_empty()).map(String::from);
                let mut used = None;
                for (k, v) in m {
                    let n = match v {
                        Value::Number(n) => n.as_f64(),
                        Value::String(s) => s.trim_end_matches('%').parse::<f64>().ok(),
                        _ => None,
                    };
                    let Some(n) = n else { continue };
                    let frac = FRAC.is_match(k) || (n > 0.0 && n < 1.0 && n.fract() != 0.0 && !k.to_lowercase().contains("percent"));
                    let val = if frac { n * 100.0 } else { n };
                    if USED.is_match(k) {
                        used = Some(val);
                        break;
                    }
                    if LEFT.is_match(k) {
                        used = Some(100.0 - val);
                        break;
                    }
                }
                let reset = m.iter().find(|(k, _)| k.to_lowercase().contains("reset"));
                let mut parts = trail.clone();
                if let Some(l) = &label {
                    parts.push(l.clone());
                }
                let name = parts.join(" · ");
                if let Some(u) = used {
                    if !name.is_empty() && seen.insert(name.clone()) {
                        let mut resets = reset.and_then(|(_, v)| to_ms(v));
                        if let Some((k, Value::Number(n))) = reset {
                            if k.contains("seconds") || k.contains("after") {
                                resets = Some(now_ms() + (n.as_f64().unwrap_or(0.0) * 1000.0) as i64);
                            }
                        }
                        windows.push(win(&slug(&name), &name, u, resets));
                    }
                }
                for (k, v) in m {
                    if v.is_object() || v.is_array() {
                        let next = if let Some(l) = &label {
                            let mut t = trail.clone();
                            t.push(l.clone());
                            t
                        } else if GROUP.is_match(k) {
                            trail.clone()
                        } else {
                            let mut t = trail.clone();
                            t.push(k.clone());
                            t
                        };
                        walk(v, next, windows, seen);
                    }
                }
            }
            _ => {}
        }
    }
    walk(j, vec![], &mut windows, &mut seen);
    json!({ "windows": windows })
}

/// Text fallback: "Gemini Pro   5-hour   62% left   resets in 2h".
pub fn parse_agy_text(text: &str) -> Value {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^(.*?)(\d+(?:\.\d+)?)\s*%\s*(left|remaining|used)?(.*)$").unwrap());
    static BARS: Lazy<Regex> = Lazy::new(|| Regex::new(r"[│|:]+").unwrap());
    static WS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
    let mut windows = Vec::new();
    for line in text.lines() {
        let Some(m) = RE.captures(line.trim()) else { continue };
        if m[1].trim().is_empty() {
            continue;
        }
        let n: f64 = m[2].parse().unwrap_or(0.0);
        let used = if m.get(3).is_some_and(|x| { let l = x.as_str().to_lowercase(); l == "left" || l == "remaining" }) { 100.0 - n } else { n };
        let label = WS.replace_all(&BARS.replace_all(&m[1], " "), " ").trim().to_string();
        let mut w = win(&slug(&label), &label, used, None);
        w["resetText"] = json!(m.get(4).map(|x| x.as_str().replace(['│', '|'], " ").trim().to_string()).unwrap_or_default());
        windows.push(w);
    }
    json!({ "windows": windows })
}

pub struct CliOut {
    pub ok: bool,
    pub missing: bool,
    pub out: String,
    pub err: String,
}

pub async fn run_cli(cli: &str, args: &[&str], env: &[(String, String)], secs: u64) -> CliOut {
    let mut c = if IS_WIN {
        let mut c = command("cmd");
        c.arg("/C").arg(quote_cmd(cli)).args(args);
        c
    } else {
        let mut c = command(cli);
        c.args(args);
        c
    };
    c.envs(env.iter().cloned()).stdin(std::process::Stdio::null()).kill_on_drop(true);
    match tokio::time::timeout(Duration::from_secs(secs), c.output()).await {
        Ok(Ok(o)) => {
            let err = String::from_utf8_lossy(&o.stderr).to_string();
            let missing = IS_WIN && err.contains("is not recognized");
            CliOut { ok: o.status.success(), missing, out: String::from_utf8_lossy(&o.stdout).to_string(), err }
        }
        Ok(Err(e)) => CliOut { ok: false, missing: e.kind() == std::io::ErrorKind::NotFound, out: String::new(), err: e.to_string() },
        Err(_) => CliOut { ok: false, missing: false, out: String::new(), err: "timed out".into() },
    }
}

async fn agy_usage(cli: &str, env: &[(String, String)]) -> Value {
    let r = run_cli(cli, &["usage", "--json"], env, 25).await;
    let out = r.out.trim();
    if !out.is_empty() {
        if let Some(start) = out.find(['{', '[']) {
            if let Ok(j) = serde_json::from_str::<Value>(&out[start..]) {
                let p = parse_agy(&j);
                if p["windows"].as_array().is_some_and(|w| !w.is_empty()) {
                    return tag_pools(p);
                }
            }
        }
        let t = parse_agy_text(out);
        if t["windows"].as_array().is_some_and(|w| !w.is_empty()) {
            return tag_pools(t);
        }
    }
    let txt = run_cli(cli, &["usage"], env, 25).await;
    let t = parse_agy_text(&txt.out);
    if t["windows"].as_array().is_some_and(|w| !w.is_empty()) {
        return tag_pools(t);
    }
    if r.missing {
        return json!({ "error": "Antigravity CLI not found." });
    }
    let msg = [&r.err, &txt.err, &r.out].iter().map(|s| s.trim()).find(|s| !s.is_empty()).unwrap_or("").lines().last().unwrap_or("").to_string();
    if msg.to_lowercase().contains("api key") {
        return json!({ "error": "Signed in with an API key. Check usage in Google AI Studio." });
    }
    json!({ "error": if msg.is_empty() { "No quota data from agy usage.".to_string() } else { msg.chars().take(200).collect() } })
}

/// `agy models`: JSON if it comes, else one model per line.
pub fn parse_model_list(out: &str) -> Vec<String> {
    let txt = out.trim();
    let mut names: Vec<String> = Vec::new();
    let mut add = |v: &str| {
        let v = v.trim();
        if !v.is_empty() && v.len() < 80 && !names.iter().any(|n| n == v) {
            names.push(v.to_string());
        }
    };
    if let Ok(j) = serde_json::from_str::<Value>(txt) {
        fn walk(o: &Value, add: &mut dyn FnMut(&str)) {
            match o {
                Value::String(s) => add(s),
                Value::Array(a) => a.iter().for_each(|x| walk(x, add)),
                Value::Object(m) => {
                    let n = ["label", "displayName", "display_name", "name", "id", "model"].iter().find_map(|k| m.get(*k).and_then(|v| v.as_str()));
                    match n {
                        Some(n) => add(n),
                        None => m.values().filter(|v| v.is_object() || v.is_array()).for_each(|v| walk(v, add)),
                    }
                }
                _ => {}
            }
        }
        walk(&j, &mut add);
        return names;
    }
    static LEAD: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[\s*•>\-–|│]+").unwrap());
    static TAIL: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)[│|]+\s*$|\s+\((current|default|selected)\)\s*$").unwrap());
    static SKIP: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^(available|models?|usage|name\b|-{3,}|={3,})").unwrap());
    static SPLIT: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s{2,}|\t").unwrap());
    for l in txt.lines() {
        let l = TAIL.replace_all(&LEAD.replace_all(l, ""), "").trim().to_string();
        if l.is_empty() || SKIP.is_match(&l) || l.ends_with(':') || l.ends_with('=') {
            continue;
        }
        add(SPLIT.split(&l).next().unwrap_or(""));
    }
    names.truncate(40);
    names
}

pub async fn agy_models(cli: &str, env: &[(String, String)]) -> Vec<String> {
    let r = run_cli(cli, &["models", "--json"], env, 20).await;
    let mut list = if r.ok { parse_model_list(&r.out) } else { vec![] };
    if list.is_empty() {
        let r = run_cli(cli, &["models"], env, 20).await;
        list = if r.ok { parse_model_list(&r.out) } else { vec![] };
    }
    list
}

pub async fn fetch_plan(a: &Agent, profile: &Path, cli: &str, env: &[(String, String)]) -> Option<Value> {
    let mut r = match a.provider.as_str() {
        "claude" => claude_usage(a, profile).await,
        "codex" => codex_usage(a, profile).await,
        "antigravity" => agy_usage(cli, env).await,
        _ => return None,
    };
    let mut base = Map::new();
    base.insert("windows".into(), json!([]));
    base.insert("note".into(), json!(""));
    base.insert("plan".into(), json!(""));
    if let Value::Object(m) = &mut r {
        for (k, v) in std::mem::take(m) {
            base.insert(k, v);
        }
    }
    if base.get("at").and_then(|v| v.as_i64()).is_none() {
        base.insert("at".into(), json!(now_ms()));
    }
    Some(Value::Object(base))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn agy_json() {
        let j: Value = serde_json::from_str(r#"{"quotas":[{"name":"Gemini models","remainingFraction":0.4},{"name":"Claude models","usedPercent":10}]}"#).unwrap();
        let r = tag_pools(parse_agy(&j));
        let w = r["windows"].as_array().unwrap();
        assert_eq!(w.len(), 2);
        assert_eq!(w[0]["used"], 60.0);
        assert_eq!(w[1]["pool"], "other");
    }
    #[test]
    fn codex() {
        let j: Value = serde_json::from_str(r#"{"rate_limit":{"primary_window":{"used_percent":42,"limit_window_seconds":18000}},"plan_type":"plus"}"#).unwrap();
        let r = parse_codex(&j);
        assert_eq!(r["windows"][0]["id"], "5h");
        assert_eq!(r["plan"], "plus");
    }
}
