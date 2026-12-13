//! Everything the window can ask for, by name: call("thread:new", arg) -> value.
//! Errors come back as { error } so the window shows them in place.
use crate::abilities::{scan, sync_shared};
use crate::config::{setting_ok, Agent, Config, Limits, COLORS};
use crate::efforts;
use crate::github::{self, GitHub, Repo};
use crate::hub::{profile_dir, Emitter, Hub, SendArgs};
use crate::planlimits::{agy_models, fetch_plan, pool_of};
use crate::providers::{self as prov};
use crate::remote::Remote;
use crate::shells::Shells;
use crate::util::{data_dir, home, now_ms, sha256_hex, uid, IS_WIN};
use crate::{secret, skills, stats, team, update};
use once_cell::sync::OnceCell;
use parking_lot::Mutex;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};
use std::time::Duration;

pub struct App {
    pub hub: Arc<Hub>,
    pub shells: Arc<Shells>,
    pub remote: Arc<Remote>,
    pub gh: GitHub,
    pub version: String,
    win: Emitter,
    plan_busy: Mutex<HashSet<String>>,
    plan_gen: Mutex<HashMap<String, u64>>,
    models: Mutex<HashMap<String, (i64, Value)>>,
    update: Mutex<Value>,
    update_file: Mutex<Option<PathBuf>>,
    update_rel: Mutex<Option<update::Release>>,
    colab_last: Mutex<i64>,
}

type R = Result<Value, String>;

fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or("").to_string()
}
fn as_str(v: &Value) -> String {
    v.as_str().map(String::from).unwrap_or_else(|| if v.is_null() { String::new() } else { v.to_string() })
}

impl App {
    /// `win` sends an event to the window.
    pub fn new(version: &str, win: Emitter) -> Arc<App> {
        let cell: Arc<OnceCell<Weak<App>>> = Arc::new(OnceCell::new());
        let c2 = cell.clone();
        let w2 = win.clone();
        let emit: Emitter = Arc::new(move |ch: &str, v: Value| {
            if let Some(app) = c2.get().and_then(|w| w.upgrade()) {
                app.on_hub(ch, &v);
            }
            if ch != "hub:finished" {
                w2(ch, v);
            }
        });
        let hub = Hub::new(Config::load(), emit);
        let shells = Shells::new(hub.clone());
        let w3 = win.clone();
        let remote = Arc::new(Remote::new(hub.clone(), Some(shells.clone()), false, Box::new(move |st| w3("push:remote", st))));
        let app = Arc::new(App {
            hub,
            shells,
            remote,
            gh: GitHub::new(),
            version: version.into(),
            win,
            plan_busy: Mutex::new(HashSet::new()),
            plan_gen: Mutex::new(HashMap::new()),
            models: Mutex::new(HashMap::new()),
            update: Mutex::new(json!({ "state": "idle" })),
            update_file: Mutex::new(None),
            update_rel: Mutex::new(None),
            colab_last: Mutex::new(0),
        });
        let _ = cell.set(Arc::downgrade(&app));
        app
    }

    fn send(&self, ch: &str, v: Value) {
        (self.win)(ch, v)
    }

