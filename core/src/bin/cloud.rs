//! Drift in Google Colab: stands in for the computer while it is off.
//!
//! Joins the same relay room as the computer, picks up chats and the messages the phone left,
//! runs them with the AI CLIs signed in here, saves the work to GitHub, and stops by itself:
//! after DRIFT_IDLE_MIN idle minutes (default 10), after DRIFT_MAX_HOURS hours (default 6),
//! or at once when the computer comes back online.
//!
//! Env: DRIFT_CLOUD_KEY (required, from the desktop app), DRIFT_WORK, GH_TOKEN (optional),
//! and optional logins: CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_API_KEY, CODEX_AUTH_JSON, OPENAI_API_KEY,
//! GEMINI_API_KEY (add _2 ... _9 for more accounts). Without them, the logins the computer sent arrive
//! through the relay, sealed for this copy only.
use drift_core::config::{Agent, Config};
use drift_core::hub::{profile_dir, Hub};
use drift_core::relay;
use drift_core::remote::Remote;
use drift_core::util::{command, data_dir, now_ms, which};
use parking_lot::Mutex;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

fn log(s: &str) {
    println!("[{}] {s}", chrono::Local::now().format("%H:%M:%S"));
}

#[derive(Clone)]
struct Login {
    env: Vec<(String, String)>,
    auth_json: Option<String>,
    google: Option<Value>,
    label: String,
}

fn read_key(raw: &str) -> Option<(String, String, String, String)> {
    let j: Value = serde_json::from_slice(&relay::unb64(raw.trim())).ok()?;
    if j["v"] != 1 {
        return None;
    }
    let u = j["u"].as_str().filter(|u| u.starts_with("http"))?;
    Some((u.trim_end_matches('/').into(), j["r"].as_str()?.into(), j["k"].as_str()?.into(), j["c"].as_str().unwrap_or("").into()))
}

/// Logins passed in by the notebook, taken out of this process's env so no AI sees another's.
fn take_logins() -> HashMap<&'static str, Vec<Login>> {
    let vars: [(&str, &[(&str, bool)]); 3] = [
        ("claude", &[("CLAUDE_CODE_OAUTH_TOKEN", false), ("ANTHROPIC_API_KEY", false)]),
        ("codex", &[("CODEX_AUTH_JSON", true), ("OPENAI_API_KEY", false)]),
        ("gemini", &[("GEMINI_API_KEY", false)]),
    ];
    let mut out = HashMap::new();
    for (p, list) in vars {
        let mut v = vec![];
        for (name, file) in list {
            for i in 1..=9 {
                let k = if i == 1 { name.to_string() } else { format!("{name}_{i}") };
                let val = std::env::var(&k).unwrap_or_default().trim().to_string();
                std::env::remove_var(&k);
                if val.is_empty() {
                    continue;
                }
                v.push(if *file { Login { env: vec![], auth_json: Some(val), google: None, label: k } } else { Login { env: vec![(name.to_string(), val)], auth_json: None, google: None, label: k } });
            }
        }
        out.insert(p, v);
    }
    out
}

/// Logins the computer sent, by account id.
fn sent_logins(v: &Value) -> HashMap<String, (String, Login)> {
    let re = regex::Regex::new(r"^sk-ant-[A-Za-z0-9_-]{20,}$").unwrap();
    let mut out = HashMap::new();
    for (id, x) in v["accounts"].as_object().into_iter().flatten() {
        if id.len() > 80 {
            continue;
        }
        if x["provider"] == "claude" && x["token"].as_str().map(|t| re.is_match(t)).unwrap_or(false) {
            out.insert(id.clone(), ("claude".into(), Login { env: vec![("CLAUDE_CODE_OAUTH_TOKEN".into(), x["token"].as_str().unwrap().into())], auth_json: None, google: None, label: "the login sent from your computer".into() }));
        } else if x["provider"] == "gemini" && x["google"]["refresh_token"].as_str().map(|t| !t.is_empty()).unwrap_or(false) {
            out.insert(id.clone(), ("gemini".into(), Login { env: vec![], auth_json: None, google: Some(x["google"].clone()), label: "its Google sign-in from your computer".into() }));
        }
    }
    out
}

