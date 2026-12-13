//! Phone link: a small web app on the home network plus the relay, so a phone can see chats,
//! send messages (solo or team), stop runs and start suggested dev servers. Off until turned on.
//! Every request needs the pairing key; the phone gets it once from the QR code.
use crate::hub::Hub;
use crate::model::{Msg, Thread};
use crate::relay::{self, Handler, Link, Reply};
use crate::shells::Shells;
use crate::team;
use crate::util::{clip, data_dir, now_ms};
use axum::body::Body;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::Response;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::{Arc, Weak};
use std::time::Duration;
use tokio::sync::{broadcast, oneshot};

pub const BUILT_IN_RELAY: &str = "https://hivemind-relay.amirs3486j.workers.dev";
pub const CLOUD_NOTEBOOK: &str = "https://colab.research.google.com/github/amirsbck2027-ai/antigrav/blob/HEAD/colab/drift-cloud.ipynb";
const COOKIE: &str = "dr_key";
const MAX_BODY: usize = 9 * 1024 * 1024;

pub fn built_in_relay() -> String {
    std::env::var("DRIFT_RELAY_URL").unwrap_or_else(|_| BUILT_IN_RELAY.into()).trim().trim_end_matches('/').to_string()
}

static FILES: Lazy<HashMap<&'static str, (&'static [u8], &'static str)>> = Lazy::new(|| {
    let mut m: HashMap<&'static str, (&'static [u8], &'static str)> = HashMap::new();
    m.insert("/", (include_bytes!("../../app/phone/index.html"), "text/html; charset=utf-8"));
    m.insert("/app.js", (include_bytes!("../../app/phone/app.js"), "text/javascript; charset=utf-8"));
    m.insert("/app.css", (include_bytes!("../../app/phone/app.css"), "text/css; charset=utf-8"));
    m.insert("/manifest.json", (include_bytes!("../../app/phone/manifest.json"), "application/json"));
    m.insert("/icon.svg", (include_bytes!("../../app/phone/icon.svg"), "image/svg+xml"));
    m.insert("/icon-180.png", (include_bytes!("../../app/phone/icon-180.png"), "image/png"));
    m.insert("/icon-512.png", (include_bytes!("../../app/phone/icon-512.png"), "image/png"));
    m.insert("/logos.js", (include_bytes!("../../app/phone/logos.js"), "text/javascript; charset=utf-8"));
    m.insert("/markdown.js", (include_bytes!("../../app/phone/markdown.js"), "text/javascript; charset=utf-8"));
    m.insert("/sw.js", (include_bytes!("../../app/phone/sw.js"), "text/javascript; charset=utf-8"));
    m
});

fn new_key() -> String {
    use rand::RngCore;
    let mut b = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut b);
    relay::b64(&b)
}

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Reads a folder's GitHub origin from .git/config, without user names or tokens.
pub fn git_origin(dir: &str) -> String {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"\[remote "origin"\][^\[]*?url\s*=\s*(\S+)"#).unwrap());
    static OK: Lazy<Regex> = Lazy::new(|| Regex::new(r"^https://github\.com/[\w.-]+/[\w.-]+?(\.git)?$").unwrap());
    static CRED: Lazy<Regex> = Lazy::new(|| Regex::new(r"^https://[^@/]+@github\.com/").unwrap());
    let Ok(txt) = std::fs::read_to_string(Path::new(dir).join(".git").join("config")) else { return String::new() };
    let Some(c) = RE.captures(&txt) else { return String::new() };
    let mut u = c[1].trim().to_string();
    if let Some(r) = u.strip_prefix("git@github.com:") {
        u = format!("https://github.com/{r}");
    }
    u = CRED.replace(&u, "https://github.com/").to_string();
    if OK.is_match(&u) {
        u
    } else {
        String::new()
    }
}

/// What the phone needs from a message. Keeps payloads small.
pub fn slim_msg(m: &Value) -> Value {
    let s = |k: &str| m[k].as_str().unwrap_or("");
    if s("role") == "team" {
        let ev = m["events"].as_array().map(|a| a[a.len().saturating_sub(6)..].to_vec()).unwrap_or_default();
        return json!({
            "id": m["id"], "role": "team", "status": m["status"], "goal": clip(s("goal"), 400), "leadName": m["leadName"], "leadId": m["leadId"],
            "round": m["round"].as_i64().unwrap_or(0), "members": m["members"], "summary": clip(s("summary"), 1500), "error": m["error"],
            "direct": m["direct"].as_bool().unwrap_or(false), "events": ev, "etaAt": m["etaAt"],
            "tasks": m["tasks"].as_array().into_iter().flatten().map(|t| json!({ "id": t["id"], "title": t["title"], "agentName": t["agentName"], "agentId": t["agentId"], "color": t["color"], "status": t["status"], "check": t["check"].as_bool().unwrap_or(false), "fix": t["fix"].as_bool().unwrap_or(false) })).collect::<Vec<_>>(),
        });
    }
    let steps: Vec<Value> = m["steps"].as_array().map(|a| a[a.len().saturating_sub(5)..].to_vec()).unwrap_or_default().iter().map(|x| {
        let label = if x["type"] == "command" { x["command"].as_str().unwrap_or("").to_string() } else { [x["name"].as_str(), x["detail"].as_str()].iter().flatten().cloned().collect::<Vec<_>>().join(" ") };
        json!({ "kind": x["type"], "label": clip(&label, 90), "done": !x["output"].is_null(), "err": x["isError"].as_bool().unwrap_or(false) })
    }).collect();
    let team = if m["team"].is_object() { json!({ "phase": m["team"]["phase"], "taskId": m["team"]["taskId"], "taskTitle": m["team"]["taskTitle"] }) } else { Value::Null };
    json!({
        "id": m["id"], "role": m["role"], "text": clip(s("text"), 20000), "status": m["status"], "error": m["error"], "t": m["t"],
        "agentId": m["agentId"], "agentName": m["agentName"], "color": m["color"], "provider": m["provider"], "toName": m["toName"], "model": m["model"],
        "team": team, "steps": steps, "thinking": if s("status") == "running" { clip(s("thinking"), 300) } else { String::new() },
        "pics": if s("role") == "user" { m["attachments"].as_array().map(|a| a.iter().filter(|f| f.as_str().unwrap_or("").contains("phone-photo-")).count()).unwrap_or(0) } else { 0 },
    })
}

fn slim(m: &Msg) -> Value {
    slim_msg(&serde_json::to_value(m).unwrap_or(Value::Null))
}

