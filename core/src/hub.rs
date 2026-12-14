//! The hub runs agents, keeps chat threads, and tells the window what is going on.
use crate::abilities::{expand_slash, scan, sync_shared};
use crate::brain::Brain;
use crate::config::{Agent, Config};
use crate::links::{find_expo, find_web_preview};
use crate::model::{Msg, Step, Thread};
use crate::providers::{self as prov, Ev, LIMIT_RE};
use crate::skills;
use crate::usage::Usage;
use crate::util::{clip, command, data_dir, now_ms, read_json, short, uid, write_json, IS_WIN};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::oneshot;

const MAX_OUT: usize = 20000;
const IMG_EXT: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "bmp"];

pub type Emitter = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// One running CLI turn.
pub struct Run {
    pub agent_id: String,
    pub thread_id: String,
    pub msg_id: String,
    pub task: String,
    pub started: i64,
    pub last_line: String,
    pub touched: Vec<String>,
    pub usage: (i64, i64, i64, f64),
    pub stderr: String,
    pub raw: String,
    pub got_done: bool,
    /// Where the text block being streamed live starts in the message text.
    pub live_from: Option<usize>,
    pub done_error: Option<String>,
    pub spawn_error: Option<String>,
    pub stopped: bool,
    pub limited: bool,
    pub kill: Option<oneshot::Sender<()>>,
    pub end_input: Option<oneshot::Sender<()>>,
    pub waiter: Option<oneshot::Sender<Msg>>,
}

/// What the app shows for an account that is not running: how its last run ended.
#[derive(Clone, Default)]
pub struct Last {
    pub state: String,
    pub last_line: String,
    pub last_error: String,
}

pub struct State {
    pub config: Config,
    pub brain: Brain,
    pub usage: Usage,
    pub threads: Vec<Thread>,
    pub runs: HashMap<String, Run>,
    pub last: HashMap<String, Last>,
    pub terminal: VecDeque<Value>,
    pub gh_token: String,
    pub gh_login: String,
    /// Where a chat's folder really is on this machine (the cloud copy maps to its clones).
    pub ws_map: HashMap<String, String>,
    pub team_runs: HashMap<String, Arc<AtomicBool>>,
}

pub struct Hub {
    pub st: Mutex<State>,
    pub emit: Emitter,
    pub threads_file: PathBuf,
    status_soon: AtomicBool,
    save_soon: AtomicBool,
}

pub const CAVEMAN_LITE: &str = "Reply style: brief. No filler, no pleasantries, no repeating the question. Keep every fact.";
pub const CAVEMAN_FULL: &str = "Reply style: caveman. Short words, short sentences, drop filler and most articles. Keep every fact. Code, commands, paths, file contents, commit messages and error text stay normal and exact.";
pub const CAVEMAN_ULTRA: &str = "Reply style: ultra caveman. Fewest words that keep the facts. Fragments fine. At most 3 short bullets of prose. Code, commands, paths, file contents, commit messages and error text stay normal and exact.";
const FINISH_NOTE: &str = "=== Answer the way you would in your own app. A question gets a complete, well-reasoned answer. After doing work, end with a short result: what changed and anything the user must do. The user already sees every step, so skip a recap of files read or commands run, and skip offers of more help. ===";
const SERVER_NOTE: &str = "=== Dev servers: never run a command that keeps running (npx expo start, npm run dev, npm start, a watch mode) yourself; it blocks you. Put it alone in a code block whose language is drift-run, e.g.\n```drift-run\nnpx expo start --web\n```\nThe user gets a Run button that starts it in this chat's terminal, and the app shows the preview (iPhone viewer for web builds, Expo Go QR code for exp:// links). ===";

const WORK_NOTE: &str = "=== How to work: read the files you will change before editing them. Keep changes small and in the code's own style. After a change, run the project's build, tests or linter if it has them, and fix what fails. Never say something works unless you checked it. If the request is unclear, take the most likely reading and say which in one line. Do not re-read files you already have. ===";

/// Short stable fingerprint of a text block (not for security).
fn fingerprint(s: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.hash(&mut h);
    format!("{:016x}", h.finish())
}

/// Fenced code blocks out of an older message; the code lives in the files by now.
fn strip_code(s: &str) -> String {
    static FENCE: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| regex::Regex::new(r"(?s)```[^\n]*\n.*?```").unwrap());
    FENCE.replace_all(s, "[code block left out]").into_owned()
}

fn style_note(level: &str) -> &'static str {
    match level {
        "lite" => CAVEMAN_LITE,
        "full" => CAVEMAN_FULL,
        "ultra" => CAVEMAN_ULTRA,
        _ => "",
    }
}

pub fn profile_dir(agent_id: &str) -> PathBuf {
    let p = data_dir().join("profiles").join(agent_id);
    let _ = std::fs::create_dir_all(&p);
    p
}

fn is_img(f: &str) -> bool {
    std::path::Path::new(f).extension().and_then(|e| e.to_str()).map(|e| IMG_EXT.contains(&e.to_lowercase().as_str())).unwrap_or(false)
}

pub struct SendArgs {
    pub thread_id: String,
    pub agent_id: String,
    pub text: String,
    pub attachments: Vec<String>,
    pub model: String,
    pub effort: String,
    pub approval: String,
    /// None: pick a skill by the settings. Some(""): no skill. Some(name): that skill.
    pub skill: Option<String>,
}

pub struct RunOpts {
    pub resume: Option<String>,
    pub model: String,
    pub effort: String,
    pub approval: String,
    pub images: Vec<String>,
    pub task: String,
}

impl Hub {
    pub fn new(config: Config, emit: Emitter) -> Arc<Hub> {
        let dd = data_dir();
        let threads_file = dd.join("threads.json");
        let mut threads: Vec<Thread> = read_json(&threads_file).unwrap_or_default();
        // Anything left "running" from a crash is not running now.
        for t in threads.iter_mut() {
            for m in t.messages.iter_mut() {
                if m.status == "running" {
                    m.status = "error".into();
                    m.error = "App closed during run".into();
                }
                if m.role == "team" && !["done", "error", "stopped"].contains(&m.status.as_str()) {
                    m.status = "stopped".into();
                    for x in m.tasks.iter_mut() {
                        if x.status == "running" || x.status == "pending" {
                            x.status = "stopped".into();
                        }
                    }
                }
            }
        }
        let brain = Brain::new(&config.brain_dir);
        let usage = Usage::new(dd.join("usage.json"));
        Arc::new(Hub {
            st: Mutex::new(State {
                config,
                brain,
                usage,
                threads,
                runs: HashMap::new(),
                last: HashMap::new(),
                terminal: VecDeque::new(),
                gh_token: String::new(),
                gh_login: String::new(),
                ws_map: HashMap::new(),
                team_runs: HashMap::new(),
            }),
            emit,
            threads_file,
            status_soon: AtomicBool::new(false),
            save_soon: AtomicBool::new(false),
        })
    }