const NAMES: [(&str, &str, &str); 3] = [("claude", "Claude", "#e08a5f"), ("codex", "Codex", "#5fd39a"), ("gemini", "Gemini", "#7aa2ff")];
fn name_of(p: &str) -> (&'static str, &'static str) {
    NAMES.iter().find(|x| x.0 == p).map(|x| (x.1, x.2)).unwrap_or(("AI", "#8ea3d4"))
}

struct Cloud {
    logins: HashMap<&'static str, Vec<Login>>,
    sent: HashMap<String, (String, Login)>,
    providers: HashSet<String>,
    last_agents: Vec<Value>,
    said: HashSet<String>,
}

impl Cloud {
    fn available(&mut self) {
        for (p, l) in &self.logins {
            if (!l.is_empty() || self.sent.values().any(|x| x.0 == *p)) && which(p).is_some() {
                self.providers.insert(p.to_string());
            }
        }
    }
}

fn with_login(mut a: Agent, l: &Login) -> Agent {
    let dir = profile_dir(&a.id);
    if let Some(g) = &l.google {
        let gd = dir.join(".gemini");
        let _ = std::fs::create_dir_all(&gd);
        let f = gd.join("oauth_creds.json");
        if !f.exists() {
            let _ = std::fs::write(&f, g.to_string());
        }
        let sf = gd.join("settings.json");
        if !sf.exists() {
            let _ = std::fs::write(&sf, r#"{"security":{"auth":{"selectedType":"oauth-personal"}}}"#);
        }
    }
    if let Some(j) = &l.auth_json {
        let f = dir.join("auth.json");
        if !f.exists() {
            let _ = std::fs::write(&f, j);
        }
    }
    a.approval = "auto_edit".into();
    a.use_default_login = false;
    a.cloud_env = l.env.iter().map(|(k, v)| (k.clone(), json!(v))).collect::<Map<_, _>>();
    a
}

/// Each agent keeps the id the computer gave it, so queued messages reach the right one.
fn set_agents(hub: &Arc<Hub>, c: &Mutex<Cloud>, list: Vec<Value>) {
    let mut c = c.lock();
    c.last_agents = list.clone();
    let mut next = vec![];
    let mut used: HashMap<String, usize> = HashMap::new();
    for a in &list {
        let Some(id) = a["id"].as_str() else { continue };
        let p = match a["provider"].as_str().unwrap_or("") { "antigravity" => "gemini", x => x }.to_string();
        if !c.providers.contains(&p) {
            continue;
        }
        let own = c.sent.get(id).filter(|x| x.0 == p).map(|x| x.1.clone());
        let pool: Vec<Login> = if c.logins.get(p.as_str()).map(|l| !l.is_empty()).unwrap_or(false) { c.logins[p.as_str()].clone() } else { c.sent.values().filter(|x| x.0 == p).map(|x| x.1.clone()).collect() };
        if own.is_none() && pool.is_empty() {
            continue;
        }
        let login = own.unwrap_or_else(|| {
            let n = used.entry(p.clone()).or_default();
            let l = pool[*n % pool.len()].clone();
            *n += 1;
            l
        });
        let (nm, col) = name_of(&p);
        let name = a["name"].as_str().filter(|s| !s.is_empty()).unwrap_or(nm).to_string();
        if c.said.insert(format!("{id}|{}", login.label)) {
            log(&format!("{name} uses {}", login.label));
        }
        next.push(with_login(Agent { id: id.into(), name, provider: p.clone(), account_label: a["accountLabel"].as_str().unwrap_or("").into(), color: a["color"].as_str().unwrap_or(col).into(), ..Default::default() }, &login));
    }
    let provs: Vec<String> = c.providers.iter().cloned().collect();
    for p in provs {
        let Some(list) = c.logins.get(p.as_str()) else { continue };
        let start = *used.get(&p).unwrap_or(&0);
        for (i, l) in list.iter().enumerate().skip(start) {
            let (nm, col) = name_of(&p);
            let n = i + 1;
            next.push(with_login(Agent { id: format!("cloud-{p}-{n}"), name: format!("{nm} {}(Colab)", if n > 1 { format!("#{n} ") } else { String::new() }), provider: p.clone(), color: col.into(), ..Default::default() }, l));
        }
    }
    hub.st.lock().config.agents = next;
    hub.push_status();
}

async fn git(args: &[&str], cwd: Option<&Path>, env: &[(String, String)]) -> (bool, String) {
    let mut c = command("git");
    c.args(args).stdin(std::process::Stdio::null());
    if let Some(d) = cwd {
        c.current_dir(d);
    }
    for (k, v) in env {
        c.env(k, v);
    }
    match tokio::time::timeout(Duration::from_secs(180), c.output()).await {
        Ok(Ok(o)) => (o.status.success(), format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))),
        _ => (false, "git did not finish".into()),
    }
}