/// Commands an AI offered to start in this chat (```drift-run blocks), newest first.
pub fn suggested_runs(t: &Thread) -> Vec<String> {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)```(?:drift|hivemind)-run[^\n]*\n(.*?)```").unwrap());
    let mut out = vec![];
    for m in t.messages.iter().rev().take(40) {
        if m.role != "assistant" {
            continue;
        }
        for c in RE.captures_iter(&m.text) {
            if let Some(l) = c[1].lines().map(str::trim).find(|l| !l.is_empty()) {
                out.push(l.to_string());
            }
        }
    }
    out
}

pub fn lan_urls(port: u16) -> Vec<Value> {
    static VPN: Lazy<Regex> = Lazy::new(|| Regex::new(r"^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.").unwrap());
    static VPN_NAME: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)tailscale|zerotier|wg").unwrap());
    let mut out: Vec<Value> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|i| !i.is_loopback() && i.ip().is_ipv4())
        .map(|i| {
            let ip = i.ip().to_string();
            let vpn = VPN.is_match(&ip) || VPN_NAME.is_match(&i.name);
            json!({ "kind": if vpn { "vpn" } else { "lan" }, "name": i.name, "url": format!("http://{ip}:{port}") })
        })
        .collect();
    out.sort_by_key(|u| u["kind"] != "lan");
    out
}