    pub fn send_ev(&self, ch: &str, v: Value) {
        (self.emit)(ch, v)
    }

    // ---------- threads ----------
    pub fn save_threads(&self, st: &State) {
        let _ = write_json(&self.threads_file, &st.threads);
    }

    /// Saving the whole chat list on every streamed token is wasteful; streaming saves at most every 2s.
    pub fn save_soon(self: &Arc<Self>) {
        if self.save_soon.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            me.save_soon.store(false, Ordering::SeqCst);
            let st = me.st.lock();
            me.save_threads(&st);
        });
    }

    pub fn thread_list(st: &State) -> Value {
        Value::Array(
            st.threads
                .iter()
                .map(|t| {
                    json!({
                        "id": t.id, "title": t.title, "updated": t.updated, "workspace": t.workspace, "pinned": t.pinned, "agentId": t.agent_id,
                        "team": t.messages.iter().any(|m| m.role == "team"),
                        "running": t.messages.iter().any(|m| m.status == "running") || st.team_runs.contains_key(&t.id),
                        "empty": t.messages.is_empty(), "n": t.messages.len(),
                    })
                })
                .collect(),
        )
    }

    pub fn push_threads(&self, st: &State) {
        self.send_ev("push:threads", Self::thread_list(st));
    }

    pub fn new_thread(&self, workspace: Option<String>, agent_id: Option<String>) -> Thread {
        let mut st = self.st.lock();
        let ws = workspace.filter(|w| !w.is_empty()).unwrap_or_else(|| st.config.default_workspace.clone());
        let t = Thread { id: uid("t_"), title: "New chat".into(), workspace: ws, agent_id, created: now_ms(), updated: now_ms(), ..Default::default() };
        st.threads.insert(0, t.clone());
        self.save_threads(&st);
        self.push_threads(&st);
        t
    }

    pub fn update_thread(&self, id: &str, patch: &Value) -> Option<Thread> {
        let mut st = self.st.lock();
        let t = st.threads.iter_mut().find(|t| t.id == id)?;
        if let Some(v) = patch["title"].as_str() {
            t.title = v.chars().take(120).collect();
        }
        if let Some(v) = patch["workspace"].as_str() {
            t.workspace = v.into();
        }
        if patch.get("agentId").is_some() {
            t.agent_id = patch["agentId"].as_str().map(String::from);
        }
        if let Some(v) = patch["pinned"].as_bool() {
            t.pinned = v;
        }
        let out = t.clone();
        if let Some(w) = patch["workspace"].as_str() {
            st.config.note_recent(w);
            st.config.save();
        }
        self.save_threads(&st);
        self.push_threads(&st);
        Some(out)
    }

    pub fn duplicate_thread(&self, id: &str) -> Result<Thread, String> {
        let mut st = self.st.lock();
        let t = st.threads.iter().find(|t| t.id == id).ok_or("Chat not found.")?;
        let mut c = t.clone();
        c.id = uid("t_");
        c.title = format!("{} (copy)", t.title);
        c.pinned = false;
        c.sessions.clear();
        c.created = now_ms();
        c.updated = now_ms();
        c.messages.retain(|m| m.status != "running");
        st.threads.insert(0, c.clone());
        self.save_threads(&st);
        self.push_threads(&st);
        Ok(c)
    }

    pub fn delete_thread(self: &Arc<Self>, id: &str) {
        self.stop_thread(id);
        let mut st = self.st.lock();
        st.threads.retain(|t| t.id != id);
        self.save_threads(&st);
        self.push_threads(&st);
    }

    // ---------- status ----------
    pub fn agent_status(st: &State) -> Value {
        let now = now_ms();
        Value::Array(
            st.config
                .agents
                .iter()
                .map(|a| {
                    let runs: Vec<&Run> = st.runs.values().filter(|r| r.agent_id == a.id).collect();
                    let newest = runs.iter().max_by_key(|r| r.started);
                    let last = st.last.get(&a.id).cloned().unwrap_or_default();
                    let usage = st.usage.summary(a);
                    let mut state = if newest.is_some() { "working".to_string() } else if last.state.is_empty() { "idle".into() } else { last.state.clone() };
                    if state == "idle" && usage["limit"]["status"] == "rejected" {
                        state = "limited".into();
                    }
                    if state == "idle" {
                        if let Some(p) = st.usage.plan_peak(&a.id, &a.model) {
                            if p["used"].as_f64().unwrap_or(0.0) >= 100.0 && p["resetsAt"].as_i64().map(|r| r > now).unwrap_or(true) {
                                state = "limited".into();
                            }
                        }
                    }
                    json!({
                        "id": a.id, "name": a.name, "provider": a.provider, "accountLabel": a.account_label, "color": a.color, "model": a.model,
                        "state": state,
                        "task": newest.map(|r| r.task.clone()).unwrap_or_default(),
                        "threadId": newest.map(|r| r.thread_id.clone()),
                        "startedAt": newest.map(|r| r.started),
                        "threads": runs.iter().map(|r| r.thread_id.clone()).collect::<Vec<_>>(),
                        "runs": runs.len(),
                        "lastLine": newest.map(|r| r.last_line.clone()).unwrap_or(last.last_line),
                        "touched": newest.map(|r| r.touched.iter().rev().take(10).cloned().collect::<Vec<_>>()).unwrap_or_default(),
                        "lastError": last.last_error,
                        "usage": usage,
                    })
                })
                .collect(),
        )
    }

    pub fn push_status(&self) {
        let v = { Self::agent_status(&self.st.lock()) };
        self.send_ev("push:agents", v);
    }

    pub fn push_status_soon(self: &Arc<Self>) {
        if self.status_soon.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            me.status_soon.store(false, Ordering::SeqCst);
            me.push_status();
        });
    }

    pub fn term(&self, st: &mut State, agent: &Agent, thread_id: &str, kind: &str, text: &str) {
        let e = json!({ "id": uid(""), "t": now_ms(), "agentId": agent.id, "agentName": agent.name, "color": agent.color, "threadId": thread_id, "type": kind, "text": clip(text, 8000) });
        st.terminal.push_back(e.clone());
        while st.terminal.len() > 800 {
            st.terminal.pop_front();
        }
        self.send_ev("push:terminal", e);
    }

    pub fn others_working(st: &State, except: &str) -> Vec<Value> {
        st.runs
            .values()
            .filter(|r| r.agent_id != except)
            .map(|r| {
                let a = st.config.agent(&r.agent_id);
                let ws = st.threads.iter().find(|t| t.id == r.thread_id).map(|t| t.workspace.clone()).unwrap_or_default();
                json!({ "name": a.map(|a| a.name.clone()), "provider": a.map(|a| a.provider.clone()), "workspace": ws, "task": short(&r.task, 120), "touched": r.touched })
            })
            .collect()
    }

    /// True when this account cannot take a new turn in this chat: it is already running there.
    pub fn busy(st: &State, agent_id: &str, thread_id: &str) -> bool {
        st.runs.values().any(|r| r.agent_id == agent_id && r.thread_id == thread_id)
    }

    fn saver(st: &State) -> String {
        st.config.s_str("saver")
    }

    /// Brain, chat history, files and the request, for one turn.
    /// Returns the prompt and a fingerprint of the brain block it was built from: a resumed
    /// session that already saw the same brain gets one line instead of the whole block.
    fn build_prompt(st: &State, agent: &Agent, thread: &Thread, user_text: &str, resume: Option<&str>, attachments: &[String]) -> (String, String) {
        let saver = Self::saver(st);
        let compact = saver == "max" || (saver == "smart" && resume.is_some());
        let brain = st.brain.context(&agent.name, &agent.provider, &Self::others_working(st, &agent.id), compact);
        let mem = crate::memory::prompt_block(&thread.workspace);
        let print = fingerprint(&format!("{brain}\n{mem}"));
        let seen = thread.extra.get("brainSeen").and_then(|m| m.get(&agent.id)).and_then(|v| v.as_str()) == Some(print.as_str());
        let mut parts = if resume.is_some() && saver != "off" && seen {
            vec!["=== DRIFT SHARED NOTES and PROJECT MEMORY: unchanged since your last turn (same rules, same BRAIN: lines) ===".to_string()]
        } else if mem.is_empty() {
            vec![brain]
        } else {
            vec![brain, mem]
        };
        // A fresh session gets a map of the folder, so it does not spend tool calls finding its way.
        if resume.is_none() {
            let map = crate::smart::repo_map(&thread.workspace);
            if !map.is_empty() {
                parts.push(map);
            }
        }
        let prior = &thread.messages[..thread.messages.len().saturating_sub(1)];
        let (keep, cap) = if saver == "max" { (6, 1200) } else { (12, 2500) };
        let history: Vec<&Msg> = if resume.is_some() {
            // The CLI remembers its own turns: pass only what others said since it last spoke.
            let last = prior.iter().rposition(|m| m.role == "assistant" && m.agent_id.as_deref() == Some(&agent.id));
            prior[last.map(|i| i + 1).unwrap_or(0)..].iter().filter(|m| m.role == "assistant").collect()
        } else {
            prior[prior.len().saturating_sub(keep)..].iter().collect()
        };
        if !history.is_empty() {
            parts.push(String::new());
            parts.push(if resume.is_some() { "=== WHAT OTHER AGENTS SAID IN THIS CHAT SINCE YOUR LAST TURN ===".into() } else { "=== CONVERSATION SO FAR (handed over to you) ===".into() });
            let n = history.len();
            for (i, m) in history.into_iter().enumerate() {
                if m.role == "team" {
                    let tasks: Vec<String> = m.tasks.iter().map(|x| format!("#{} [{}] {} ({})", x.id, x.agent_name, x.title, x.status)).collect();
                    parts.push(format!("TEAM PLAN (lead {}): {}", m.lead_name.clone().unwrap_or_default(), tasks.join("; ")));
                    continue;
                }
                let who = if m.role == "user" { "USER".to_string() } else { format!("ASSISTANT ({})", m.agent_name.clone().unwrap_or_default()) };
                // The last four turns stay whole; older ones lose their code (it is in the files
                // now) and get a shorter cap, which is where most of a long chat's tokens go.
                let old = saver != "off" && i + 4 < n;
                let mut body = if old { strip_code(&m.text) } else { m.text.clone() };
                let cmds: Vec<String> = m.steps.iter().filter(|s| s.kind == "command").filter_map(|s| s.command.clone()).map(|c| format!("$ {c}")).collect();
                if !cmds.is_empty() {
                    body.push_str(&format!("\n[commands run: {}]", cmds[cmds.len().saturating_sub(if old { 3 } else { 6 })..].join(" | ")));
                }
                parts.push(format!("{who}: {}", clip(&body, if old { cap / 3 } else { cap })));
            }
        }
        parts.push(String::new());
        if !attachments.is_empty() {
            parts.push("=== ATTACHED FILES (open and use them) ===".into());
            parts.extend(attachments.iter().map(|f| format!("- {f}")));
            parts.push(String::new());
        }
        parts.push("=== USER REQUEST ===".into());
        parts.push(user_text.into());
        (parts.join("\n"), print)
    }

    pub fn new_assistant(agent: &Agent) -> Msg {
        Msg {
            id: uid("m_"),
            role: "assistant".into(),
            t: now_ms(),
            agent_id: Some(agent.id.clone()),
            agent_name: Some(agent.name.clone()),
            color: Some(agent.color.clone()),
            provider: Some(agent.provider.clone()),
            status: "running".into(),
            ..Default::default()
        }
    }

    /// One chat turn for one account.
    pub fn send(self: &Arc<Self>, a: SendArgs) -> Result<Value, String> {
        let mut st = self.st.lock();
        let agent = st.config.agent(&a.agent_id).cloned().ok_or("Pick an account first.")?;
        if !prov::IDS.contains(&agent.provider.as_str()) {
            return Err(format!("{} uses a web chat, which Drift no longer runs. Remove it in Settings → Accounts.", agent.name));
        }
        if Self::busy(&st, &agent.id, &a.thread_id) {
            return Err(format!("{} is still working in this chat. Wait, stop it, or pick another account.", agent.name));
        }
        let files: Vec<String> = a.attachments.into_iter().filter(|f| std::path::Path::new(f).exists()).collect();
        let saver = Self::saver(&st);
        let skill_mode = st.config.s_str("skills");
        let ti = st.threads.iter().position(|t| t.id == a.thread_id).ok_or("Chat not found.")?;
        let ws = st.threads[ti].workspace.clone();

        let mut user = Msg { id: uid("m_"), role: "user".into(), text: a.text.clone(), t: now_ms(), to: Some(agent.id.clone()), to_name: Some(agent.name.clone()), attachments: files.clone(), ..Default::default() };
        // Slash commands and skills of this account.
        let profile = profile_dir(&agent.id);
        sync_shared(&agent, &profile);
        let mut ask = a.text.clone();
        if a.text.starts_with('/') {
            let items = scan(&agent, &profile, &ws);
            if let Some((t, label)) = expand_slash(&agent, &a.text, items["items"].as_array().map(|v| v.as_slice()).unwrap_or(&[])) {
                ask = t;
                user.command = Some(label);
            }
        }
        // The library skill that fits best, unless the user typed a slash command.
        let skill = match &a.skill {
            Some(n) if n.is_empty() => None,
            Some(n) => skills::by_name(n),
            None if skill_mode == "auto" && user.command.is_none() => skills::pick(&a.text, 1).into_iter().next().map(|(s, _)| s),
            None => None,
        };
        let t = &mut st.threads[ti];
        if t.title == "New chat" {
            t.title = prov::title_from(&a.text);
        }
        let prev = t.agent_id.clone();
        t.agent_id = Some(agent.id.clone());
        t.updated = now_ms();
        t.messages.push(user);
        let mut msg = Self::new_assistant(&agent);
        if let Some(p) = prev.filter(|p| p != &agent.id) {
            msg.handover = Some(st.config.agent(&p).map(|x| x.name.clone()).unwrap_or_else(|| "another agent".into()));
        }
        msg.skill = skill.as_ref().map(|s| s.name.clone());
        // On Auto, easy asks think less and hard ones more, within what the model takes.
        let mut effort = a.effort.clone();
        if effort.is_empty() && st.config.settings.get("autoEffort").and_then(|v| v.as_bool()).unwrap_or(true) {
            let cat = crate::efforts::catalog(&agent, &profile);
            let model = if a.model.is_empty() { agent.model.clone() } else { a.model.clone() };
            let list = cat["models"].as_array().and_then(|l| l.iter().find(|m| m["id"] == model.as_str())).map(|m| &m["efforts"]).unwrap_or(&cat["efforts"]);
            let allowed: Vec<String> = list.as_array().into_iter().flatten().filter_map(|e| e.as_str().map(String::from)).collect();
            if let Some(g) = crate::smart::guess_effort(&a.text, &allowed) {
                effort = g;
                msg.extra.insert("autoEffort".into(), json!(true));
            }
        }
        if !effort.is_empty() {
            msg.effort = Some(effort.clone());
        }
        let msg_id = msg.id.clone();
        let t = &mut st.threads[ti];
        t.messages.push(msg);
        let resume = if prov::supports_resume(&agent.provider) { t.session(&agent.id) } else { None };
        let thread = t.clone();
        let (mut prompt, print) = Self::build_prompt(&st, &agent, &thread, &ask, resume.as_deref(), &files);
        // Remember which brain this account saw, so the next resumed turn can skip it.
        let seen = st.threads[ti].extra.entry("brainSeen").or_insert_with(|| json!({}));
        if !seen.is_object() {
            *seen = json!({});
        }
        seen[agent.id.as_str()] = json!(print);
        if let Some(s) = &skill {
            prompt = format!("{}\n\n{prompt}", skills::prompt_line(s));
        }
        let _ = saver;
        self.save_threads(&st);
        self.push_threads(&st);
        let n = thread.messages.len();
        if n >= 2 {
            self.send_ev("push:msg", json!({ "threadId": thread.id, "msg": thread.messages[n - 2] }));
        }
        self.send_ev("push:msg", json!({ "threadId": thread.id, "msg": thread.messages.last() }));
        drop(st);
        let approval = if ["safe", "auto_edit", "full"].contains(&a.approval.as_str()) { a.approval } else { String::new() };
        let images = files.iter().filter(|f| is_img(f)).cloned().collect();
        self.start_run(&agent, &thread.id, &msg_id, prompt, RunOpts { resume, model: a.model, effort, approval, images, task: a.text });
        Ok(json!({ "ok": true, "msgId": msg_id, "skill": skill.map(|s| s.name) }))
    }

    fn with_msg<R>(st: &mut State, thread_id: &str, msg_id: &str, f: impl FnOnce(&mut Msg) -> R) -> Option<R> {
        let t = st.threads.iter_mut().find(|t| t.id == thread_id)?;
        let m = t.messages.iter_mut().find(|m| m.id == msg_id)?;
        Some(f(m))
    }

    fn push_msg(&self, st: &State, thread_id: &str, msg_id: &str) {
        if let Some(m) = st.threads.iter().find(|t| t.id == thread_id).and_then(|t| t.messages.iter().find(|m| m.id == msg_id)) {
            self.send_ev("push:msg", json!({ "threadId": thread_id, "msg": m }));
        }
    }

    /// Runs one CLI turn in the background. The receiver gets the finished message.
    pub fn start_run(self: &Arc<Self>, agent: &Agent, thread_id: &str, msg_id: &str, prompt: String, o: RunOpts) -> oneshot::Receiver<Msg> {
        let (tx, rx) = oneshot::channel();
        let me = self.clone();
        let agent = agent.clone();
        let thread_id = thread_id.to_string();
        let msg_id = msg_id.to_string();
        tokio::spawn(async move { me.run_cli(agent, thread_id, msg_id, prompt, o, tx).await });
        rx
    }

    async fn run_cli(self: Arc<Self>, agent: Agent, thread_id: String, msg_id: String, prompt: String, o: RunOpts, waiter: oneshot::Sender<Msg>) {
        let provider = agent.provider.clone();
        let (kill_tx, mut kill_rx) = oneshot::channel::<()>();
        let (end_tx, end_rx) = oneshot::channel::<()>();
        let profile = profile_dir(&agent.id);
        let (cli, args, env, cwd, prompt_file, payload) = {
            let mut st = self.st.lock();
            let caveman = st.config.s_str("caveman");
            let saver = Self::saver(&st);
            let resumed = o.resume.is_some();
            let mut notes: Vec<String> = Vec::new();
            let s = style_note(&caveman);
            if !s.is_empty() {
                notes.push(format!("=== {s} ==="));
            }
            notes.push(FINISH_NOTE.into());
            // A resumed session already saw the dev-server rule; skip it to save tokens.
            if !(resumed && saver != "off") {
                notes.push(WORK_NOTE.into());
                notes.push(SERVER_NOTE.into());
            }
            let gh = !st.gh_token.is_empty() && st.config.s_bool("githubForAgents");
            // Claude takes the standing rules in its system prompt, every turn: they are cached
            // there and read as instructions, and the user's turn stays just the request.
            let as_system = provider == "claude" || provider == "codex";
            if as_system {
                notes = vec![WORK_NOTE.into(), SERVER_NOTE.into(), FINISH_NOTE.into()];
                if !s.is_empty() {
                    notes.push(format!("=== {s} ==="));
                }
                if gh {
                    notes.push(github_note(&st.gh_login, &st.config.s_str("githubPush")));
                }
            }
            let system = if as_system { Some(notes.join("\n\n")) } else { None };
            let mut prompt = if as_system { prompt } else { format!("{}\n\n{prompt}", notes.join("\n")) };
            if !as_system && gh && !(resumed && saver != "off") {
                prompt = format!("{}\n\n{prompt}", github_note(&st.gh_login, &st.config.s_str("githubPush")));
            }
            let mut run_agent = agent.clone();
            if !o.model.is_empty() {
                run_agent.model = o.model.clone();
            }
            if !o.approval.is_empty() {
                run_agent.approval = o.approval.clone();
            }
            if !run_agent.model.is_empty() {
                Self::with_msg(&mut st, &thread_id, &msg_id, |m| {
                    if m.model.is_none() {
                        m.model = Some(run_agent.model.clone());
                    }
                });
            }
            let prompt_file = if prov::prompt_file(&provider) {
                let f = profile.join(format!("prompt-{msg_id}.md"));
                let _ = std::fs::write(&f, &prompt);
                Some(f)
            } else {
                None
            };
            let pf = prompt_file.as_ref().map(|p| p.to_string_lossy().to_string());
            // Gemini runs headless, where a tool no rule allows is refused: give it the dev tools.
            let policy = if provider == "gemini" {
                let f = profile.join("drift-policy.toml");
                std::fs::write(&f, prov::gemini_policy(&run_agent.approval)).ok().map(|_| f.to_string_lossy().to_string())
            } else {
                None
            };
            let args = prov::build_args(&run_agent, &prov::BuildOpts { resume: o.resume.as_deref(), effort: &o.effort, images: &o.images, github: gh, prompt_file: pf.as_deref(), system: system.as_deref(), policy_file: policy.as_deref() });
            let mut env: Vec<(String, String)> = prov::profile_env(&agent, &profile);
            if provider == "gemini" {
                // Headless Gemini exits in an untrusted folder; the user picked this one.
                env.push(("GEMINI_CLI_TRUST_WORKSPACE".into(), "true".into()));
            }
            for (k, v) in &agent.cloud_env {
                if let Some(v) = v.as_str() {
                    env.push((k.clone(), v.into()));
                }
            }
            if gh {
                env.push(("GH_TOKEN".into(), st.gh_token.clone()));
                env.push(("GITHUB_TOKEN".into(), st.gh_token.clone()));
            }
            env.push(("DRIFT_AGENT".into(), agent.name.clone()));
            let cli = prov::resolve_cli(&agent);
            let ws = st.threads.iter().find(|t| t.id == thread_id).map(|t| t.workspace.clone()).unwrap_or_default();
            let ws = st.ws_map.get(&ws).cloned().unwrap_or(ws);
            let cwd = if !ws.is_empty() && std::path::Path::new(&ws).exists() { PathBuf::from(&ws) } else { crate::util::home() };
            st.runs.insert(
                msg_id.clone(),
                Run {
                    agent_id: agent.id.clone(),
                    thread_id: thread_id.clone(),
                    msg_id: msg_id.clone(),
                    task: short(&o.task, 200),
                    started: now_ms(),
                    last_line: "starting…".into(),
                    touched: vec![],
                    usage: (0, 0, 0, 0.0),
                    stderr: String::new(),
                    raw: String::new(),
                    got_done: false,
                    live_from: None,
                    done_error: None,
                    spawn_error: None,
                    stopped: false,
                    limited: false,
                    kill: Some(kill_tx),
                    end_input: Some(end_tx),
                    waiter: Some(waiter),
                },
            );
            st.brain.log(&agent.name, &format!("started in {}: \"{}\"", cwd.display(), short(&o.task, 140)));
            self.term(&mut st, &agent, &thread_id, "info", &format!("Started in {}", cwd.display()));
            self.term(&mut st, &agent, &thread_id, "log", &format!("{cli} {}", args.join(" ")));
            let payload = if prompt_file.is_some() { String::new() } else { prov::stdin_payload(&provider, &prompt) };
            (cli, args, env, cwd, prompt_file, payload)
        };
        self.push_status();

        // On Windows npm CLIs are .cmd shims: find the real file so it starts without a shell.
        let program = crate::util::which(&cli).map(|p| p.to_string_lossy().to_string()).unwrap_or(cli.clone());
        let mut cmd = command(&program);
        cmd.args(&args).envs(env).current_dir(&cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        #[cfg(unix)]
        cmd.process_group(0);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let err = if e.kind() == std::io::ErrorKind::NotFound { format!("\"{cli}\" not found. Install it ({}) or set the full path in Settings → Accounts.", prov::info(&provider).install) } else { format!("Could not start \"{cli}\": {e}") };
                self.finish(&agent, &thread_id, &msg_id, err, prompt_file);
                return;
            }
        };
        let pid = child.id();
        let mut stdin = child.stdin.take();
        if let Some(si) = stdin.as_mut() {
            let _ = si.write_all(payload.as_bytes()).await;
        }
        if prov::keep_stdin_open(&provider) {
            // Stream-input CLIs end the session when stdin closes: close it after the turn's result.
            tokio::spawn(async move {
                let _ = end_rx.await;
                drop(stdin);
            });
        } else {
            drop(stdin);
        }
        let stdout = child.stdout.take().unwrap();
        let mut stderr = child.stderr.take().unwrap();
        let me = self.clone();
        let (a2, t2) = (agent.clone(), thread_id.clone());
        let err_task = tokio::spawn(async move {
            let mut buf = vec![0u8; 8192];
            loop {
                match stderr.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let s = String::from_utf8_lossy(&buf[..n]).to_string();
                        let mut st = me.st.lock();
                        let mid = st.runs.values_mut().find(|r| r.thread_id == t2 && r.agent_id == a2.id).map(|r| {
                            r.stderr.push_str(&s);
                            let len = r.stderr.len();
                            if len > 4000 {
                                r.stderr = r.stderr[r.stderr.ceil_char_boundary(len - 4000)..].to_string();
                            }
                        });
                        let _ = mid;
                        for l in s.lines().filter(|l| !l.trim().is_empty()) {
                            me.term(&mut st, &a2, &t2, "log", l);
                        }
                    }
                }
            }
        });

        let mut lines = BufReader::new(stdout).lines();
        let mut dirty = false;
        let mut last_push = std::time::Instant::now();
        let tick = std::time::Duration::from_millis(60);
        let mut killed = false;
        loop {
            tokio::select! {
                line = lines.next_line() => {
                    match line {
                        Ok(Some(l)) => {
                            self.on_line(&agent, &thread_id, &msg_id, l.trim_end_matches('\r'));
                            dirty = true;
                        }
                        _ => break,
                    }
                }
                _ = &mut kill_rx, if !killed => {
                    killed = true;
                    kill_tree(pid);
                }
                _ = tokio::time::sleep(tick), if dirty => {}
            }
            if dirty && last_push.elapsed() >= tick {
                dirty = false;
                last_push = std::time::Instant::now();
                let st = self.st.lock();
                self.push_msg(&st, &thread_id, &msg_id);
                drop(st);
                self.push_status_soon();
            }
        }
        let status = child.wait().await.ok();
        let _ = err_task.await;
        let code = status.and_then(|s| s.code());
        let err = {
            let mut st = self.st.lock();
            let run = st.runs.get(&msg_id);
            let (stopped, spawn_err, done_err, stderr, raw) = run.map(|r| (r.stopped, r.spawn_error.clone(), r.done_error.clone(), r.stderr.clone(), r.raw.clone())).unwrap_or_default();
            let mut err = String::new();
            if stopped {
                err = "Stopped by you.".into();
            } else if let Some(e) = spawn_err {
                err = e;
            } else if let Some(e) = done_err {
                err = e;
            } else if code.is_some_and(|c| c != 0) {
                let out = prov::clean_output(if stderr.is_empty() { &raw } else { &stderr });
                if IS_WIN && stderr.contains("is not recognized") {
                    err = format!("\"{cli}\" not found. Install it or set the full path in Settings → Accounts.");
                } else {
                    err = prov::friendly_error(&out).unwrap_or_else(|| out.lines().last().map(String::from).unwrap_or_else(|| format!("Exited with code {}.", code.unwrap_or(-1))));
                    let detail = clip(&format!("Exited with code {}.\n\n{out}", code.unwrap_or(-1)), 6000);
                    Self::with_msg(&mut st, &thread_id, &msg_id, |m| m.error_detail = Some(detail));
                }
            } else if !prov::plain_text(&provider) && !agent.plain_output && !raw.trim().is_empty() {
                Self::with_msg(&mut st, &thread_id, &msg_id, |m| {
                    if m.text.is_empty() && m.steps.is_empty() {
                        m.text = raw.trim().to_string();
                    }
                });
            }
            err
        };
        self.finish(&agent, &thread_id, &msg_id, err, prompt_file);
    }

    fn on_line(self: &Arc<Self>, agent: &Agent, thread_id: &str, msg_id: &str, line: &str) {
        if line.trim().is_empty() {
            return;
        }
        if prov::plain_text(&agent.provider) || agent.plain_output {
            self.apply(agent, thread_id, msg_id, Ev::Text { text: format!("{line}\n"), delta: true });
            return;
        }
        match serde_json::from_str::<Value>(line) {
            Ok(v) => {
                for ev in prov::parse_line(&agent.provider, &v) {
                    self.apply(agent, thread_id, msg_id, ev);
                }
            }
            Err(_) => {
                let mut st = self.st.lock();
                if let Some(r) = st.runs.get_mut(msg_id) {
                    r.raw.push_str(line);
                    r.raw.push('\n');
                    if r.raw.len() > 6000 {
                        let cut = r.raw.ceil_char_boundary(r.raw.len() - 6000);
                        r.raw = r.raw[cut..].to_string();
                    }
                }
                self.term(&mut st, agent, thread_id, "log", line);
            }
        }
    }

    fn apply(self: &Arc<Self>, agent: &Agent, thread_id: &str, msg_id: &str, ev: Ev) {
        let mut st = self.st.lock();
        let mut term: Option<(&str, String)> = None;
        let mut expo: Option<String> = None;
        let mut preview: Option<String> = None;
        let mut session: Option<String> = None;
        match ev {
            Ev::Session { id, model } => {
                if !id.is_empty() {
                    session = Some(id);
                }
                if !model.is_empty() {
                    Self::with_msg(&mut st, thread_id, msg_id, |m| m.model = Some(model));
                }
            }
            Ev::Live(piece) => {
                let from = st.runs.get(msg_id).and_then(|r| r.live_from);
                let start = Self::with_msg(&mut st, thread_id, msg_id, |m| {
                    let start = from.unwrap_or(m.text.len());
                    if from.is_none() && !m.text.is_empty() {
                        m.text.push_str("\n\n");
                    }
                    m.text.push_str(&piece);
                    start
                });
                if let (Some(r), Some(start)) = (st.runs.get_mut(msg_id), start) {
                    r.live_from = Some(start);
                }
            }
            Ev::Text { text, delta } => {
                let last = short(text.trim().lines().last().unwrap_or(""), 140);
                // The whole block replaces what was streamed of it.
                let from = st.runs.get_mut(msg_id).and_then(|r| r.live_from.take());
                Self::with_msg(&mut st, thread_id, msg_id, |m| {
                    if let Some(i) = from.filter(|i| *i <= m.text.len() && m.text.is_char_boundary(*i)) {
                        m.text.truncate(i);
                    }
                    if delta {
                        m.text.push_str(&text);
                    } else {
                        if !m.text.is_empty() {
                            m.text.push_str("\n\n");
                        }
                        m.text.push_str(&text);
                    }
                });
                if let Some(r) = st.runs.get_mut(msg_id) {
                    r.last_line = last;
                }
            }
            Ev::Thinking(t) => {
                Self::with_msg(&mut st, thread_id, msg_id, |m| {
                    let s = if m.thinking.is_empty() { t } else { format!("{}\n\n{t}", m.thinking) };
                    m.thinking = clip(&s, 8000);
                });
                if let Some(r) = st.runs.get_mut(msg_id) {
                    r.last_line = "thinking…".into();
                }
            }
            Ev::Command { id, command } => {
                let new = Self::with_msg(&mut st, thread_id, msg_id, |m| {
                    if let Some(s) = m.steps.iter_mut().find(|s| !id.is_empty() && s.id == id) {
                        if !command.is_empty() {
                            s.command = Some(command.clone());
                        }
                        false
                    } else {
                        m.steps.push(Step { kind: "command".into(), id: if id.is_empty() { uid("") } else { id.clone() }, command: Some(command.clone()), ..Default::default() });
                        true
                    }
                })
                .unwrap_or(false);
                if new {
                    if let Some(r) = st.runs.get_mut(msg_id) {
                        r.last_line = format!("$ {}", short(&command, 120));
                    }
                    term = Some(("command", command));
                }
            }
            Ev::Tool { id, name, detail, touched } => {
                let new = Self::with_msg(&mut st, thread_id, msg_id, |m| {
                    if let Some(s) = m.steps.iter_mut().find(|s| !id.is_empty() && s.id == id) {
                        if !detail.is_empty() {
                            s.detail = Some(detail.clone());
                        }
                        false
                    } else {
                        m.steps.push(Step { kind: "tool".into(), id: if id.is_empty() { uid("") } else { id.clone() }, name: Some(name.clone()), detail: Some(detail.clone()), files: touched.iter().take(6).cloned().collect(), ..Default::default() });
                        true
                    }
                })
                .unwrap_or(false);
                if new {
                    if let Some(r) = st.runs.get_mut(msg_id) {
                        r.last_line = format!("{name} {detail}");
                        for f in touched {
                            if !r.touched.contains(&f) {
                                r.touched.push(f);
                            }
                        }
                    }
                    term = Some(("tool", format!("{name} {detail}")));
                }
            }
            Ev::Output { id, text, is_error } => {
                let is_cmd = Self::with_msg(&mut st, thread_id, msg_id, |m| {
                    m.steps.iter_mut().find(|s| s.id == id).map(|s| {
                        s.output = Some(clip(&text, MAX_OUT));
                        s.is_error = is_error;
                        s.kind == "command"
                    })
                })
                .flatten();
                if is_cmd.is_some() {
                    expo = find_expo(&text);
                    preview = find_web_preview(&text);
                }
                if is_cmd == Some(true) {
                    term = Some((if is_error { "error" } else { "output" }, text));
                }
            }
            Ev::Usage { input, output, cached } => {
                if let Some(r) = st.runs.get_mut(msg_id) {
                    r.usage.0 += input;
                    r.usage.1 += output;
                    r.usage.2 += cached;
                }
            }
            Ev::Limit(info) => {
                let mut info = info;
                if info.is_object() {
                    info["source"] = json!("cli");
                }
                st.usage.set_limit(&agent.id, info);
            }
            Ev::Error(text) => {
                let friendly = prov::friendly_error(&text);
                Self::with_msg(&mut st, thread_id, msg_id, |m| {
                    m.error = friendly.clone().unwrap_or_else(|| text.clone());
                    if friendly.is_some() {
                        m.error_detail = Some(clip(&text, 6000));
                    }
                });
                term = Some(("error", text));
            }
            Ev::Done { session: s, is_error, error_text, usage, cost } => {
                let text = Self::with_msg(&mut st, thread_id, msg_id, |m| m.text.clone()).unwrap_or_default();
                expo = find_expo(&text);
                if !s.is_empty() {
                    session = Some(s);
                }
                if let Some(r) = st.runs.get_mut(msg_id) {
                    r.got_done = true;
                    if let Some(tx) = r.end_input.take() {
                        let _ = tx.send(());
                    }
                    if let Some((i, o, c)) = usage {
                        r.usage = (if i > 0 { i } else { r.usage.0 }, if o > 0 { o } else { r.usage.1 }, if c > 0 { c } else { r.usage.2 }, cost);
                    }
                    if is_error {
                        r.done_error = Some(prov::friendly_error(&error_text).unwrap_or(if error_text.is_empty() { "The agent reported an error.".into() } else { error_text }));
                    }
                }
            }
        }
        if let Some(s) = session {
            if let Some(t) = st.threads.iter_mut().find(|t| t.id == thread_id) {
                t.sessions.insert(agent.id.clone(), json!(s));
            }
        }
        if let Some((k, text)) = term {
            self.term(&mut st, agent, thread_id, k, &text);
        }
        drop(st);
        if let Some(u) = expo {
            self.set_expo(thread_id, &u, &agent.name);
        }
        if let Some(u) = preview {
            self.set_preview(thread_id, &u, &agent.name);
        }
        self.save_soon();
    }

    /// The Expo Go link for a chat (from a dev server or a reply). Empty clears it.
    pub fn set_expo(&self, thread_id: &str, url: &str, from: &str) {
        let mut st = self.st.lock();
        let Some(t) = st.threads.iter_mut().find(|t| t.id == thread_id) else { return };
        let cur = t.expo["url"].as_str().unwrap_or("").to_string();
        if (url.is_empty() && cur.is_empty()) || url == cur {
            return;
        }
        t.expo = if url.is_empty() { Value::Null } else { json!({ "url": url, "from": short(from, 60), "at": now_ms() }) };
        let e = t.expo.clone();
        self.save_threads(&st);
        self.send_ev("push:expo", json!({ "threadId": thread_id, "expo": e }));
    }

    /// A local web address the chat's dev server serves, for the iPhone viewer.
    pub fn set_preview(&self, thread_id: &str, url: &str, from: &str) {
        let mut st = self.st.lock();
        let Some(t) = st.threads.iter_mut().find(|t| t.id == thread_id) else { return };
        if t.preview["url"].as_str() == Some(url) || (url.is_empty() && t.preview.is_null()) {
            return;
        }
        t.preview = if url.is_empty() { Value::Null } else { json!({ "url": url, "from": short(from, 60), "at": now_ms() }) };
        let p = t.preview.clone();
        self.save_threads(&st);
        self.send_ev("push:preview", json!({ "threadId": thread_id, "preview": p }));
    }

    fn finish(self: &Arc<Self>, agent: &Agent, thread_id: &str, msg_id: &str, err: String, prompt_file: Option<PathBuf>) {
        if let Some(p) = prompt_file {
            let _ = std::fs::remove_file(p);
        }
        let mut st = self.st.lock();
        let run = st.runs.remove(msg_id);
        let text = Self::with_msg(&mut st, thread_id, msg_id, |m| m.text.clone()).unwrap_or_default();
        let (clean, applied) = st.brain.apply_markers(&text, &agent.name);
        let usage = run.as_ref().map(|r| r.usage).unwrap_or_default();
        let limited = run.as_ref().map(|r| r.limited).unwrap_or(false) || (!err.is_empty() && (LIMIT_RE.is_match(&err) || run.as_ref().is_some_and(|r| LIMIT_RE.is_match(&r.stderr))));
        let model = agent.model.clone();
        let finished = Self::with_msg(&mut st, thread_id, msg_id, |m| {
            m.text = clean.clone();
            m.brain = applied.clone();
            m.usage = json!({ "input": usage.0, "output": usage.1, "cached": usage.2, "cost": usage.3 });
            m.ms = now_ms() - m.t;
            if m.model.is_none() && !model.is_empty() {
                m.model = Some(model.clone());
            }
            if err.is_empty() {
                m.status = "done".into();
            } else {
                m.status = "error".into();
                m.error = err.clone();
            }
            m.clone()
        });
        if usage.0 > 0 || usage.1 > 0 {
            st.usage.record(&agent.id, usage.0, usage.1, usage.3);
        }
        if !err.is_empty() {
            if limited {
                st.usage.set_limit(&agent.id, json!({ "source": "error", "status": "rejected", "message": short(&err, 300) }));
            }
            static STALE: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| regex::Regex::new(r"(?i)session|resume|conversation").unwrap());
            if STALE.is_match(&err) {
                if let Some(t) = st.threads.iter_mut().find(|t| t.id == thread_id) {
                    t.sessions.remove(&agent.id);
                }
            }
            st.brain.log(&agent.name, &format!("failed: {}", short(&err, 160)));
            st.last.insert(agent.id.clone(), Last { state: if limited { "limited" } else { "error" }.into(), last_line: short(&err, 140), last_error: err.clone() });
        } else {
            let src = st.usage.data.limits.get(&agent.id).and_then(|l| l["source"].as_str()).unwrap_or("").to_string();
            if src == "error" {
                st.usage.clear_limit(&agent.id);
            }
            let first = clean.replace('\n', " ");
            st.brain.log(&agent.name, &format!("finished: {}", if first.trim().is_empty() { "(no text)".into() } else { short(first.trim(), 160) }));
            let last_line = clean.lines().filter(|l| !l.trim().is_empty() && !l.trim_start().starts_with("```")).last().unwrap_or("").to_string();
            st.last.insert(agent.id.clone(), Last { state: "idle".into(), last_line: short(&last_line, 140), last_error: String::new() });
        }
        let ms = finished.as_ref().map(|m| m.ms).unwrap_or(0);
        self.term(&mut st, agent, thread_id, if err.is_empty() { "info" } else { "error" }, &if err.is_empty() { format!("Finished in {}s", (ms / 1000).max(1)) } else { err.clone() });
        if let Some(t) = st.threads.iter_mut().find(|t| t.id == thread_id) {
            t.updated = now_ms();
        }
        self.save_threads(&st);
        self.push_msg(&st, thread_id, msg_id);
        self.push_threads(&st);
        drop(st);
        if !applied.is_empty() {
            self.send_ev("push:brain", Value::Null);
        }
        self.push_status();
        self.send_ev("hub:finished", json!(agent.id));
        if let (Some(mut r), Some(m)) = (run, finished) {
            if let Some(w) = r.waiter.take() {
                let _ = w.send(m);
            }
        }
    }

    fn stop_run(r: &mut Run) {
        r.stopped = true;
        if let Some(k) = r.kill.take() {
            let _ = k.send(());
        }
    }

    /// Stops an account: in one chat when a thread is given, else everywhere.
    pub fn stop(&self, agent_id: &str, thread_id: Option<&str>) {
        let mut st = self.st.lock();
        for r in st.runs.values_mut().filter(|r| r.agent_id == agent_id && thread_id.map(|t| t == r.thread_id).unwrap_or(true)) {
            Self::stop_run(r);
        }
    }

    pub fn stop_thread(&self, thread_id: &str) {
        let mut st = self.st.lock();
        if let Some(f) = st.team_runs.get(thread_id) {
            f.store(true, Ordering::SeqCst);
        }
        for r in st.runs.values_mut().filter(|r| r.thread_id == thread_id) {
            Self::stop_run(r);
        }
    }

    pub fn stop_all(&self) {
        let mut st = self.st.lock();
        for f in st.team_runs.values() {
            f.store(true, Ordering::SeqCst);
        }
        for r in st.runs.values_mut() {
            Self::stop_run(r);
        }
    }

    /// Chats from another copy of the same room (the computer, or the cloud copy while it was off).
    pub fn merge_threads(&self, list: &Value) -> usize {
        let mut st = self.st.lock();
        let mut changed = 0;
        let def_ws = st.config.default_workspace.clone();
        let items: Vec<Value> = match list {
            Value::Object(m) => m.values().cloned().collect(),
            Value::Array(a) => a.clone(),
            _ => return 0,
        };
        for x in items {
            let Some(id) = x["id"].as_str() else { continue };
            let msgs: Vec<Msg> = x["messages"].as_array().into_iter().flatten().filter_map(|m| serde_json::from_value::<Msg>(m.clone()).ok()).filter(|m| !m.id.is_empty() && m.status != "running").collect();
            let idx = match st.threads.iter().position(|t| t.id == id) {
                Some(i) => i,
                None => {
                    if msgs.is_empty() {
                        continue;
                    }
                    let last = msgs.iter().rev().find_map(|m| m.agent_id.clone());
                    st.threads.insert(0, Thread { id: id.into(), title: x["title"].as_str().unwrap_or("Chat").into(), workspace: x["workspace"].as_str().map(String::from).unwrap_or(def_ws.clone()), agent_id: last, created: msgs[0].t, updated: now_ms(), merged: true, ..Default::default() });
                    0
                }
            };
            let t = &mut st.threads[idx];
            let have: std::collections::HashSet<String> = t.messages.iter().map(|m| m.id.clone()).collect();
            let add: Vec<Msg> = msgs.into_iter().filter(|m| !have.contains(&m.id)).map(|mut m| { m.merged = true; m }).collect();
            if add.is_empty() {
                continue;
            }
            t.updated = t.updated.max(add.iter().map(|m| m.t).max().unwrap_or(0));
            t.messages.extend(add);
            t.messages.sort_by_key(|m| m.t);
            if t.title == "New chat" {
                if let Some(ti) = x["title"].as_str() {
                    t.title = ti.into();
                }
            }
            changed += 1;
        }
        if changed > 0 {
            st.threads.sort_by(|a, b| b.updated.cmp(&a.updated));
            self.save_threads(&st);
            self.push_threads(&st);
        }
        changed
    }
}