#[tokio::main]
async fn main() {
    let raw = std::env::var("DRIFT_CLOUD_KEY").or_else(|_| std::env::var("HIVE_CLOUD_KEY")).unwrap_or_default();
    let Some((url, room, key, secret)) = read_key(&raw) else {
        eprintln!("DRIFT_CLOUD_KEY is missing or not valid. Copy it again from Drift: Settings, Phone & Cloud, Colab.");
        std::process::exit(2);
    };
    let homed = drift_core::util::home();
    let work = PathBuf::from(std::env::var("DRIFT_WORK").unwrap_or_else(|_| homed.join("drift-projects").to_string_lossy().into()));
    if std::env::var("DRIFT_DATA").is_err() {
        std::env::set_var("DRIFT_DATA", homed.join(".drift-cloud"));
    }
    let data = data_dir();
    let idle_ms = std::env::var("DRIFT_IDLE_MIN").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(10.0).max(2.0) * 60_000.0;
    let max_ms = std::env::var("DRIFT_MAX_HOURS").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(6.0).max(0.5) * 3_600_000.0;
    let _ = std::fs::create_dir_all(&work);
    let _ = std::fs::create_dir_all(&data);

    let mut cloud = Cloud { logins: take_logins(), sent: HashMap::new(), providers: HashSet::new(), last_agents: vec![], said: HashSet::new() };
    cloud.available();
    if cloud.providers.is_empty() && secret.is_empty() {
        eprintln!("No AI is signed in. Add a login in the notebook, or press Send logins in Drift on your computer.");
        std::process::exit(3);
    }
    if cloud.providers.is_empty() {
        log("Waiting for the logins sent from your computer…");
    } else {
        log(&format!("AIs ready here: {}", cloud.providers.iter().map(|p| name_of(p).0).collect::<Vec<_>>().join(", ")));
    }
    let gh_token = Arc::new(Mutex::new(std::env::var("GH_TOKEN").unwrap_or_default()));
    let session = format!("drift-colab-{}", chrono::Local::now().format("%Y%m%d%H%M"));

    // git asks this script for the password, so the token never lands in a URL or config file.
    let askpass = data.join("askpass.sh");
    let _ = std::fs::write(&askpass, "#!/bin/sh\ncase \"$1\" in *sername*) echo x-access-token ;; *) echo \"$GH_TOKEN\" ;; esac\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&askpass, std::fs::Permissions::from_mode(0o700));
    }
    let git_env = {
        let gh = gh_token.clone();
        let ap = askpass.to_string_lossy().to_string();
        move || vec![("GIT_ASKPASS".to_string(), ap.clone()), ("GIT_TERMINAL_PROMPT".into(), "0".into()), ("GH_TOKEN".into(), gh.lock().clone())]
    };

    let mut config = Config::load();
    config.agents.clear();
    config.default_workspace = work.to_string_lossy().into();
    config.brain_dir = data.join("brain").to_string_lossy().into();
    config.settings.insert("defaultApproval".into(), json!("auto_edit"));
    config.settings.insert("githubForAgents".into(), json!(true));
    config.remote = json!({ "port": 47000 + (now_ms() % 2000), "key": relay::new_key(), "relayUrl": url, "relayOn": true, "relayRoom": room, "relayKey": key, "colabSecret": secret });

    let last = Arc::new(Mutex::new(now_ms()));
    let local: Arc<Mutex<HashMap<String, String>>> = Arc::new(Mutex::new(HashMap::new()));
    let (save_tx, mut save_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let emit: drift_core::hub::Emitter = {
        let last = last.clone();
        let save_tx = save_tx.clone();
        Arc::new(move |ch: &str, v: Value| {
            if ch == "push:msg" {
                *last.lock() = now_ms();
                if v["msg"]["status"].as_str().map(|s| !s.is_empty() && s != "running").unwrap_or(false) {
                    let _ = save_tx.send(v["threadId"].as_str().unwrap_or("").to_string());
                }
            }
            if let Some(r) = REMOTE.get() {
                r.on_push(ch, &v);
            }
        })
    };
    let hub = Hub::new(config, emit);
    {
        let t = gh_token.lock().clone();
        if !t.is_empty() {
            hub.st.lock().gh_token = t;
        }
    }
    let cloud = Arc::new(Mutex::new(cloud));
    set_agents(&hub, &cloud, vec![]);

    let (stop_tx, mut stop_rx) = tokio::sync::mpsc::unbounded_channel::<(String, i32)>();
    let mut r = Remote::new(hub.clone(), None, true, Box::new(|_| {}));
    {
        let hub = hub.clone();
        let cloud = cloud.clone();
        r.on_snapshot = Some(Box::new(move |snap: Value| {
            if snap["by"] != "cloud" {
                if let Some(a) = snap["state"]["agents"].as_array() {
                    set_agents(&hub, &cloud, a.clone());
                }
            }
        }));
    }
    {
        let hub = hub.clone();
        let cloud = cloud.clone();
        let gh = gh_token.clone();
        r.on_logins = Some(Box::new(move |v: Value| {
            let n = {
                let mut c = cloud.lock();
                c.sent = sent_logins(&v);
                c.available();
                c.sent.len()
            };
            if gh.lock().is_empty() {
                if let Some(t) = v["github"].as_str().filter(|t| t.len() >= 20 && t.len() <= 255 && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')) {
                    *gh.lock() = t.into();
                    hub.st.lock().gh_token = t.into();
                    log("GitHub uses the sign-in sent from your computer");
                }
            }
            log(&if n > 0 { format!("Got {n} login(s) from your computer.") } else { "Your computer sent no AI logins.".into() });
            let la = cloud.lock().last_agents.clone();
            set_agents(&hub, &cloud, la);
        }));
    }
    {
        let tx = stop_tx.clone();
        r.on_yield = Some(Box::new(move |_| {
            let _ = tx.send(("your computer is back online".into(), 0));
        }));
    }
    {
        let hub = hub.clone();
        let local = local.clone();
        let work = work.clone();
        let ge = git_env.clone();
        let last = last.clone();
        r.before_send = Some(Box::new(move |tid: String| {
            let hub = hub.clone();
            let local = local.clone();
            let work = work.clone();
            let env = ge();
            *last.lock() = now_ms();
            Box::pin(async move {
                let ws = hub.st.lock().threads.iter().find(|t| t.id == tid).map(|t| t.workspace.clone()).unwrap_or_default();
                if ws.is_empty() || local.lock().contains_key(&ws) || Path::new(&ws).exists() {
                    return (200, Value::Null);
                }
                let url = REMOTE.get().and_then(|r| r.repos().get(&ws).and_then(|v| v.as_str().map(String::from)));
                let base = ws.split(['/', '\\']).filter(|x| !x.is_empty()).last().unwrap_or("project").to_string();
                let name: String = url.as_deref().map(|u| u.trim_end_matches(".git").rsplit('/').next().unwrap_or("project").to_string()).unwrap_or(base.clone()).chars().map(|c| if c.is_alphanumeric() || "._-".contains(c) { c } else { '_' }).collect();
                let dest = work.join(name);
                if !dest.exists() {
                    match &url {
                        Some(u) => {
                            log(&format!("Cloning {u} for {base}"));
                            let (ok, out) = git(&["clone", "--depth", "50", "--no-single-branch", u, &dest.to_string_lossy()], None, &env).await;
                            if !ok {
                                log(&format!("Could not clone {u}: {}", out.lines().next().unwrap_or("")));
                                let _ = std::fs::create_dir_all(&dest);
                            }
                        }
                        None => {
                            log(&format!("No GitHub repo known for {base}; starting an empty folder."));
                            let _ = std::fs::create_dir_all(&dest);
                        }
                    }
                }
                let d = dest.to_string_lossy().to_string();
                local.lock().insert(ws.clone(), d.clone());
                hub.st.lock().ws_map.insert(ws, d);
                (200, Value::Null)
            })
        }));
    }
    let remote = Arc::new(r);
    let _ = REMOTE.set(remote.clone());

    // Work left uncommitted or unpushed goes to its own branch, never to the main one.
    let save_work = {
        let ge = git_env.clone();
        let session = session.clone();
        let gh = gh_token.clone();
        move |dir: String| {
            let env = ge();
            let session = session.clone();
            let has = !gh.lock().is_empty();
            async move {
                let d = PathBuf::from(&dir);
                if !has || !d.join(".git").exists() {
                    return;
                }
                let (ok, out) = git(&["status", "--porcelain"], Some(&d), &env).await;
                if ok && !out.trim().is_empty() {
                    git(&["add", "-A"], Some(&d), &env).await;
                    git(&["-c", "user.name=Drift in Colab", "-c", "user.email=drift-colab@users.noreply.github.com", "commit", "-m", "Work from Drift in Colab"], Some(&d), &env).await;
                }
                let (ok, out) = git(&["log", "--oneline", "--branches", "--not", "--remotes", "-n", "1"], Some(&d), &env).await;
                if !ok || out.trim().is_empty() {
                    return;
                }
                let (ok, out) = git(&["push", "origin", &format!("HEAD:refs/heads/{session}")], Some(&d), &env).await;
                let n = d.file_name().map(|x| x.to_string_lossy().to_string()).unwrap_or_default();
                log(&if ok { format!("Saved work in {n} to branch {session}") } else { format!("Could not push {n}: {}", out.lines().next().unwrap_or("")) });
            }
        }
    };
    {
        let hub = hub.clone();
        let local = local.clone();
        let sw = save_work.clone();
        tokio::spawn(async move {
            while let Some(tid) = save_rx.recv().await {
                let ws = hub.st.lock().threads.iter().find(|t| t.id == tid).map(|t| t.workspace.clone());
                if let Some(d) = ws.and_then(|w| local.lock().get(&w).cloned()) {
                    sw(d).await;
                }
            }
        });
    }

    remote.start().await;
    log("Joining your relay…");

    let started = now_ms();
    let mut said_on = false;
    let mut online_at = 0i64;
    let mut tick = tokio::time::interval(Duration::from_secs(15));
    let (why, code) = loop {
        tokio::select! {
            m = stop_rx.recv() => break m.unwrap_or(("stopped".into(), 0)),
            _ = tokio::signal::ctrl_c() => break ("stopped".into(), 0),
            _ = tick.tick() => {
                let l = remote.link();
                if let Some(l) = &l {
                    if l.is_on() && !said_on {
                        said_on = true;
                        online_at = now_ms();
                        log("Online. Your phone can use Drift now.");
                    }
                    if l.state() == "error" {
                        break (if l.error().is_empty() { "the relay refused this copy".into() } else { l.error() }, 4);
                    }
                }
                if online_at > 0 && cloud.lock().providers.is_empty() && now_ms() - online_at > 20_000 {
                    break ("no AI logins. In Drift on your computer: Settings, Phone & Cloud, Send logins".into(), 3);
                }
                let busy = { let st = hub.st.lock(); !st.runs.is_empty() || !st.team_runs.is_empty() };
                if busy || l.as_ref().map(|l| l.phones() > 0).unwrap_or(false) {
                    *last.lock() = now_ms();
                }
                if !busy && (now_ms() - *last.lock()) as f64 > idle_ms {
                    break (format!("nothing to do for {} minutes", (idle_ms / 60000.0).round()), 0);
                }
                if (now_ms() - started) as f64 > max_ms {
                    break (format!("reached the {} hour limit", (max_ms / 3_600_000.0).round()), 0);
                }
            }
        }
    };
    log(&format!("Stopping: {why}"));
    hub.stop_all();
    for d in local.lock().values().cloned().collect::<HashSet<_>>() {
        save_work(d).await;
    }
    remote.push_cache();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    remote.stop(true);
    std::process::exit(code);
}

static REMOTE: once_cell::sync::OnceCell<Arc<Remote>> = once_cell::sync::OnceCell::new();