/// A QR code as an SVG path, for pairing links.
pub fn qr_svg(text: &str) -> String {
    use qrcodegen::{QrCode, QrCodeEcc};
    let Ok(q) = QrCode::encode_text(text, QrCodeEcc::Medium) else { return String::new() };
    let n = q.size();
    let mut d = String::new();
    for y in 0..n {
        for x in 0..n {
            if q.get_module(x, y) {
                d.push_str(&format!("M{x} {y}h1v1h-1z"));
            }
        }
    }
    format!(r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 {s} {s}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="{s}" height="{s}" fill="#fff"/><path d="{d}" fill="#000"/></svg>"##, s = n + 4)
}

#[derive(Default)]
struct Inner {
    server: Option<oneshot::Sender<()>>,
    listening: bool,
    error: String,
    link: Option<Arc<Link>>,
    bad: HashMap<String, (u32, i64)>,
    tunnel: Value,
    tunnel_kill: Option<oneshot::Sender<()>>,
    cloudflared: Option<Option<String>>,
    last_seen: i64,
    clients: usize,
    known_repos: Map<String, Value>,
    known_cloud: Value,
    known_threads: Vec<Value>,
    last_cache: i64,
    cache_gen: u64,
    agents_soon: bool,
}

pub type Hook = Box<dyn Fn(Value) + Send + Sync>;

pub struct Remote {
    pub hub: Arc<Hub>,
    pub shells: Option<Arc<Shells>>,
    pub cloud: bool,
    inner: Mutex<Inner>,
    sse: broadcast::Sender<String>,
    /// Status changed: the window gets push:remote.
    pub on_change: Hook,
    /// Cloud copy only: the relay's last snapshot, the logins from the computer, and "the computer is back".
    pub on_snapshot: Option<Hook>,
    pub on_logins: Option<Hook>,
    pub on_yield: Option<Hook>,
    /// Computer only: when the relay last saved logins for Colab.
    pub on_vault_at: Option<Hook>,
    /// Cloud copy only: called before a phone's message runs, to clone its project.
    pub before_send: Option<Box<dyn Fn(String) -> Reply + Send + Sync>>,
}

struct H(Weak<Remote>);

impl Handler for H {
    fn route(&self, method: String, path: String, body: Value) -> Reply {
        let me = self.0.upgrade();
        Box::pin(async move {
            match me {
                Some(r) => r.route(&method, &path, body).await,
                None => (503, json!({ "error": "Closing." })),
            }
        })
    }
    fn changed(&self) {
        if let Some(r) = self.0.upgrade() {
            r.changed();
        }
    }
    fn opened(&self) {
        if let Some(r) = self.0.upgrade() {
            r.cache_soon(Some(3000));
        }
    }
    fn cache(&self, snap: Value) {
        if let Some(r) = self.0.upgrade() {
            r.got_snapshot(snap);
        }
    }
    fn yielded(&self) {
        if let Some(r) = self.0.upgrade() {
            if let Some(h) = &r.on_yield {
                h(Value::Null);
            }
        }
    }
    fn vault(&self, d: Value) {
        let Some(r) = self.0.upgrade() else { return };
        let c = r.cfg();
        let (Some(sec), Some(room)) = (c["colabSecret"].as_str(), c["relayRoom"].as_str()) else { return };
        if let Some(v) = relay::open_vault(sec, room, &d) {
            if v["v"] == 1 {
                if let Some(h) = &r.on_logins {
                    h(v);
                }
            }
        }
    }
    fn vault_at(&self, at: i64) {
        if let Some(r) = self.0.upgrade() {
            if let Some(h) = &r.on_vault_at {
                h(json!(at));
            }
            r.changed();
        }
    }
    fn queued_seen(&self, id: &str) -> bool {
        self.0.upgrade().map(|r| r.cfg()["queuedIds"].get(id).is_some()).unwrap_or(false)
    }
    fn mark_queued(&self, id: &str) {
        if let Some(r) = self.0.upgrade() {
            r.edit(|c| {
                let now = now_ms();
                let mut ids = c["queuedIds"].as_object().cloned().unwrap_or_default();
                ids.retain(|_, t| now - t.as_i64().unwrap_or(0) < 8 * 86_400_000);
                ids.insert(id.into(), json!(now));
                c["queuedIds"] = Value::Object(ids);
            });
        }
    }
}

impl Remote {
    pub fn new(hub: Arc<Hub>, shells: Option<Arc<Shells>>, cloud: bool, on_change: Hook) -> Remote {
        Remote {
            hub,
            shells,
            cloud,
            inner: Mutex::new(Inner { tunnel: json!({ "state": "off", "url": "", "error": "" }), known_cloud: Value::Null, ..Default::default() }),
            sse: broadcast::channel(256).0,
            on_change,
            on_snapshot: None,
            on_logins: None,
            on_yield: None,
            on_vault_at: None,
            before_send: None,
        }
    }

    fn changed(&self) {
        (self.on_change)(self.status());
    }

    /// The remote settings, with keys made on first use.
    pub fn cfg(&self) -> Value {
        let mut st = self.hub.st.lock();
        let r = &mut st.config.remote;
        if !r.is_object() {
            *r = json!({});
        }
        let mut dirty = false;
        if r["key"].as_str().unwrap_or("").is_empty() {
            r["key"] = json!(new_key());
            dirty = true;
        }
        if r["port"].as_u64().is_none() {
            r["port"] = json!(7788);
        }
        if r["relayRoom"].as_str().unwrap_or("").is_empty() || r["relayKey"].as_str().unwrap_or("").is_empty() {
            r["relayRoom"] = json!(relay::new_room());
            r["relayKey"] = json!(relay::new_key());
            dirty = true;
        }
        let out = r.clone();
        if dirty && !self.cloud {
            st.config.save();
        }
        out
    }

    fn edit(&self, f: impl FnOnce(&mut Value)) {
        self.cfg();
        let mut st = self.hub.st.lock();
        f(&mut st.config.remote);
        if !self.cloud {
            st.config.save();
        }
    }

    pub fn relay_url(&self, r: &Value) -> String {
        let own = r["relayUrl"].as_str().unwrap_or("").trim_end_matches('/');
        if !own.is_empty() {
            return own.into();
        }
        if self.cloud {
            String::new()
        } else {
            built_in_relay()
        }
    }
    fn relay_on(&self, r: &Value) -> bool {
        r["relayOn"].as_bool().unwrap_or_else(|| !self.relay_url(r).is_empty())
    }
    fn relay_pair(&self, r: &Value) -> String {
        format!("{}/#r={}&k={}", self.relay_url(r), r["relayRoom"].as_str().unwrap_or(""), r["relayKey"].as_str().unwrap_or(""))
    }
    pub fn link(&self) -> Option<Arc<Link>> {
        self.inner.lock().link.clone()
    }

    fn start_relay(self: &Arc<Self>) {
        let r = self.cfg();
        self.stop_relay();
        let url = self.relay_url(&r);
        if !self.relay_on(&r) || url.is_empty() || !self.inner.lock().listening {
            return;
        }
        let link = Link::new(&url, r["relayRoom"].as_str().unwrap_or(""), r["relayKey"].as_str().unwrap_or(""), self.cloud, Arc::new(H(Arc::downgrade(self))));
        self.inner.lock().link = Some(link.clone());
        link.start();
    }

    fn stop_relay(&self) {
        let l = self.inner.lock().link.take();
        if let Some(l) = l {
            self.push_cache_to(&l);
            l.stop();
        }
    }

    // ---------- offline snapshot ----------
    fn snapshot(&self, n_threads: usize, n_msgs: usize, text_max: usize) -> Value {
        let state = self.state();
        let mut threads = Map::new();
        {
            let st = self.hub.st.lock();
            for t in state["threads"].as_array().into_iter().flatten().take(n_threads) {
                let Some(full) = st.threads.iter().find(|x| Some(x.id.as_str()) == t["id"].as_str()) else { continue };
                let msgs: Vec<Value> = full.messages[full.messages.len().saturating_sub(n_msgs)..].iter().map(|m| {
                    let mut s = slim(m);
                    if let Some(tx) = s["text"].as_str() {
                        if tx.chars().count() > text_max {
                            s["text"] = json!(clip(tx, text_max));
                        }
                    }
                    s
                }).collect();
                threads.insert(full.id.clone(), json!({ "id": full.id, "title": full.title, "workspace": full.workspace, "team": full.team, "messages": msgs }));
            }
        }
        let mut state = state;
        if let Some(a) = state["agents"].as_array_mut() {
            for x in a {
                x["state"] = json!("offline");
                x["lastLine"] = json!("");
            }
        }
        json!({ "v": 1, "at": now_ms(), "state": state, "threads": threads, "repos": self.repos(), "cloud": self.cloud_info(), "by": if self.cloud { "cloud" } else { "pc" } })
    }

    fn got_snapshot(self: &Arc<Self>, snap: Value) {
        if snap["v"] != 1 {
            return;
        }
        {
            let mut i = self.inner.lock();
            for (k, v) in snap["repos"].as_object().into_iter().flatten() {
                if v.as_str().map(|s| s.starts_with("https://github.com/")).unwrap_or(false) {
                    i.known_repos.insert(k.clone(), v.clone());
                }
            }
            if self.cloud && snap["cloud"]["notebook"].is_string() {
                i.known_cloud = json!({ "notebook": snap["cloud"]["notebook"] });
            }
        }
        if self.cloud {
            if let Some(list) = snap["state"]["threads"].as_array() {
                let st = self.hub.st.lock();
                let known: Vec<Value> = list.iter().filter(|t| t["id"].is_string()).take(200).map(|t| {
                    let id = t["id"].as_str().unwrap_or("");
                    json!({ "id": id, "title": clip(t["title"].as_str().unwrap_or("Chat"), 120), "updated": t["updated"].as_i64().unwrap_or(0),
                        "workspace": t["workspace"].as_str().unwrap_or(""), "pinned": t["pinned"].as_bool().unwrap_or(false), "agentId": t["agentId"],
                        "team": t["team"].as_bool().unwrap_or(false), "running": false,
                        "away": !st.threads.iter().any(|x| x.id == id) || t["away"].as_bool().unwrap_or(false) })
                }).collect();
                drop(st);
                self.inner.lock().known_threads = known;
            }
        }
        if let Some(h) = &self.on_snapshot {
            h(snap.clone());
        }
        let threads: Vec<Value> = snap["threads"].as_object().map(|m| m.values().cloned().collect()).unwrap_or_default();
        if self.hub.merge_threads(&Value::Array(threads)) > 0 {
            self.cache_soon(Some(5000));
        }
    }

    /// The GitHub address of each chat's folder, so the Colab copy can clone it.
    pub fn repos(&self) -> Map<String, Value> {
        let mut out = self.inner.lock().known_repos.clone();
        let wss: Vec<String> = self.hub.st.lock().threads.iter().take(40).map(|t| t.workspace.clone()).collect();
        for ws in wss {
            if ws.is_empty() || out.contains_key(&ws) {
                continue;
            }
            let u = git_origin(&ws);
            if !u.is_empty() {
                out.insert(ws, json!(u));
            }
        }
        out
    }

    fn cloud_info(&self) -> Value {
        if self.cloud {
            return self.inner.lock().known_cloud.clone();
        }
        let r = self.cfg();
        json!({ "notebook": r["cloudNotebook"].as_str().filter(|s| !s.is_empty()).unwrap_or(CLOUD_NOTEBOOK) })
    }

    /// What Drift in Colab needs: the relay address and this room's key, plus a secret for the logins.
    pub fn cloud_key(&self) -> Result<String, String> {
        let mut r = self.cfg();
        let url = self.relay_url(&r);
        if url.is_empty() {
            return Err("Turn on the relay first.".into());
        }
        if r["colabSecret"].as_str().unwrap_or("").is_empty() {
            let s = relay::new_key();
            self.edit(|c| c["colabSecret"] = json!(s));
            r = self.cfg();
        }
        let j = json!({ "v": 1, "u": url, "r": r["relayRoom"], "k": r["relayKey"], "c": r["colabSecret"] });
        Ok(relay::b64(j.to_string().as_bytes()))
    }

    /// Leaves the AI logins on the relay, sealed for Colab only. None removes them.
    pub async fn send_vault(&self, logins: Option<Value>) -> Result<i64, String> {
        let link = self.link().filter(|l| l.is_on()).ok_or("Turn on the relay first, and wait until it says Connected.")?;
        let Some(mut v) = logins else { return link.push_vault(None).await };
        self.cloud_key()?;
        let r = self.cfg();
        v["v"] = json!(1);
        v["at"] = json!(now_ms());
        link.push_vault(Some(relay::seal_vault(r["colabSecret"].as_str().unwrap_or(""), r["relayRoom"].as_str().unwrap_or(""), &v))).await
    }

    fn push_cache_to(&self, l: &Arc<Link>) -> bool {
        if !l.is_on() {
            return false;
        }
        for (n, m, x) in [(12, 30, 6000), (8, 20, 3000), (5, 12, 1500), (3, 6, 800), (0, 0, 0)] {
            if l.push_cache(&self.snapshot(n, m, x)) {
                return true;
            }
        }
        false
    }

    pub fn push_cache(&self) -> bool {
        match self.link() {
            Some(l) => self.push_cache_to(&l),
            None => false,
        }
    }

    /// Keep the relay's copy fresh, at most about once a minute (Colab: within seconds).
    pub fn cache_soon(self: &Arc<Self>, wait: Option<i64>) {
        let wait = wait.unwrap_or(if self.cloud { 2000 } else { 60_000 });
        let gen = {
            let mut i = self.inner.lock();
            i.cache_gen += 1;
            i.cache_gen
        };
        if wait == 0 {
            self.inner.lock().last_cache = now_ms();
            self.push_cache();
            return;
        }
        let last = self.inner.lock().last_cache;
        let due = (if self.cloud { 1000 } else { 5000 }).max(last + wait - now_ms());
        let me = self.clone();
        let Ok(rt) = tokio::runtime::Handle::try_current() else { return };
        rt.spawn(async move {
            tokio::time::sleep(Duration::from_millis(due as u64)).await;
            if me.inner.lock().cache_gen != gen {
                return;
            }
            me.inner.lock().last_cache = now_ms();
            let m2 = me.clone();
            let _ = tokio::task::spawn_blocking(move || m2.push_cache()).await;
        });
    }

    /// A short code for a phone that opens the relay page by itself.
    pub async fn pair_code(&self) -> Result<Value, String> {
        let r = self.cfg();
        let url = self.relay_url(&r);
        if url.is_empty() || !self.link().map(|l| l.is_on()).unwrap_or(false) {
            return Err("Turn on the relay first, and wait until it says Connected.".into());
        }
        let code = relay::new_pair_code();
        let data = json!({ "r": r["relayRoom"], "k": r["relayKey"] });
        let c2 = code.clone();
        let (id, blob) = tokio::task::spawn_blocking(move || relay::pair_seal(&c2, &data)).await.map_err(|e| e.to_string())?;
        let res = reqwest::Client::new().post(format!("{url}/api/pair")).json(&json!({ "id": id, "blob": blob })).timeout(Duration::from_secs(20)).send().await.map_err(|e| e.to_string())?;
        let status = res.status().as_u16();
        let j: Value = res.json().await.unwrap_or(Value::Null);
        if !(200..300).contains(&status) {
            return Err(if status == 404 { "This relay is older and has no pairing codes yet. Deploy the relay again.".into() } else { j["error"].as_str().map(String::from).unwrap_or(format!("The relay answered {status}.")) });
        }
        Ok(json!({ "code": format!("{}-{}", &code[..4], &code[4..]), "expires": j["expires"].as_i64().unwrap_or(now_ms() + 600_000), "url": url }))
    }

    pub fn set_relay(self: &Arc<Self>, a: &Value) -> Result<Value, String> {
        if let Some(u) = a["url"].as_str() {
            let u = u.trim().trim_end_matches('/').to_string();
            static OK: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^https://[a-z0-9.-]+(:\d+)?$|^http://(127\.0\.0\.1|localhost)(:\d+)?$").unwrap());
            if !u.is_empty() && !OK.is_match(&u) {
                return Err("Use the relay address, like https://drift-relay.you.workers.dev".into());
            }
            self.edit(|c| c["relayUrl"] = json!(u));
        }
        if a["on"] == true && self.relay_url(&self.cfg()).is_empty() {
            return Err("Paste your relay address first.".into());
        }
        if let Some(on) = a["on"].as_bool() {
            self.edit(|c| c["relayOn"] = json!(on));
        }
        self.start_relay();
        self.changed();
        Ok(self.status())
    }

    pub fn status(&self) -> Value {
        let r = self.cfg();
        let i = self.inner.lock();
        let port = r["port"].as_u64().unwrap_or(7788) as u16;
        let k = r["key"].as_str().unwrap_or("");
        let mut urls: Vec<Value> = if i.listening { lan_urls(port).into_iter().map(|mut u| { u["pair"] = json!(format!("{}/?k={k}", u["url"].as_str().unwrap_or(""))); u }).collect() } else { vec![] };
        if let Some(t) = i.tunnel["url"].as_str().filter(|s| !s.is_empty()) {
            urls.insert(0, json!({ "kind": "tunnel", "name": "Anywhere (Cloudflare)", "url": t, "pair": format!("{t}/?k={k}") }));
        }
        let l = i.link.clone();
        if i.listening && l.as_ref().map(|l| l.is_on()).unwrap_or(false) {
            urls.insert(0, json!({ "kind": "relay", "name": "Anywhere (relay)", "url": self.relay_url(&r), "pair": self.relay_pair(&r) }));
        }
        for u in urls.iter_mut() {
            u["qr"] = json!(qr_svg(u["pair"].as_str().unwrap_or("")));
        }
        json!({
            "on": i.listening, "port": port, "urls": urls, "error": i.error, "clients": i.clients + l.as_ref().map(|l| l.phones()).unwrap_or(0), "lastSeen": i.last_seen,
            "relay": { "on": self.relay_on(&r), "url": r["relayUrl"].as_str().unwrap_or(""), "builtIn": if self.cloud { String::new() } else { built_in_relay() },
                "state": l.as_ref().map(|l| l.state()).unwrap_or("off".into()), "error": l.as_ref().map(|l| l.error()).unwrap_or_default(),
                "phones": l.as_ref().map(|l| l.phones()).unwrap_or(0), "vaultAt": l.as_ref().and_then(|l| l.vault_at()) },
            "tunnel": i.tunnel, "cloudflared": i.cloudflared.clone().flatten(), "cloudNotebook": r["cloudNotebook"].as_str().filter(|s| !s.is_empty()).unwrap_or(CLOUD_NOTEBOOK),
        })
    }

    pub async fn start(self: &Arc<Self>) -> Value {
        self.edit(|c| c["on"] = json!(true));
        if self.inner.lock().listening {
            return self.status();
        }
        self.inner.lock().error.clear();
        let port = self.cfg()["port"].as_u64().unwrap_or(7788) as u16;
        match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
            Err(e) => {
                self.inner.lock().error = if e.kind() == std::io::ErrorKind::AddrInUse { format!("Port {port} is in use. Pick another port.") } else { e.to_string() };
            }
            Ok(listener) => {
                let (tx, rx) = oneshot::channel::<()>();
                let app = axum::Router::new().fallback(handle).with_state(self.clone());
                tokio::spawn(async move {
                    let _ = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).with_graceful_shutdown(async { let _ = rx.await; }).await;
                });
                let mut i = self.inner.lock();
                i.server = Some(tx);
                i.listening = true;
            }
        }
        self.find_cloudflared();
        self.start_relay();
        self.changed();
        self.status()
    }

    pub fn stop(self: &Arc<Self>, keep_setting: bool) -> Value {
        if !keep_setting {
            self.edit(|c| c["on"] = json!(false));
        }
        self.stop_tunnel();
        self.stop_relay();
        {
            let mut i = self.inner.lock();
            if let Some(s) = i.server.take() {
                let _ = s.send(());
            }
            i.listening = false;
            i.clients = 0;
        }
        let _ = self.sse.send("__close".into());
        self.changed();
        self.status()
    }

    /// New keys: every paired phone must pair again.
    pub fn rotate(self: &Arc<Self>) -> Value {
        self.edit(|c| {
            c["key"] = json!(new_key());
            c["relayRoom"] = json!(relay::new_room());
            c["relayKey"] = json!(relay::new_key());
            c["colabSecret"] = json!(relay::new_key());
        });
        if self.link().is_some() {
            self.start_relay();
        }
        let _ = self.sse.send("__close".into());
        self.changed();
        self.status()
    }

    pub async fn set_port(self: &Arc<Self>, port: i64) -> Result<Value, String> {
        if !(1024..=65535).contains(&port) {
            return Err("Port must be 1024 to 65535.".into());
        }
        self.edit(|c| c["port"] = json!(port));
        if self.inner.lock().listening {
            self.stop(true);
            return Ok(self.start().await);
        }
        Ok(self.status())
    }

    fn find_cloudflared(&self) {
        let mut i = self.inner.lock();
        if i.cloudflared.is_none() {
            i.cloudflared = Some(crate::util::which("cloudflared").map(|p| p.to_string_lossy().to_string()));
        }
    }

    pub fn start_tunnel(self: &Arc<Self>) -> Result<Value, String> {
        if !self.inner.lock().listening {
            return Err("Turn the phone link on first.".into());
        }
        let Some(cf) = self.inner.lock().cloudflared.clone().flatten() else { return Err("Install cloudflared to reach Drift from anywhere.".into()) };
        if self.inner.lock().tunnel_kill.is_some() {
            return Ok(self.status());
        }
        let port = self.cfg()["port"].as_u64().unwrap_or(7788);
        let mut c = crate::util::command(&cf);
        c.args(["tunnel", "--no-autoupdate", "--url", &format!("http://127.0.0.1:{port}")]).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).stdin(std::process::Stdio::null()).kill_on_drop(true);
        let mut child = c.spawn().map_err(|e| e.to_string())?;
        let (tx, rx) = oneshot::channel::<()>();
        {
            let mut i = self.inner.lock();
            i.tunnel = json!({ "state": "starting", "url": "", "error": "" });
            i.tunnel_kill = Some(tx);
        }
        let me = self.clone();
        let out = child.stdout.take();
        let err = child.stderr.take();
        tokio::spawn(async move {
            use tokio::io::AsyncBufReadExt;
            static URL: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)https://[a-z0-9-]+\.trycloudflare\.com").unwrap());
            let (ltx, mut lrx) = tokio::sync::mpsc::unbounded_channel::<String>();
            for r in [out.map(|o| Box::new(o) as Box<dyn tokio::io::AsyncRead + Unpin + Send>), err.map(|o| Box::new(o) as Box<dyn tokio::io::AsyncRead + Unpin + Send>)].into_iter().flatten() {
                let ltx = ltx.clone();
                tokio::spawn(async move {
                    let mut lines = tokio::io::BufReader::new(r).lines();
                    while let Ok(Some(l)) = lines.next_line().await {
                        let _ = ltx.send(l);
                    }
                });
            }
            drop(ltx);
            let mut rx = rx;
            loop {
                tokio::select! {
                    _ = &mut rx => { let _ = child.kill().await; break; }
                    l = lrx.recv() => match l {
                        Some(l) => if let Some(m) = URL.find(&l) {
                            let mut i = me.inner.lock();
                            if i.tunnel["url"] == "" { i.tunnel = json!({ "state": "on", "url": m.as_str(), "error": "" }); drop(i); me.changed(); }
                        },
                        None => { let _ = child.wait().await; break; }
                    }
                }
            }
            let mut i = me.inner.lock();
            if i.tunnel_kill.is_some() {
                i.tunnel_kill = None;
                let had = i.tunnel["url"] != "";
                i.tunnel = json!({ "state": "off", "url": "", "error": if had { "" } else { "The tunnel closed before it was ready." } });
                drop(i);
                me.changed();
            }
        });
        self.changed();
        Ok(self.status())
    }

    pub fn stop_tunnel(&self) {
        let mut i = self.inner.lock();
        if let Some(k) = i.tunnel_kill.take() {
            let _ = k.send(());
        }
        i.tunnel = json!({ "state": "off", "url": "", "error": "" });
    }

    // ---------- events from the hub ----------
    /// Called with every push the hub sends to the window. Never locks the hub inline.
    pub fn on_push(self: &Arc<Self>, ch: &str, v: &Value) {
        let (live, link) = {
            let i = self.inner.lock();
            (i.listening, i.link.clone())
        };
        if ch == "push:msg" {
            self.alert(v);
        }
        if !live {
            return;
        }
        match ch {
            "push:msg" => {
                let done = v["msg"]["status"].as_str().map(|s| s != "running").unwrap_or(false);
                self.broadcast("msg", json!({ "threadId": v["threadId"], "msg": slim_msg(&v["msg"]) }));
                if link.is_some() && done {
                    self.cache_soon(None);
                }
            }
            "push:threads" => {
                let me = self.clone();
                if let Ok(rt) = tokio::runtime::Handle::try_current() {
                    rt.spawn(async move {
                        let t = me.threads();
                        me.broadcast("threads", t);
                        if me.link().is_some() {
                            me.cache_soon(None);
                        }
                    });
                }
            }
            "push:expo" | "push:preview" => self.broadcast(&ch[5..], v.clone()),
            "push:agents" => {
                if self.inner.lock().agents_soon {
                    return;
                }
                self.inner.lock().agents_soon = true;
                let me = self.clone();
                if let Ok(rt) = tokio::runtime::Handle::try_current() {
                    rt.spawn(async move {
                        tokio::time::sleep(Duration::from_millis(400)).await;
                        me.inner.lock().agents_soon = false;
                        let a = me.agents();
                        me.broadcast("agents", a);
                    });
                }
            }
            _ => {}
        }
    }

    /// A phone alert when a chat or a team run finishes. Each message alerts once.
    fn alert(self: &Arc<Self>, v: &Value) {
        static SEEN: Lazy<Mutex<std::collections::VecDeque<String>>> = Lazy::new(|| Mutex::new(Default::default()));
        let m = &v["msg"];
        let st = m["status"].as_str().unwrap_or("");
        let role = m["role"].as_str().unwrap_or("");
        let solo = role == "assistant" && m["team"].is_null();
        if !(solo || role == "team") || !["done", "error"].contains(&st) || crate::webpush::count() == 0 {
            return;
        }
        if self.hub.st.lock().config.settings.get("phoneAlerts") == Some(&Value::Bool(false)) {
            return;
        }
        let id = m["id"].as_str().unwrap_or("").to_string();
        {
            let mut s = SEEN.lock();
            if s.contains(&id) {
                return;
            }
            s.push_back(id);
            if s.len() > 500 {
                s.pop_front();
            }
        }
        let tid = v["threadId"].as_str().unwrap_or("").to_string();
        let chat = self.hub.st.lock().threads.iter().find(|t| t.id == tid).map(|t| t.title.clone()).unwrap_or_default();
        let who = if role == "team" { "Team".to_string() } else { m["agentName"].as_str().unwrap_or("Drift").to_string() };
        let title = if st == "error" { format!("{who} hit a problem") } else { format!("{who} finished") };
        let text = if role == "team" { m["summary"].as_str().unwrap_or(m["goal"].as_str().unwrap_or("")) } else if st == "error" { m["error"].as_str().unwrap_or("") } else { m["text"].as_str().unwrap_or("") };
        let body = format!("{}{}", if chat.is_empty() { String::new() } else { format!("{chat}: ") }, clip(text.trim(), 140));
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            rt.spawn(async move { crate::webpush::notify(&title, &body, &tid).await });
        }
    }

    fn broadcast(self: &Arc<Self>, ev: &str, data: Value) {
        if let Some(l) = self.link().filter(|l| l.is_on()) {
            l.event(ev, data.clone());
        }
        if self.sse.receiver_count() > 0 {
            let _ = self.sse.send(format!("event: {ev}\ndata: {data}\n\n"));
        }
    }

    // ---------- what the phone sees ----------
    pub fn threads(&self) -> Value {
        let own = Hub::thread_list(&self.hub.st.lock());
        let mut list: Vec<Value> = own.as_array().cloned().unwrap_or_default().into_iter().filter(|t| t["empty"] != true).collect();
        if self.cloud {
            let ids: Vec<String> = list.iter().filter_map(|t| t["id"].as_str().map(String::from)).collect();
            for t in &self.inner.lock().known_threads {
                if !ids.iter().any(|i| Some(i.as_str()) == t["id"].as_str()) {
                    let mut t = t.clone();
                    t["away"] = json!(true);
                    list.push(t);
                }
            }
        }
        list.sort_by_key(|t| -t["updated"].as_i64().unwrap_or(0));
        list.truncate(200);
        Value::Array(list)
    }

    pub fn agents(&self) -> Value {
        let st = self.hub.st.lock();
        let v = Hub::agent_status(&st);
        Value::Array(v.as_array().into_iter().flatten().map(|a| json!({
            "id": a["id"], "name": a["name"], "provider": a["provider"], "color": a["color"], "state": a["state"],
            "lastLine": clip(a["lastLine"].as_str().unwrap_or(""), 120), "threadId": a["threadId"],
            "models": st.config.agent(a["id"].as_str().unwrap_or("")).map(phone_models).unwrap_or(Value::Null),
        })).collect())
    }

    pub fn state(&self) -> Value {
        let caveman = self.hub.st.lock().config.s_str("caveman").to_string();
        let host = if self.cloud { "Google Colab".to_string() } else { gethostname::gethostname().to_string_lossy().to_string() };
        json!({ "agents": self.agents(), "threads": self.threads(), "caveman": caveman, "host": host, "cloud": self.cloud })
    }

    /// One request from a paired phone, over the home network or the relay.
    pub async fn route(self: &Arc<Self>, method: &str, p: &str, body: Value) -> (u16, Value) {
        if method == "GET" {
            if p == "/api/state" {
                return (200, self.state());
            }
            static TH: Lazy<Regex> = Lazy::new(|| Regex::new(r"^/api/thread/([\w-]+)$").unwrap());
            if let Some(c) = TH.captures(p) {
                let st = self.hub.st.lock();
                let Some(t) = st.threads.iter().find(|t| t.id == c[1]) else { return (404, json!({ "error": "Chat not found." })) };
                let msgs: Vec<Value> = t.messages[t.messages.len().saturating_sub(60)..].iter().map(slim).collect();
                return (200, json!({ "id": t.id, "title": t.title, "workspace": t.workspace, "team": t.team, "expo": t.expo, "preview": t.preview, "messages": msgs }));
            }
            return (404, json!({ "error": "Not found" }));
        }
        if method != "POST" {
            return (405, json!({ "error": "Method not allowed" }));
        }
        if let (Some(f), "/api/send") = (&self.before_send, p) {
            if let Some(tid) = body["threadId"].as_str() {
                f(tid.to_string()).await;
            }
        }
        match self.action(p, if body.is_object() { body } else { json!({}) }) {
            Ok(v) => (200, v),
            Err(e) => (400, json!({ "error": e })),
        }
    }

    /// Photos from the phone: up to 4 pictures, 4 MB each, saved as files the AI can open.
    fn save_photos(&self, list: &Value) -> Vec<String> {
        use base64::Engine;
        static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$").unwrap());
        let dir = data_dir().join("attachments");
        let _ = std::fs::create_dir_all(&dir);
        let mut out = vec![];
        for (i, d) in list.as_array().into_iter().flatten().take(4).enumerate() {
            let Some(c) = d.as_str().and_then(|s| RE.captures(s)) else { continue };
            let Ok(buf) = base64::engine::general_purpose::STANDARD.decode(&c[2]) else { continue };
            if buf.is_empty() || buf.len() > 4 * 1024 * 1024 {
                continue;
            }
            let ext = if &c[1] == "jpeg" { "jpg" } else { &c[1] };
            let f = dir.join(format!("phone-photo-{}-{i}.{ext}", now_ms()));
            if std::fs::write(&f, buf).is_ok() {
                out.push(f.to_string_lossy().to_string());
            }
        }
        out
    }

    fn action(self: &Arc<Self>, p: &str, b: Value) -> Result<Value, String> {
        let hub = &self.hub;
        let s = |k: &str| b[k].as_str().unwrap_or("").to_string();
        match p {
            "/api/send" => {
                let text: String = s("text").trim().chars().take(20000).collect();
                if text.is_empty() {
                    return Err("Type a message first.".into());
                }
                let exists = { let st = hub.st.lock(); st.threads.iter().find(|t| t.id == s("threadId")).map(|t| t.agent_id.clone()) };
                let (tid, t_agent) = match exists {
                    Some(a) => (s("threadId"), a),
                    None => {
                        let t = hub.new_thread(None, b["agentId"].as_str().map(String::from));
                        hub.push_threads(&hub.st.lock());
                        (t.id, t.agent_id)
                    }
                };
                let photos = self.save_photos(&b["images"]);
                if b["mode"] == "team" {
                    let ids: Vec<String> = b["agentIds"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect();
                    let with = if photos.is_empty() { text } else { format!("{text}\n\nPhotos from my phone:\n{}", photos.iter().map(|f| format!("- {f}")).collect::<Vec<_>>().join("\n")) };
                    team::start(hub, team::TeamStart { thread_id: tid.clone(), agent_ids: ids, lead_id: s("leadId"), text: with, picks: json!({}) })?;
                } else {
                    let agent = if s("agentId").is_empty() { t_agent.unwrap_or_default() } else { s("agentId") };
                    let model: String = s("model").chars().take(80).collect();
                    hub.send(crate::hub::SendArgs { thread_id: tid.clone(), agent_id: agent, text, attachments: photos, model, effort: s("effort"), approval: String::new(), skill: None })?;
                }
                Ok(json!({ "ok": true, "threadId": tid }))
            }
            "/api/stop" => {
                let tid = s("threadId");
                if !hub.st.lock().threads.iter().any(|t| t.id == tid) {
                    return Err("Chat not found.".into());
                }
                team::stop(hub, &tid);
                hub.stop_thread(&tid);
                Ok(json!({ "ok": true }))
            }
            "/api/stopAll" => {
                let ids: Vec<String> = hub.st.lock().team_runs.keys().cloned().collect();
                for id in ids {
                    team::stop(hub, &id);
                }
                hub.stop_all();
                Ok(json!({ "ok": true }))
            }
            "/api/run" => {
                let tid = s("threadId");
                let (ws, ok) = {
                    let st = hub.st.lock();
                    let Some(t) = st.threads.iter().find(|t| t.id == tid) else { return Err("Chat not found.".into()) };
                    let cmd = s("command").trim().to_string();
                    let ws = st.ws_map.get(&t.workspace).cloned().unwrap_or(t.workspace.clone());
                    (ws, !cmd.is_empty() && suggested_runs(t).contains(&cmd))
                };
                if !ok {
                    return Err("That command was not suggested in this chat.".into());
                }
                let Some(sh) = &self.shells else { return Err("Start it from your computer. Colab has no terminal for this.".into()) };
                let id = format!("{tid}-p{}", crate::util::radix36(now_ms() as u64));
                let cmd = s("command").trim().to_string();
                let r = sh.run(&id, &ws, &cmd, &tid);
                if let Some(e) = r["error"].as_str() {
                    return Err(e.into());
                }
                hub.send_ev("push:termNew", json!({ "id": id, "threadId": tid, "cwd": r["cwd"].as_str().unwrap_or(&ws), "command": cmd }));
                Ok(json!({ "ok": true }))
            }
            "/api/push/key" => Ok(json!({ "key": crate::webpush::public_key(), "phones": crate::webpush::count() })),
            "/api/push/subscribe" => crate::webpush::subscribe(&b["sub"]),
            "/api/push/unsubscribe" => if s("endpoint").is_empty() { Err("No push address.".into()) } else { Ok(crate::webpush::unsubscribe(&s("endpoint"))) },
            "/api/expo/clear" => {
                hub.set_expo(&s("threadId"), "", "");
                Ok(json!({ "ok": true }))
            }
            _ => Err("Unknown action".into()),
        }
    }

    fn locked(&self, ip: &str) -> bool {
        self.inner.lock().bad.get(ip).map(|b| b.0 >= 10 && b.1 > now_ms()).unwrap_or(false)
    }
    fn strike(&self, ip: &str) {
        let mut i = self.inner.lock();
        let now = now_ms();
        let b = i.bad.entry(ip.into()).or_insert((0, 0));
        if b.1 < now {
            b.0 = 0;
        }
        b.0 += 1;
        b.1 = now + 600_000;
    }
}