    /// Timers and first refreshes. Call once inside the async runtime.
    pub fn start(self: &Arc<Self>) {
        let me = self.clone();
        tokio::spawn(async move {
            if me.hub.st.lock().config.remote["on"] == true {
                me.remote.start().await;
            }
            tokio::time::sleep(Duration::from_millis(1500)).await;
            me.refresh_plans(None).await;
        });
        // Usage windows roll over time: refresh the shown numbers, and the real plan numbers every few minutes.
        let me = self.clone();
        tokio::spawn(async move {
            let mut n = 0u64;
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                n += 1;
                me.hub.push_status();
                let every = (me.hub.st.lock().config.s_num("refreshMin", 5.0) * 2.0).max(4.0) as u64;
                if n % every == 0 {
                    me.refresh_plans(None).await;
                }
                if n % 20 == 5 {
                    me.refresh_github(true).await;
                }
                if n % 60 == 10 {
                    let _ = me.check_update(false).await;
                }
            }
        });
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(2500)).await;
            me.refresh_github(true).await;
            tokio::time::sleep(Duration::from_secs(8)).await;
            let _ = me.check_update(false).await;
        });
    }

    pub fn shutdown(&self) {
        self.shells.stop_all();
        self.hub.stop_all();
        if self.remote.link().is_some() {
            self.remote.push_cache();
        }
        let st = self.hub.st.lock();
        self.hub.save_threads(&st);
    }

    fn on_hub(self: &Arc<Self>, ch: &str, v: &Value) {
        if ch == "hub:finished" {
            // Each run uses quota, so read the real numbers again shortly after it ends.
            let id = as_str(v);
            let gen = {
                let mut g = self.plan_gen.lock();
                let e = g.entry(id.clone()).or_default();
                *e += 1;
                *e
            };
            let me = self.clone();
            if let Ok(rt) = tokio::runtime::Handle::try_current() {
                rt.spawn(async move {
                    tokio::time::sleep(Duration::from_secs(4)).await;
                    if me.plan_gen.lock().get(&id) == Some(&gen) {
                        me.refresh_plans(Some(vec![id])).await;
                    }
                });
            }
            return;
        }
        self.remote.on_push(ch, v);
    }

    // ---------- plan limits ----------
    pub async fn refresh_plans(self: &Arc<Self>, ids: Option<Vec<String>>) {
        let list: Vec<Agent> = self.hub.st.lock().config.agents.iter().filter(|a| ids.as_ref().map(|l| l.contains(&a.id)).unwrap_or(true)).cloned().collect();
        let jobs = list.into_iter().map(|a| {
            let me = self.clone();
            async move {
                if !me.plan_busy.lock().insert(a.id.clone()) {
                    return;
                }
                let profile = profile_dir(&a.id);
                let env = prov::profile_env(&a, &profile);
                let r = fetch_plan(&a, &profile, &prov::resolve_cli(&a), &env).await;
                if let Some(r) = r {
                    me.hub.st.lock().usage.set_plan(&a.id, r);
                }
                me.plan_busy.lock().remove(&a.id);
            }
        });
        futures_util::future::join_all(jobs).await;
        self.hub.push_status();
    }

    // ---------- GitHub ----------
    async fn refresh_github(&self, force: bool) -> Value {
        let st = self.gh.status(force).await;
        let signed = st["signedIn"] == true;
        let want = self.hub.st.lock().config.s_bool("githubForAgents");
        let token = if signed && want { self.gh.token().await } else { String::new() };
        {
            let mut h = self.hub.st.lock();
            h.gh_login = if signed { s(&st, "login") } else { String::new() };
            h.gh_token = token;
        }
        let v = self.github_state();
        self.send("push:github", v.clone());
        v
    }
    fn github_state(&self) -> Value {
        let mut v = self.gh.state.lock().clone();
        let st = self.hub.st.lock();
        v["forAgents"] = json!(st.config.s_bool("githubForAgents"));
        v["agentsReady"] = json!(!st.gh_token.is_empty());
        v
    }

    // ---------- updates ----------
    /// Looks for a newer release. Always tells the window; downloads by itself only when
    /// "autoUpdate" is on (or the user asked), and only on Windows, where there is an installer.
    async fn check_update(self: &Arc<Self>, manual: bool) -> R {
        let cur = as_str(&self.update.lock()["state"]);
        if cur == "ready" || cur == "downloading" {
            return Ok(self.update.lock().clone());
        }
        if self.version.ends_with("-dev") && !manual {
            return Ok(json!({ "dev": true }));
        }
        if manual {
            self.set_update(json!({ "state": "checking" }));
        }
        match update::check(&self.version).await {
            Err(e) => {
                if manual {
                    self.set_update(json!({ "state": "error", "message": e, "checkedAt": now_ms() }));
                    Err(format!("Could not check for updates. {e}"))
                } else {
                    Ok(json!({ "ok": false }))
                }
            }
            Ok(None) => {
                *self.update_rel.lock() = None;
                self.set_update(json!({ "state": "current", "checkedAt": now_ms() }));
                Ok(self.update.lock().clone())
            }
            Ok(Some(rel)) => {
                let (auto, skipped) = {
                    let st = self.hub.st.lock();
                    (st.config.s_bool("autoUpdate"), st.config.settings.get("skipVersion").and_then(|v| v.as_str()).map(|v| v == rel.version).unwrap_or(false))
                };
                *self.update_rel.lock() = Some(rel.clone());
                if skipped && !manual {
                    let mut v = rel.json("current");
                    v["skipped"] = json!(rel.version);
                    self.set_update(v);
                } else if !rel.url.is_empty() && (auto || manual) {
                    self.start_download(rel);
                } else {
                    self.set_update(rel.json("available"));
                }
                Ok(self.update.lock().clone())
            }
        }
    }
    fn start_download(self: &Arc<Self>, rel: update::Release) {
        let mut v = rel.json("downloading");
        v["percent"] = json!(0);
        self.set_update(v);
        let me = self.clone();
        tokio::spawn(async move {
            let me2 = me.clone();
            let r2 = rel.clone();
            let res = update::download(&rel.url, &rel.version, rel.size, move |p, bps| {
                let mut v = r2.json("downloading");
                v["percent"] = json!(p);
                v["speed"] = json!(bps);
                me2.set_update(v);
            })
            .await;
            match res {
                Ok(f) => {
                    *me.update_file.lock() = Some(f);
                    me.set_update(rel.json("ready"));
                }
                Err(e) => {
                    let mut v = rel.json("error");
                    v["message"] = json!(e);
                    me.set_update(v);
                }
            }
        });
    }
    fn set_update(&self, v: Value) {
        *self.update.lock() = v.clone();
        self.send("push:update", v);
    }

    // ---------- consoles for sign-in ----------
    /// Opens a real console window with this account's settings, so the user signs in with the official CLI.
    fn open_console(&self, a: &Agent, command: &str, hint: &str) -> Value {
        let profile = profile_dir(&a.id);
        let env = prov::profile_env(a, &profile);
        let cli = prov::resolve_cli(a);
        let rest = command.split_once(' ').map(|x| x.1).unwrap_or("");
        let cmd = if IS_WIN { format!("{} {rest}", crate::util::quote_cmd(&cli)) } else { format!("{cli} {rest}") };
        open_terminal(&a.name, cmd.trim(), hint, &env)
    }

    // ---------- Colab ----------
    fn google_sign_in(a: &Agent) -> Option<Value> {
        if a.provider != "gemini" && a.provider != "antigravity" {
            return None;
        }
        let h = if a.use_default_login { home() } else { profile_dir(&a.id) };
        let j: Value = crate::util::read_json(&h.join(".gemini").join("oauth_creds.json"))?;
        j["refresh_token"].as_str().filter(|t| !t.is_empty())?;
        let mut keep = serde_json::Map::new();
        for k in ["access_token", "refresh_token", "scope", "token_type", "expiry_date"] {
            if !j[k].is_null() {
                keep.insert(k.into(), j[k].clone());
            }
        }
        Some(Value::Object(keep))
    }
    async fn colab_payload(&self) -> Value {
        let agents = self.hub.st.lock().config.agents.clone();
        let mut accounts = serde_json::Map::new();
        for a in &agents {
            if a.provider == "claude" {
                let t = secret::get(&format!("colab:{}", a.id));
                if !t.is_empty() {
                    accounts.insert(a.id.clone(), json!({ "provider": "claude", "token": t }));
                }
            }
            if let Some(g) = Self::google_sign_in(a) {
                accounts.insert(a.id.clone(), json!({ "provider": "gemini", "google": g }));
            }
        }
        let gh = if self.gh.state.lock()["signedIn"] == true { self.gh.token().await } else { String::new() };
        json!({ "accounts": accounts, "github": gh })
    }
    fn colab_status(&self) -> Value {
        let st = self.hub.st.lock();
        let list: Vec<Value> = st.config.agents.iter().filter(|a| ["claude", "codex", "gemini", "antigravity"].contains(&a.provider.as_str())).map(|a| json!({
            "id": a.id, "name": a.name, "label": a.account_label, "provider": a.provider,
            "ready": match a.provider.as_str() { "claude" => !secret::get(&format!("colab:{}", a.id)).is_empty(), "codex" => false, _ => Self::google_sign_in(a).is_some() },
        })).collect();
        json!({ "accounts": list, "github": self.gh.state.lock()["signedIn"] == true, "auto": st.config.colab_auto,
            "vaultAt": self.remote.link().and_then(|l| l.vault_at()), "notebook": crate::remote::CLOUD_NOTEBOOK })
    }
    async fn colab_send(&self) -> R {
        *self.colab_last.lock() = now_ms();
        let p = self.colab_payload().await;
        let n = p["accounts"].as_object().map(|m| m.len()).unwrap_or(0);
        let empty = n == 0 && p["github"] == "";
        let at = self.remote.send_vault(if empty { None } else { Some(p.clone()) }).await?;
        {
            let mut st = self.hub.st.lock();
            st.config.colab_auto = !empty;
            st.config.colab_sig = if empty { String::new() } else { sha256_hex(p.to_string().as_bytes()) };
            st.config.save();
        }
        let mut v = self.colab_status();
        self.send("push:colab", v.clone());
        v["sent"] = json!(!empty);
        v["at"] = json!(at);
        v["count"] = json!(n);
        Ok(v)
    }

    // ---------- the dispatcher ----------
    pub async fn call(self: &Arc<Self>, name: &str, arg: Value) -> Value {
        match self.dispatch(name, arg).await {
            Ok(v) => v,
            Err(e) => json!({ "error": e }),
        }
    }

    async fn dispatch(self: &Arc<Self>, name: &str, a: Value) -> R {
        let hub = &self.hub;
        match name {
            "state:get" => {
                let st = hub.st.lock();
                Ok(json!({
                    "config": st.config, "providers": prov::IDS.iter().map(|p| prov::info(p)).collect::<Vec<_>>(),
                    "dataDir": data_dir(), "agents": Hub::agent_status(&st), "threads": Hub::thread_list(&st),
                    "terminal": st.terminal, "platform": std::env::consts::OS, "version": self.version,
                    "update": *self.update.lock(), "github": if self.gh.state.lock()["checkedAt"].as_i64().unwrap_or(0) > 0 { drop(st); self.github_state() } else { Value::Null },
                }))
            }
            "update:check" => self.check_update(true).await,
            "update:download" => {
                let rel = self.update_rel.lock().clone().ok_or("Check for updates first.")?;
                if rel.url.is_empty() {
                    return Ok(json!({ "page": rel.page }));
                }
                self.start_download(rel);
                Ok(self.update.lock().clone())
            }
            "update:skip" => {
                let v = self.update.lock()["version"].as_str().unwrap_or("").to_string();
                if v.is_empty() {
                    return Err("There is no update to skip.".into());
                }
                {
                    let mut st = hub.st.lock();
                    st.config.settings.insert("skipVersion".into(), json!(v));
                    st.config.save();
                }
                if as_str(&self.update.lock()["state"]) != "ready" {
                    let mut u = self.update.lock().clone();
                    u["state"] = json!("current");
                    u["skipped"] = json!(v);
                    self.set_update(u);
                }
                Ok(self.update.lock().clone())
            }
            "update:notes" => update::notes(&Some(as_str(&a)).filter(|x| !x.is_empty()).unwrap_or_else(|| self.version.clone())).await,
            "update:install" => {
                let f = self.update_file.lock().clone().ok_or("No update is ready yet.")?;
                self.shutdown();
                update::install(&f)?;
                self.send("app:quit", Value::Null);
                Ok(json!({ "ok": true }))
            }

            // ---- threads / chat ----
            "thread:get" => {
                let st = hub.st.lock();
                Ok(st.threads.iter().find(|t| t.id == as_str(&a)).map(|t| serde_json::to_value(t).unwrap()).unwrap_or(Value::Null))
            }
            "thread:expo" => {
                hub.set_expo(&s(&a, "id"), "", "");
                Ok(json!(true))
            }
            "thread:preview" => {
                hub.set_preview(&s(&a, "id"), &s(&a, "url"), "You");
                Ok(json!(true))
            }
            "thread:new" => {
                let ws = a["workspace"].as_str().map(String::from);
                let ag = a["agentId"].as_str().map(String::from);
                Ok(serde_json::to_value(hub.new_thread(ws, ag)).unwrap())
            }
            "thread:update" => Ok(hub.update_thread(&s(&a, "id"), &a["patch"]).map(|t| serde_json::to_value(t).unwrap()).unwrap_or(Value::Null)),
            "thread:duplicate" => Ok(serde_json::to_value(hub.duplicate_thread(&as_str(&a))?).unwrap()),
            "thread:delete" => {
                hub.delete_thread(&as_str(&a));
                Ok(json!({ "ok": true }))
            }
            "chat:send" => hub.send(SendArgs {
                thread_id: s(&a, "threadId"),
                agent_id: s(&a, "agentId"),
                text: s(&a, "text"),
                attachments: a["attachments"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect(),
                model: s(&a, "model"),
                effort: s(&a, "effort"),
                approval: s(&a, "approval"),
                skill: a["skill"].as_str().map(String::from),
            }),
            "team:send" => team::start(hub, team::TeamStart {
                thread_id: s(&a, "threadId"),
                agent_ids: a["agentIds"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect(),
                lead_id: s(&a, "leadId"),
                text: s(&a, "text"),
                picks: if a["picks"].is_object() { a["picks"].clone() } else { json!({}) },
            }),
            "team:stop" => Ok(json!({ "ok": team::stop(hub, &as_str(&a)) })),
            "team:running" => Ok(json!(hub.st.lock().team_runs.keys().cloned().collect::<Vec<_>>())),

            // ---- phone link and Colab ----
            "remote:status" => Ok(self.remote.status()),
            "remote:start" => Ok(self.remote.start().await),
            "remote:stop" => Ok(self.remote.stop(false)),
            "remote:rotate" => Ok(self.remote.rotate()),
            "remote:relay" => self.remote.set_relay(&a),
            "remote:paircode" => self.remote.pair_code().await,
            "remote:cloudkey" => Ok(json!({ "key": self.remote.cloud_key()? })),
            "remote:port" => self.remote.set_port(a.as_i64().unwrap_or(0)).await,
            "remote:tunnel" => {
                if a == true {
                    self.remote.start_tunnel()
                } else {
                    self.remote.stop_tunnel();
                    let v = self.remote.status();
                    self.send("push:remote", v.clone());
                    Ok(v)
                }
            }
            "remote:qr" => Ok(json!({ "svg": crate::remote::qr_svg(&as_str(&a).chars().take(600).collect::<String>()) })),
            "colab:status" => Ok(self.colab_status()),
            "colab:send" => self.colab_send().await,
            "colab:token" => {
                // A Claude token pasted by the user (from `claude setup-token`).
                static RE: once_cell::sync::Lazy<Regex> = once_cell::sync::Lazy::new(|| Regex::new(r"sk-ant-oat01-[A-Za-z0-9_-]{20,}").unwrap());
                let id = s(&a, "id");
                let joined: String = s(&a, "token").split_whitespace().collect();
                let tok = RE.find(&joined).map(|m| m.as_str().to_string()).ok_or("That is not a Claude token. It starts with sk-ant-oat01-.")?;
                if hub.st.lock().config.agent(&id).map(|x| x.provider != "claude").unwrap_or(true) {
                    return Err("That Claude account is gone.".into());
                }
                secret::set(&format!("colab:{id}"), &tok);
                match self.colab_send().await {
                    Ok(v) => Ok(v),
                    Err(e) => Ok(json!({ "saved": true, "error": e })),
                }
            }
            "colab:claude" => {
                let a2 = hub.st.lock().config.agent(&as_str(&a)).cloned().ok_or("That Claude account is gone.")?;
                Ok(self.open_console(&a2, "claude setup-token", "Sign in, then copy the token it prints and paste it into Drift."))
            }
            "colab:forget" => {
                secret::clear_prefix("colab:");
                {
                    let mut st = hub.st.lock();
                    st.config.colab_auto = false;
                    st.config.colab_sig.clear();
                    st.config.colab_tokens.clear();
                    st.config.save();
                }
                let _ = self.remote.send_vault(None).await;
                Ok(self.colab_status())
            }

            // ---- files ----
            "attach:saveImage" => {
                use base64::Engine;
                let dir = data_dir().join("attachments");
                let _ = std::fs::create_dir_all(&dir);
                let ext = s(&a, "ext");
                let ext = if Regex::new(r"^(png|jpe?g|gif|webp)$").unwrap().is_match(&ext) { ext } else { "png".into() };
                let data = s(&a, "data");
                let b = base64::engine::general_purpose::STANDARD.decode(data.split_once(',').map(|x| x.1).unwrap_or(&data)).map_err(|_| "Bad picture.")?;
                let f = dir.join(format!("pasted-{}.{ext}", now_ms()));
                std::fs::write(&f, b).map_err(|e| e.to_string())?;
                Ok(json!({ "path": f }))
            }
            "attach:screen" => crate::native::screenshot(&a).await,
            "voice:once" => crate::native::listen_once(&s(&a, "lang")).await,
            "file:preview" => Ok(file_preview(&s(&a, "path"), &s(&a, "cwd"))),

            // ---- accounts ----
            "usage:refresh" => {
                let ids = a.as_str().map(|x| vec![x.to_string()]);
                self.refresh_plans(ids).await;
                Ok(json!({ "ok": true }))
            }
            "abilities:scan" => {
                let (ag, ws) = {
                    let st = hub.st.lock();
                    (st.config.agent(&s(&a, "id")).cloned(), st.config.default_workspace.clone())
                };
                let Some(ag) = ag else { return Ok(json!({ "items": [] })) };
                let p = profile_dir(&ag.id);
                sync_shared(&ag, &p);
                let w = a["workspace"].as_str().filter(|x| !x.is_empty()).map(String::from).unwrap_or(ws);
                Ok(tokio::task::spawn_blocking(move || scan(&ag, &p, &w)).await.unwrap_or(json!({ "items": [] })))
            }
            "agent:stop" => {
                if a.is_object() {
                    hub.stop(&s(&a, "id"), a["threadId"].as_str());
                } else {
                    hub.stop(&as_str(&a), None);
                }
                Ok(json!({ "ok": true }))
            }
            "agent:stopAll" => {
                let ids: Vec<String> = hub.st.lock().team_runs.keys().cloned().collect();
                for id in ids {
                    team::stop(hub, &id);
                }
                hub.stop_all();
                Ok(json!({ "ok": true }))
            }
            "models:list" => self.models_list(&as_str(&a)).await,
            "agent:save" => {
                let clean = {
                    let mut st = hub.st.lock();
                    let n = st.config.agents.len();
                    let id = a["id"].as_str().filter(|x| !x.is_empty()).map(String::from).unwrap_or_else(|| uid("a_"));
                    let old_color = st.config.agent(&id).map(|x| x.color.clone());
                    let provider = s(&a, "provider");
                    let clean = Agent {
                        id: id.clone(),
                        name: Some(s(&a, "name").trim().to_string()).filter(|x| !x.is_empty()).unwrap_or("Agent".into()),
                        provider: if prov::IDS.contains(&provider.as_str()) { provider } else { "custom".into() },
                        account_label: s(&a, "accountLabel").trim().into(),
                        cli_path: s(&a, "cliPath").trim().into(),
                        model: s(&a, "model").trim().into(),
                        approval: Some(s(&a, "approval")).filter(|x| ["safe", "auto_edit", "full"].contains(&x.as_str())).unwrap_or("auto_edit".into()),
                        use_default_login: a["useDefaultLogin"] == true,
                        share_setup: a["shareSetup"] != false,
                        plain_output: a["plainOutput"] == true,
                        extra_args: s(&a, "extraArgs").trim().into(),
                        limits: Limits { tokens5h: a["limits"]["tokens5h"].as_f64().unwrap_or(0.0), tokens_week: a["limits"]["tokensWeek"].as_f64().unwrap_or(0.0) },
                        daily_prompts: a["dailyPrompts"].as_f64().unwrap_or(0.0).max(0.0).round() as i64,
                        color: a["color"].as_str().filter(|x| !x.is_empty()).map(String::from).or(old_color).unwrap_or_else(|| COLORS[n % COLORS.len()].into()),
                        cloud_env: Default::default(),
                    };
                    match st.config.agents.iter().position(|x| x.id == id) {
                        Some(i) => st.config.agents[i] = clean.clone(),
                        None => st.config.agents.push(clean.clone()),
                    }
                    st.config.save();
                    clean
                };
                hub.push_status();
                let me = self.clone();
                let id = clean.id.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    me.refresh_plans(Some(vec![id])).await;
                });
                Ok(serde_json::to_value(clean).unwrap())
            }
            "agent:delete" => {
                let id = as_str(&a);
                hub.stop(&id, None);
                {
                    let mut st = hub.st.lock();
                    st.config.agents.retain(|x| x.id != id);
                    st.config.save();
                }
                secret::set(&format!("colab:{id}"), "");
                hub.push_status();
                Ok(json!({ "ok": true }))
            }
            "agent:login" => {
                let ag = hub.st.lock().config.agent(&as_str(&a)).cloned().ok_or("That account is gone.")?;
                let cmd = prov::login_command(&ag.provider);
                if cmd.is_empty() {
                    return Err("This provider has no sign-in step.".into());
                }
                sync_shared(&ag, &profile_dir(&ag.id));
                let me = self.clone();
                let id = ag.id.clone();
                tokio::spawn(async move {
                    for secs in [45, 75] {
                        tokio::time::sleep(Duration::from_secs(secs)).await;
                        me.refresh_plans(Some(vec![id.clone()])).await;
                    }
                });
                Ok(self.open_console(&ag, cmd, prov::info(&ag.provider).login_hint))
            }
            "agent:usageConsole" => {
                let ag = hub.st.lock().config.agent(&as_str(&a)).cloned().ok_or("That account is gone.")?;
                let cmd = prov::usage_command(&ag.provider);
                if cmd.is_empty() {
                    return Err("No usage command for this provider.".into());
                }
                Ok(self.open_console(&ag, cmd, prov::info(&ag.provider).usage_hint))
            }
            "agent:check" => {
                let ag = hub.st.lock().config.agent(&as_str(&a)).cloned().ok_or("That account is gone.")?;
                let cli = prov::resolve_cli(&ag);
                let env = prov::profile_env(&ag, &profile_dir(&ag.id));
                let r = crate::planlimits::run_cli(&cli, &["--version"], &env, 20).await;
                Ok(if r.ok {
                    json!({ "ok": true, "text": crate::util::clip(r.out.trim(), 200) })
                } else if r.missing {
                    json!({ "ok": false, "text": format!("\"{cli}\" not found. {}", prov::info(&ag.provider).install) })
                } else {
                    json!({ "ok": false, "text": crate::util::clip(if r.err.is_empty() { &r.out } else { &r.err }, 400) })
                })
            }
            "agent:clearLimit" => {
                hub.st.lock().usage.clear_limit(&as_str(&a));
                hub.push_status();
                Ok(json!({ "ok": true }))
            }

            // ---- brain ----
            "brain:read" => {
                let n = as_str(&a);
                let st = hub.st.lock();
                let name = crate::brain::Brain::safe_name(&n)?;
                Ok(json!({ "name": n, "text": st.brain.read(&name) }))
            }
            "brain:write" => {
                hub.st.lock().brain.write(&s(&a, "name"), &s(&a, "text"))?;
                self.send("push:brain", Value::Null);
                Ok(json!({ "ok": true }))
            }
            "brain:list" => Ok(serde_json::to_value(hub.st.lock().brain.list()).unwrap()),
            "brain:graph" => {
                let st = hub.st.lock();
                let names: Vec<String> = st.config.agents.iter().map(|x| x.name.clone()).collect();
                Ok(st.brain.graph(&names))
            }
            "brain:newNote" => {
                let n = hub.st.lock().brain.new_note(&as_str(&a))?;
                self.send("push:brain", Value::Null);
                Ok(json!({ "name": n }))
            }
            "brain:addTask" => {
                let id = hub.st.lock().brain.add_task(as_str(&a).trim(), "You");
                self.send("push:brain", Value::Null);
                Ok(json!({ "id": id }))
            }
            "brain:summary" => Ok(hub.st.lock().brain.summary()),
            "brain:toggleTask" => {
                hub.st.lock().brain.complete_task(&as_str(&a), "You");
                self.send("push:brain", Value::Null);
                Ok(json!({ "ok": true }))
            }
            "brain:setDir" => {
                let d = as_str(&a);
                if d.is_empty() || !Path::new(&d).is_dir() {
                    return Err("Pick a folder.".into());
                }
                {
                    let mut st = hub.st.lock();
                    st.config.brain_dir = d.clone();
                    st.brain.set_dir(&d);
                    st.config.save();
                }
                self.send("push:brain", Value::Null);
                Ok(json!({ "dir": d }))
            }

            // ---- settings ----
            "config:set" => {
                let (gh_changed, upd) = {
                    let mut st = hub.st.lock();
                    if let Some(w) = a["defaultWorkspace"].as_str().filter(|w| !w.is_empty()) {
                        st.config.default_workspace = w.into();
                        let _ = std::fs::create_dir_all(w);
                    }
                    let mut gh = false;
                    let mut upd = false;
                    for (k, v) in a["settings"].as_object().into_iter().flatten() {
                        if setting_ok(k, v) {
                            st.config.settings.insert(k.clone(), v.clone());
                            gh |= k == "githubForAgents";
                            upd |= k == "autoUpdate" && v == true;
                        }
                    }
                    if let Some(t) = a["theme"].as_str().filter(|t| ["prism", "space", "warm"].contains(t)) {
                        st.config.theme = t.into();
                    }
                    st.config.save();
                    (gh, upd)
                };
                if gh_changed {
                    let me = self.clone();
                    tokio::spawn(async move { me.refresh_github(false).await });
                }
                if upd {
                    let me = self.clone();
                    tokio::spawn(async move { me.check_update(false).await });
                }
                Ok(serde_json::to_value(&hub.st.lock().config).unwrap())
            }
            "recent:add" => {
                let mut st = hub.st.lock();
                st.config.note_recent(&as_str(&a));
                st.config.save();
                Ok(json!(st.config.recent))
            }

            // ---- terminals in a chat ----
            "term:run" => Ok(self.shells.run(&s(&a, "id"), &s(&a, "cwd"), &s(&a, "command"), &s(&a, "threadId"))),
            "term:kill" => Ok(self.shells.kill(&as_str(&a))),
            "term:close" => Ok(self.shells.close(&as_str(&a))),

            "stats:get" => {
                let st = hub.st.lock();
                Ok(stats::stats(&st.threads, a["range"].as_str().unwrap_or("30d"), a["project"].as_str().unwrap_or(""), st.config.agents.len()))
            }
            "sys:info" => Ok(json!({
                "host": gethostname::gethostname().to_string_lossy(),
                "user": std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_default(),
                "platform": std::env::consts::OS,
            })),

            // ---- skills ----
            "skills:library" => Ok(skills::library()),
            "skills:install" => {
                let r = skills::install().await?;
                self.send("push:skills", skills::library());
                Ok(r)
            }
            "skills:toggle" => {
                skills::set_enabled(&s(&a, "name"), a["on"] == true);
                Ok(skills::library())
            }
            "skills:reindex" => {
                tokio::task::spawn_blocking(skills::reindex).await.map_err(|e| e.to_string())?;
                Ok(skills::library())
            }
            "skills:pick" => {
                let text = as_str(&a);
                let list = tokio::task::spawn_blocking(move || skills::pick(&text, 3)).await.unwrap_or_default();
                Ok(json!(list.into_iter().map(|(k, sc)| json!({ "name": k.name, "desc": k.desc, "cat": k.cat, "score": sc })).collect::<Vec<_>>()))
            }
            "skills:read" => {
                let k = skills::by_name(&as_str(&a)).ok_or("No such skill.")?;
                Ok(json!({ "name": k.name, "text": std::fs::read_to_string(&k.file).unwrap_or_default(), "file": k.file }))
            }

            // ---- GitHub ----
            "github:status" => Ok(self.refresh_github(a == true).await),
            "github:login" => {
                let me = self.clone();
                tokio::spawn(async move {
                    for secs in [20, 25, 45, 60] {
                        tokio::time::sleep(Duration::from_secs(secs)).await;
                        me.refresh_github(true).await;
                    }
                });
                let gh = if IS_WIN { crate::util::quote_cmd(&self.gh.gh) } else { self.gh.gh.clone() };
                Ok(open_terminal("GitHub", &format!("{gh} auth login --web --hostname github.com --git-protocol https"), "Press Enter, then finish GitHub sign-in in the browser. Close this window when it says Logged in.", &[]))
            }
            "github:logout" => {
                self.gh.logout().await?;
                Ok(self.refresh_github(true).await)
            }
            "github:setupGit" => self.gh.setup_git().await,
            "github:repos" => self.gh.repos().await,
            "github:clone" => {
                let ws = hub.st.lock().config.default_workspace.clone();
                self.gh.clone(s(&a, "name").trim(), &ws).await
            }
            "gh:folders" => {
                let st = hub.st.lock();
                let mut seen = HashSet::new();
                let list: Vec<String> = std::iter::once(st.config.default_workspace.clone())
                    .chain(st.config.recent.iter().cloned())
                    .chain(st.threads.iter().map(|t| t.workspace.clone()))
                    .filter(|w| !w.is_empty() && seen.insert(w.clone()) && Path::new(w).exists())
                    .take(30)
                    .collect();
                Ok(json!(list))
            }
            "git:info" => Ok(github::git_info(&as_str(&a)).await),
            "memory:get" => Ok(json!({ "text": crate::memory::get(&s(&a, "cwd")) })),
            "memory:set" => crate::memory::set(&s(&a, "cwd"), &s(&a, "text")).map(|_| json!({ "text": crate::memory::get(&s(&a, "cwd")) })),
            "memory:add" => crate::memory::add(&s(&a, "cwd"), &s(&a, "line")).map(|t| json!({ "text": t })),
            "alerts:status" => Ok(json!({ "phones": crate::webpush::count() })),
            "alerts:clear" => Ok(crate::webpush::unsubscribe("")),
            "alerts:test" => {
                crate::webpush::notify("Drift", "Alerts work. You will get one when a chat finishes.", "").await;
                Ok(json!({ "ok": true, "phones": crate::webpush::count() }))
            }
            "git:checkout" => github::git_checkout(&s(&a, "cwd"), s(&a, "branch").trim(), a["create"] == true).await,
            "git:init" => github::git_init(&as_str(&a)).await,
            n if n.starts_with("gh:") => {
                let r = Repo::new(&self.gh.gh, &s(&a, "cwd"))?;
                match n {
                    "gh:changes" => Ok(r.changes().await),
                    "gh:diff" => Ok(r.diff().await),
                    "gh:revert" => r.revert(&s(&a, "path")).await,
                    "gh:commitPush" => r.commit_push(&s(&a, "message"), a["push"] != false).await,
                    "gh:pull" => r.pull().await,
                    "gh:publish" => r.publish(&s(&a, "name"), a["isPrivate"] != false).await,
                    "gh:prs" => r.prs().await,
                    "gh:prCreate" => r.pr_create(&a).await,
                    "gh:prMerge" => r.pr_merge(a["n"].as_i64().unwrap_or(0), &s(&a, "method")).await,
                    "gh:issues" => r.issues().await,
                    "gh:issueCreate" => r.issue_create(&s(&a, "title"), &s(&a, "body")).await,
                    "gh:releases" => r.releases().await,
                    "gh:releaseCreate" => r.release_create(&a).await,
                    "gh:workflows" => r.workflows().await,
                    "gh:workflowRun" => r.workflow_run(&as_str(&a["id"]), &s(&a, "ref")).await,
                    "gh:runAct" => r.run_act(a["id"].as_i64().unwrap_or(0), &s(&a, "act")).await,
                    "gh:runLog" => r.run_log(a["id"].as_i64().unwrap_or(0)).await,
                    _ => Err(format!("Unknown call: {n}")),
                }
            }
            _ => Err(format!("Unknown call: {name}")),
        }
    }

    /// The models one account can use, each as { id, name, desc, efforts, def, pool? }, plus the
    /// account's effort levels. Every provider answers in the same shape.
    async fn models_list(&self, id: &str) -> R {
        let Some(ag) = self.hub.st.lock().config.agent(id).cloned() else { return Ok(json!({ "models": [], "efforts": [] })) };
        let p = prov::info(&ag.provider);
        let plain = |ids: Vec<String>, efforts: &[&str]| -> Vec<Value> { ids.into_iter().map(|m| json!({ "id": m, "name": m, "desc": "", "efforts": efforts, "def": "" })).collect() };
        if ag.provider != "antigravity" {
            let cat = efforts::catalog(&ag, &profile_dir(&ag.id));
            let models = cat["models"].as_array().cloned().unwrap_or_default();
            if models.is_empty() {
                return Ok(json!({ "models": plain(p.models.iter().map(|x| x.to_string()).collect(), &p.efforts), "efforts": p.efforts, "live": false }));
            }
            return Ok(json!({ "models": models, "efforts": cat["efforts"], "live": cat["live"] }));
        }
        if let Some((t, r)) = self.models.lock().get(id) {
            if now_ms() - t < 600_000 {
                return Ok(r.clone());
            }
        }
        let env = prov::profile_env(&ag, &profile_dir(&ag.id));
        let list = agy_models(&prov::resolve_cli(&ag), &env).await;
        let live = !list.is_empty();
        let ids: Vec<String> = if live { list } else { p.models.iter().map(|x| x.to_string()).collect() };
        let models: Vec<Value> = plain(ids, &[])
            .into_iter()
            .map(|mut m| {
                let pool = pool_of(m["id"].as_str().unwrap_or(""));
                let pool = if pool.is_empty() { "gemini" } else { pool };
                m["pool"] = json!(pool);
                m["desc"] = json!(if pool == "gemini" { "Uses the Gemini quota" } else { "Uses the Claude and GPT quota" });
                m
            })
            .collect();
        let r = json!({ "models": models, "efforts": [], "live": live });
        self.models.lock().insert(id.into(), (now_ms(), r.clone()));
        Ok(r)
    }
}