pub fn kill_tree(pid: Option<u32>) {
    let Some(pid) = pid else { return };
    #[cfg(windows)]
    {
        let _ = crate::util::std_command("taskkill").args(["/pid", &pid.to_string(), "/T", "/F"]).spawn();
    }
    #[cfg(unix)]
    {
        // The child leads its own process group, so the whole tree goes.
        let _ = std::process::Command::new("kill").args(["-TERM", &format!("-{pid}")]).status();
    }
}

pub fn github_note(login: &str, push: &str) -> String {
    format!(
        "=== GITHUB ===\nThe user linked GitHub as @{login}. git and gh are signed in for you (GH_TOKEN is set). Use them when the request needs GitHub: clone, branch, commit, push, pull requests, issues, releases, Actions. {} Never force-push, never rewrite pushed history, never print the token. ===",
        if push == "branch" { "Push changes to a new branch and open a pull request unless the user names a branch." } else { "When the work is done, commit and push to the folder's branch unless the user asks for a pull request." }
    )
}

#[cfg(test)]
mod prompt_tests {
    use super::{fingerprint, strip_code};

    #[test]
    fn old_code_blocks_are_left_out() {
        let t = "Done.\n```rust\nfn main() {}\n```\nAll good.";
        assert_eq!(strip_code(t), "Done.\n[code block left out]\nAll good.");
        assert_eq!(strip_code("no code"), "no code");
    }

    #[test]
    fn fingerprint_is_stable() {
        assert_eq!(fingerprint("brain"), fingerprint("brain"));
        assert_ne!(fingerprint("brain"), fingerprint("brain2"));
    }
}