// ---------- http ----------
fn head(code: u16, kind: &str, body: Body) -> Response {
    let mut r = Response::new(body);
    *r.status_mut() = StatusCode::from_u16(code).unwrap_or(StatusCode::OK);
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_str(kind).unwrap());
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("X-Frame-Options", HeaderValue::from_static("DENY"));
    h.insert("X-Content-Type-Options", HeaderValue::from_static("nosniff"));
    h.insert("Referrer-Policy", HeaderValue::from_static("no-referrer"));
    h.insert("Content-Security-Policy", HeaderValue::from_static("default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'"));
    r
}
fn jsonr(code: u16, v: Value) -> Response {
    head(code, "application/json", Body::from(v.to_string()))
}

fn key_of(h: &HeaderMap, q: &str) -> String {
    let from_q = q.split('&').find_map(|kv| kv.strip_prefix("k=")).map(|v| v.replace("%2D", "-").replace("%5F", "_"));
    if let Some(k) = from_q {
        return k;
    }
    if let Some(k) = h.get("x-hive-key").or(h.get("x-drift-key")).and_then(|v| v.to_str().ok()) {
        return k.into();
    }
    h.get(header::COOKIE).and_then(|v| v.to_str().ok()).and_then(|c| c.split(';').map(str::trim).find_map(|x| x.strip_prefix(&format!("{COOKIE}=")).map(String::from))).unwrap_or_default()
}