/// A file an agent made, for the chat: pictures as data URLs, anything else as its size.
pub fn file_preview(p: &str, cwd: &str) -> Value {
    use base64::Engine;
    if p.is_empty() {
        return json!({ "error": "No file." });
    }
    let base = if cwd.is_empty() { home() } else { PathBuf::from(cwd) };
    let full = base.join(p);
    let Ok(md) = std::fs::metadata(&full) else { return json!({ "missing": true, "path": full }) };
    if !md.is_file() {
        return json!({ "missing": true, "path": full });
    }
    let ext = full.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => "",
    };
    let mut out = json!({ "path": full, "size": md.len(), "ext": ext });
    if !mime.is_empty() && md.len() <= 6 * 1024 * 1024 {
        if let Ok(b) = std::fs::read(&full) {
            out["url"] = json!(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(b)));
        }
    }
    out
}

/// Opens a console window that shows a hint and runs one command with extra env.
pub fn open_terminal(title: &str, cmd: &str, hint: &str, env: &[(String, String)]) -> Value {
    let safe = |s: &str| s.chars().filter(|c| c.is_alphanumeric() || " .,:/()@-_".contains(*c)).collect::<String>();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let line = format!("/c start \"Drift - {}\" cmd /k \"echo {} & echo. & {}\"", safe(title), safe(hint), cmd);
        let mut c = std::process::Command::new("cmd");
        c.raw_arg(line);
        for (k, v) in env {
            c.env(k, v);
        }
        return match c.spawn() {
            Ok(_) => json!({ "ok": true }),
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        };
    }
    #[cfg(not(windows))]
    {
        let script = format!("echo '{}'; echo; {}; exec $SHELL", safe(hint), cmd);
        let tries: Vec<(&str, Vec<String>)> = if cfg!(target_os = "macos") {
            vec![("osascript", vec!["-e".into(), format!("tell application \"Terminal\" to do script \"{}\"", script.replace('"', "\\\""))])]
        } else {
            vec![("x-terminal-emulator", vec!["-e".into(), "sh".into(), "-c".into(), script.clone()]), ("gnome-terminal", vec!["--".into(), "sh".into(), "-c".into(), script.clone()])]
        };
        for (bin, args) in tries {
            let mut c = std::process::Command::new(bin);
            c.args(&args);
            for (k, v) in env {
                c.env(k, v);
            }
            if c.spawn().is_ok() {
                return json!({ "ok": true, "title": safe(title) });
            }
        }
        let envs: Vec<String> = env.iter().map(|(k, v)| format!("{k}=\"{v}\"")).collect();
        json!({ "ok": false, "manual": format!("{} {cmd}", envs.join(" ")).trim() })
    }
}