async fn handle(State(r): State<Arc<Remote>>, ConnectInfo(addr): ConnectInfo<SocketAddr>, req: Request) -> Response {
    let h = req.headers().clone();
    let mut ip = addr.ip().to_string();
    if addr.ip().is_loopback() {
        if let Some(cf) = h.get("cf-connecting-ip").and_then(|v| v.to_str().ok()) {
            ip = cf.into();
        }
    }
    if r.locked(&ip) {
        return jsonr(429, json!({ "error": "Too many wrong keys. Wait 10 minutes." }));
    }
    let path = req.uri().path().to_string();
    let query = req.uri().query().unwrap_or("").to_string();
    let key = key_of(&h, &query);
    let ok = same(&key, r.cfg()["key"].as_str().unwrap_or(""));
    let method = req.method().clone();

    if method == Method::GET {
        if let Some((body, kind)) = FILES.get(path.as_str()) {
            if path == "/" && query.split('&').any(|kv| kv.starts_with("k=")) {
                if !ok {
                    r.strike(&ip);
                    return head(401, kind, Body::from(*body));
                }
                let secure = if h.get(header::HOST).and_then(|v| v.to_str().ok()).map(|s| s.ends_with("trycloudflare.com")).unwrap_or(false) { "; Secure" } else { "" };
                let mut res = head(302, "text/plain", Body::empty());
                res.headers_mut().insert(header::SET_COOKIE, HeaderValue::from_str(&format!("{COOKIE}={key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000{secure}")).unwrap());
                res.headers_mut().insert(header::LOCATION, HeaderValue::from_static("/"));
                return res;
            }
            return head(if path == "/" && !ok { 401 } else { 200 }, kind, Body::from(*body));
        }
    }
    if !path.starts_with("/api/") {
        return head(404, "text/plain", Body::from("Not found"));
    }
    if !ok {
        r.strike(&ip);
        return jsonr(401, json!({ "error": "Pair again: scan the QR code in Drift." }));
    }
    r.inner.lock().last_seen = now_ms();

    if method == Method::GET {
        if path == "/api/events" {
            return events(r);
        }
        let (c, b) = r.route("GET", &path, Value::Null).await;
        return jsonr(c, b);
    }
    if method != Method::POST {
        return jsonr(405, json!({ "error": "Method not allowed" }));
    }
    // JSON only, and from this page: stops other sites from posting with the cookie.
    if !h.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).map(|v| v.starts_with("application/json")).unwrap_or(false) {
        return jsonr(415, json!({ "error": "JSON only" }));
    }
    if let Some(o) = h.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        let host = h.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
        let oh = o.split("://").nth(1).unwrap_or("?");
        if oh != host {
            return jsonr(403, json!({ "error": "Bad origin" }));
        }
    }
    let Ok(bytes) = axum::body::to_bytes(req.into_body(), MAX_BODY).await else { return jsonr(413, json!({ "error": "Too big" })) };
    let body: Value = serde_json::from_slice(&bytes).unwrap_or(json!({}));
    let (c, b) = r.route("POST", &path, body).await;
    jsonr(c, b)
}

fn events(r: Arc<Remote>) -> Response {
    let mut rx = r.sse.subscribe();
    let hello = format!("event: hello\ndata: {}\n\n", r.state());
    r.inner.lock().clients += 1;
    r.changed();
    struct Bye(Arc<Remote>);
    impl Drop for Bye {
        fn drop(&mut self) {
            {
                let mut i = self.0.inner.lock();
                i.clients = i.clients.saturating_sub(1);
            }
            self.0.changed();
        }
    }
    let bye = Bye(r);
    let stream = async_stream(hello, move |tx| async move {
        let _bye = bye;
        loop {
            tokio::select! {
                m = rx.recv() => match m {
                    Ok(s) if s == "__close" => break,
                    Ok(s) => if tx.send(s).await.is_err() { break },
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                },
                _ = tokio::time::sleep(Duration::from_secs(20)) => if tx.send(": ping\n\n".into()).await.is_err() { break },
            }
        }
    });
    let mut res = head(200, "text/event-stream", Body::from_stream(stream));
    res.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("keep-alive"));
    res
}

/// A tiny channel-backed stream: first item, then whatever the task sends.
fn async_stream<F, Fut>(first: String, f: F) -> impl futures_util::Stream<Item = Result<String, std::io::Error>>
where
    F: FnOnce(tokio::sync::mpsc::Sender<String>) -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let (tx, rx) = tokio::sync::mpsc::channel::<String>(64);
    let _ = tx.try_send(first);
    tokio::spawn(f(tx));
    futures_util::stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|s| (Ok(s), rx)) })
}

/// The models a phone may pick for one account: { list: [{ id, name, desc, efforts, def }], efforts }.
fn phone_models(a: &crate::config::Agent) -> Value {
    let p = crate::providers::info(&a.provider);
    if a.provider == "antigravity" || a.provider == "custom" {
        let list: Vec<Value> = p.models.iter().map(|m| json!({ "id": m, "name": m, "desc": "", "efforts": [] })).collect();
        return json!({ "list": list, "efforts": [] });
    }
    let cat = crate::efforts::catalog(a, &crate::hub::profile_dir(&a.id));
    let list: Vec<Value> = cat["models"].as_array().into_iter().flatten().take(10).map(|m| json!({ "id": m["id"], "name": m["name"], "desc": m["desc"], "efforts": m["efforts"], "def": m["def"] })).collect();
    let list = if list.is_empty() { p.models.iter().map(|m| json!({ "id": m, "name": m, "desc": "", "efforts": p.efforts })).collect() } else { list };
    json!({ "list": list, "efforts": cat["efforts"] })
}
