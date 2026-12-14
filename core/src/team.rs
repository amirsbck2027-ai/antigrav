//! Team mode: several accounts work on one request in the same project.
//!  1. The lead plans: splits the request into tasks for the best members, by strengths and quota left.
//!  2. Members work in parallel; a task waits for the tasks it depends on.
//!  3. The lead reviews, may hand back fixes (at most two rounds), and reports.
use crate::config::Agent;
use crate::hub::{Hub, RunOpts};
use crate::links::team_eta;
use crate::model::{Msg, Task};
use crate::providers::{self as prov, title_from};
use crate::util::{now_ms, short, stamp, uid};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const MAX_TASKS: usize = 8;
const MAX_FIX_ROUNDS: i64 = 2;
const DIRECT_TAG: &str = "DRIFT-ANSWERED";
static DIRECT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?im)^[ \t>*_`]*(?:DRIFT|HIVEMIND)-ANSWERED[ \t*_`.]*$").unwrap());
static FENCE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?is)```[a-z-]*\s*(.*?)```").unwrap());
static PLAN_BLOCK_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?is)```(?:drift-plan|hivemind-plan|json)?\s*[\[{].*?"(?:tasks|agent|member|assignee)".*?```"#).unwrap());

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() > n { format!("{} …", s.chars().take(n).collect::<String>()) } else { s.to_string() }
}

/// The first balanced {...} or [...] starting at byte i.
fn balanced(text: &str, i: usize) -> Option<&str> {
    let b = text.as_bytes();
    let open = *b.get(i)?;
    let close = if open == b'{' { b'}' } else { b']' };
    let (mut depth, mut in_str, mut esc) = (0i32, false, false);
    for (j, &c) in b.iter().enumerate().skip(i) {
        if in_str {
            if esc { esc = false } else if c == b'\\' { esc = true } else if c == b'"' { in_str = false }
        } else if c == b'"' {
            in_str = true
        } else if c == open {
            depth += 1
        } else if c == close {
            depth -= 1;
            if depth == 0 {
                return text.get(i..=j);
            }
        }
    }
    None
}

fn loose_json(t: &str) -> Option<Value> {
    static CMT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?m)^\s*//.*$").unwrap());
    static TRAIL: Lazy<Regex> = Lazy::new(|| Regex::new(r",\s*([}\]])").unwrap());
    let c = TRAIL.replace_all(&CMT.replace_all(t, ""), "$1").to_string();
    serde_json::from_str(&c).ok()
}

#[derive(Clone, Debug)]
pub struct RawTask {
    pub id: String,
    pub agent: String,
    pub title: String,
    pub details: String,
    pub after: Vec<String>,
}

fn sv(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        match &v[*k] {
            Value::String(s) if !s.is_empty() => return s.clone(),
            Value::Number(n) => return n.to_string(),
            _ => {}
        }
    }
    String::new()
}

fn as_tasks(j: &Value) -> Option<Vec<RawTask>> {
    let list = if j.is_array() { j.as_array() } else { j["tasks"].as_array().or(j["plan"].as_array()).or(j["team"]["tasks"].as_array()) }?;
    let out: Vec<RawTask> = list
        .iter()
        .filter(|t| t.is_object())
        .enumerate()
        .map(|(i, t)| {
            let after = ["after", "dependsOn", "depends_on", "deps"].iter().find_map(|k| match &t[*k] {
                Value::Array(a) => Some(a.iter().map(|x| x.as_str().map(String::from).unwrap_or(x.to_string()).trim_start_matches('#').to_string()).collect()),
                Value::String(s) if !s.is_empty() => Some(vec![s.trim_start_matches('#').to_string()]),
                Value::Number(n) => Some(vec![n.to_string()]),
                _ => None,
            });
            let id = sv(t, &["id"]);
            RawTask {
                id: if id.is_empty() { (i + 1).to_string() } else { id.trim_start_matches('#').to_string() },
                agent: sv(t, &["agent", "member", "assignee", "owner", "who"]),
                title: sv(t, &["title", "name", "task"]),
                details: sv(t, &["details", "description", "desc", "instructions"]),
                after: after.unwrap_or_default(),
            }
        })
        .filter(|t| !t.title.is_empty() || !t.details.is_empty())
        .collect();
    (!out.is_empty()).then_some(out)
}

/// The plan in the lead's answer: a fenced block, or bare JSON anywhere.
pub fn parse_plan(text: &str) -> Option<Vec<RawTask>> {
    let mut tries: Vec<String> = FENCE_RE.captures_iter(text).map(|c| c[1].to_string()).collect();
    for key in ["{\"tasks\"", "{ \"tasks\""] {
        if let Some(i) = text.find(key) {
            if let Some(b) = balanced(text, i) {
                tries.push(b.into());
            }
        }
    }
    if let Some(i) = text.find("\"tasks\"") {
        if let Some(j) = text[..i].rfind('{') {
            if let Some(b) = balanced(text, j) {
                tries.push(b.into());
            }
        }
    }
    for t in tries {
        let s = t.trim();
        let Some(start) = s.find(['{', '[']) else { continue };
        let cand = balanced(s, start).unwrap_or(&s[start..]);
        if let Some(j) = loose_json(cand) {
            if let Some(ts) = as_tasks(&j) {
                return Some(ts);
            }
        }
    }
    None
}

pub fn strip_plan(text: &str) -> String {
    let mut s = PLAN_BLOCK_RE.replace_all(text, "").to_string();
    static T: Lazy<Regex> = Lazy::new(|| Regex::new(r#"\{\s*"tasks""#).unwrap());
    if let Some(m) = T.find(&s) {
        if let Some(b) = balanced(&s, m.start()).map(|b| b.len()) {
            s = format!("{}{}", &s[..m.start()], &s[m.start() + b..]);
        }
    }
    s.trim().to_string()
}

fn norm(x: &str) -> String {
    x.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

pub fn match_member<'a>(members: &'a [Agent], name: &str) -> Option<&'a Agent> {
    let k = norm(name);
    if k.is_empty() {
        return None;
    }
    members.iter().find(|a| norm(&a.name) == k)
        .or_else(|| members.iter().find(|a| norm(&a.name).contains(&k) || k.contains(&norm(&a.name))))
        .or_else(|| members.iter().find(|a| norm(&a.provider) == k || k.contains(&norm(&a.provider))))
}

static WORK_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b(fix|build|make|add|create|implement|write|rewrite|change|update|remove|delete|deploy|test|run|install|refactor|rename|move|set ?up|setup|port|migrate|generate|design|improve|optimi[sz]e|clean|finish|continue|redo|code|ship|merge|edit|replace|convert|upgrade|debug|split|translate)\b").unwrap());
pub fn simple_ask(goal: &str) -> bool {
    static CHAT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^(hi|hey|hello|yo|thanks|thank you|thx|ok|okay|cool|nice|great|good job|well done)\b").unwrap());
    let s = goal.trim();
    if s.is_empty() || s.len() > 160 || s.lines().count() > 2 || s.contains("```") || WORK_RE.is_match(s) {
        return false;
    }
    s.ends_with('?') || CHAT.is_match(s)
}

fn task_for(id: String, title: String, details: String, after: Vec<String>, a: &Agent) -> Task {
    Task { id, title, details, after, agent_id: a.id.clone(), agent_name: a.name.clone(), color: a.color.clone(), status: "pending".into(), ..Default::default() }
}

/// Every working member gets something: idle members take a task from the busiest, then the rest check work.
pub fn balance(mut tasks: Vec<Task>, usable: &[Agent], next_id: &mut dyn FnMut() -> String) -> Vec<Task> {
    let load = |tasks: &[Task], id: &str| tasks.iter().filter(|t| t.agent_id == id).count();
    for a in usable {
        if tasks.iter().any(|t| t.agent_id == a.id) {
            continue;
        }
        let snapshot = tasks.clone();
        let donor = snapshot
            .iter()
            .filter(|t| load(&snapshot, &t.agent_id) > 1 && !snapshot.iter().any(|o| o.after.contains(&t.id) && o.agent_id == t.agent_id))
            .max_by_key(|t| load(&snapshot, &t.agent_id))
            .map(|t| t.id.clone());
        let Some(did) = donor else { break };
        if let Some(t) = tasks.iter_mut().find(|t| t.id == did) {
            t.moved_from = Some(t.agent_name.clone());
            t.agent_id = a.id.clone();
            t.agent_name = a.name.clone();
            t.color = a.color.clone();
        }
    }
    let builds: Vec<String> = tasks.iter().filter(|t| !t.check).map(|t| t.id.clone()).collect();
    for a in usable {
        if tasks.len() >= MAX_TASKS || tasks.iter().any(|t| t.agent_id == a.id) {
            continue;
        }
        let mut t = task_for(next_id(), "Check the others' work, run it, fix what is broken".into(),
            "When the tasks you waited for are done, read their changes, run the build or tests if the project has them, and fix small bugs you find. Do not rewrite working code.".into(), builds.clone(), a);
        t.check = true;
        tasks.push(t);
    }
    tasks
}

/// No plan at all from the lead: the lead builds, everyone else tests or reviews.
pub fn auto_split(goal: &str, lead: &Agent, usable: &[Agent]) -> Vec<Task> {
    let mut tasks = vec![task_for("1".into(), short(&goal.split_whitespace().collect::<Vec<_>>().join(" "), 80), goal.into(), vec![], lead)];
    for (i, a) in usable.iter().filter(|a| a.id != lead.id).take(MAX_TASKS - 1).enumerate() {
        let (t, d) = if i % 2 == 0 {
            ("Tests and edge cases", "After task #1, add or run tests for the new work, find edge cases and fix the bugs you find.")
        } else {
            ("Review and polish", "After task #1, review the changes, tidy names and docs, and fix small problems.")
        };
        tasks.push(task_for((i + 2).to_string(), t.into(), d.into(), vec!["1".into()], a));
    }
    tasks
}

pub struct TeamStart {
    pub thread_id: String,
    pub agent_ids: Vec<String>,
    pub lead_id: String,
    pub text: String,
    pub picks: Value,
}

struct Ctx {
    hub: Arc<Hub>,
    thread_id: String,
    team_id: String,
    stop: Arc<AtomicBool>,
    picks: Value,
    members: Vec<Agent>,
}

impl Ctx {
    fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    fn with_team<R>(&self, f: impl FnOnce(&mut Msg) -> R) -> Option<R> {
        let mut st = self.hub.st.lock();
        let t = st.threads.iter_mut().find(|t| t.id == self.thread_id)?;
        let m = t.messages.iter_mut().find(|m| m.id == self.team_id)?;
        Some(f(m))
    }

    fn team(&self) -> Msg {
        self.with_team(|m| m.clone()).unwrap_or_default()
    }

    fn update(&self) {
        let now = now_ms();
        let m = self.with_team(|m| {
            m.updated = Some(now);
            m.eta_at = if m.status == "running" { team_eta(&m.tasks, now) } else { None };
            m.clone()
        });
        let st = self.hub.st.lock();
        self.hub.save_threads(&st);
        drop(st);
        if let Some(m) = m {
            self.hub.send_ev("push:msg", json!({ "threadId": self.thread_id, "msg": m }));
        }
    }

    fn event(&self, text: String) {
        self.with_team(|m| {
            m.events.push(json!({ "t": now_ms(), "text": text }));
            if m.events.len() > 40 {
                m.events.remove(0);
            }
        });
    }

    fn quota_text(&self, id: &str) -> String {
        let st = self.hub.st.lock();
        match st.usage.data.plans.get(id).and_then(|p| p["windows"].as_array()).filter(|w| !w.is_empty()) {
            Some(w) => w.iter().take(3).map(|w| format!("{} {}% used", w["label"].as_str().unwrap_or(""), w["used"].as_f64().unwrap_or(0.0).round())).collect::<Vec<_>>().join(", "),
            None => "plan usage unknown".into(),
        }
    }

    fn usable(&self, a: &Agent) -> bool {
        let st = self.hub.st.lock();
        let max = st.config.s_num("teamMaxPct", 98.0);
        match st.usage.plan_peak(&a.id, &a.model) {
            Some(p) => !(p["used"].as_f64().unwrap_or(0.0) >= max && p["resetsAt"].as_i64().map(|r| r > now_ms()).unwrap_or(true)),
            None => true,
        }
    }

    fn roster(&self, lead: &str) -> String {
        self.members
            .iter()
            .map(|a| {
                let p = prov::info(&a.provider);
                let model = self.picks[&a.id]["model"].as_str().filter(|m| !m.is_empty()).map(String::from).unwrap_or(a.model.clone());
                format!(
                    "- \"{}\" ({}{}){}: good at {}. {}.{}",
                    a.name,
                    p.label,
                    if model.is_empty() { String::new() } else { format!(", model {model}") },
                    if a.id == lead { " [lead, you]" } else { "" },
                    p.strengths,
                    self.quota_text(&a.id),
                    if self.usable(a) { "" } else { " AT PLAN LIMIT, do not assign." }
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn names(&self) -> String {
        self.members.iter().map(|a| format!("\"{}\"", a.name)).collect::<Vec<_>>().join(", ")
    }

    fn brain_ctx(&self, a: &Agent) -> String {
        let st = self.hub.st.lock();
        let saver = st.config.s_str("saver");
        let thread = st.threads.iter().find(|t| t.id == self.thread_id);
        // A member resuming its own session already read the long lists once.
        let resumed = thread.and_then(|t| t.session(&a.id)).is_some() && prov::supports_resume(&a.provider);
        let compact = saver == "max" || (saver == "smart" && resumed);
        let ws = thread.map(|t| t.workspace.clone()).unwrap_or_default();
        let mem = crate::memory::prompt_block(&ws);
        let b = st.brain.context(&a.name, &a.provider, &Hub::others_working(&st, &a.id), compact);
        if mem.is_empty() { b } else { format!("{b}\n{mem}") }
    }

    fn workspace(&self) -> String {
        let st = self.hub.st.lock();
        st.threads.iter().find(|t| t.id == self.thread_id).map(|t| t.workspace.clone()).unwrap_or_default()
    }

    /// Adds an assistant message for one phase and runs it to the end.
    async fn turn(&self, a: &Agent, phase: &str, prompt: String, extra: Value) -> Option<Msg> {
        loop {
            if self.stopped() {
                return None;
            }
            let busy = { Hub::busy(&self.hub.st.lock(), &a.id, &self.thread_id) };
            if !busy {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        }
        let mut msg = Hub::new_assistant(a);
        let mut team = json!({ "teamId": self.team_id, "phase": phase });
        if let Value::Object(m) = extra.clone() {
            for (k, v) in m {
                team[k] = v;
            }
        }
        msg.team = team;
        let msg_id = msg.id.clone();
        let resume = {
            let mut st = self.hub.st.lock();
            let t = st.threads.iter_mut().find(|t| t.id == self.thread_id)?;
            t.messages.push(msg.clone());
            t.updated = now_ms();
            let resume = if prov::supports_resume(&a.provider) { t.session(&a.id) } else { None };
            self.hub.save_threads(&st);
            self.hub.push_threads(&st);
            resume
        };
        self.hub.send_ev("push:msg", json!({ "threadId": self.thread_id, "msg": msg }));
        let goal = self.team().goal.unwrap_or_default();
        let label = match phase {
            "plan" => format!("Plan the team's work: {goal}"),
            "review" => "Review the team's work".into(),
            _ => extra["taskTitle"].as_str().unwrap_or("Team task").to_string(),
        };
        crate::abilities::sync_shared(a, &crate::hub::profile_dir(&a.id));
        let pick = &self.picks[&a.id];
        let rx = self.hub.start_run(a, &self.thread_id, &msg_id, prompt, RunOpts {
            resume,
            model: pick["model"].as_str().unwrap_or("").chars().take(80).collect(),
            effort: pick["effort"].as_str().unwrap_or("").into(),
            approval: if phase == "plan" { "safe".into() } else { String::new() },
            images: vec![],
            task: label,
        });
        rx.await.ok()
    }

    fn set_msg_text(&self, id: &str, text: String, phase: Option<&str>) {
        let mut st = self.hub.st.lock();
        if let Some(m) = st.threads.iter_mut().find(|t| t.id == self.thread_id).and_then(|t| t.messages.iter_mut().find(|m| m.id == id)) {
            m.text = text;
            if let Some(p) = phase {
                m.team["phase"] = json!(p);
            }
            let m = m.clone();
            self.hub.save_threads(&st);
            drop(st);
            self.hub.send_ev("push:msg", json!({ "threadId": self.thread_id, "msg": m }));
        }
    }

    fn plan_prompt(&self, lead: &Agent) -> String {
        let usable = self.members.iter().filter(|a| self.usable(a)).count();
        let min = MAX_TASKS.min(usable.max(2));
        let goal = self.team().goal.unwrap_or_default();
        [
            self.brain_ctx(lead),
            String::new(),
            "=== TEAM MODE: YOU ARE THE LEAD ===".into(),
            format!("The user picked {} AI accounts to work together on one project in: {}", self.members.len(), self.workspace()),
            "Team members:".into(),
            self.roster(&lead.id),
            String::new(),
            "Right now your only job is to PLAN and hand out work. Look at the project if you need to, but do not change files and do not do the work yourself.".into(),
            format!("Split the request into {min} to {MAX_TASKS} tasks. Every member not at its plan limit must get at least one task."),
            "Members work at the same time: give work on the same files to the same member, or make a task wait with \"after\".".into(),
            "Match tasks to strengths and to quota left. You may give tasks to yourself too.".into(),
            format!("Use these exact member names in \"agent\": {}.", self.names()),
            format!("If the request is only a question or a chat line that needs no project work, do NOT plan: answer it yourself, short, then end with the line {DIRECT_TAG} on its own."),
            "Otherwise give a short plan for the user, then end with exactly one block like this (keep it exact and complete, even in a short reply style):".into(),
            "```drift-plan".into(),
            "{\"tasks\":[{\"id\":\"1\",\"agent\":\"<member name>\",\"title\":\"<short title>\",\"details\":\"<what to do and which files>\",\"after\":[]}]}".into(),
            "```".into(),
            String::new(),
            "=== USER REQUEST ===".into(),
            goal,
        ]
        .join("\n")
    }

    /// The lead's raw task list into real tasks with owners.
    fn assign(&self, raw: &[RawTask], first: usize) -> (Vec<Task>, Vec<Agent>, usize) {
        let usable: Vec<Agent> = self.members.iter().filter(|a| self.usable(a)).cloned().collect();
        let pool = if usable.is_empty() { self.members.clone() } else { usable };
        let round = self.team().round;
        let existing: Vec<String> = self.team().tasks.iter().map(|t| t.id.clone()).collect();
        let mut seen: std::collections::HashSet<String> = existing.iter().cloned().collect();
        let mut id_map = std::collections::HashMap::new();
        let mut n = first;
        let mut rr = 0;
        let mut tasks: Vec<Task> = raw
            .iter()
            .take(MAX_TASKS)
            .enumerate()
            .map(|(i, t)| {
                let a = match match_member(&self.members, &t.agent) {
                    Some(a) if self.usable(a) => a.clone(),
                    _ => {
                        rr += 1;
                        pool[(rr - 1) % pool.len()].clone()
                    }
                };
                let mut id = if t.id.is_empty() { (i + 1).to_string() } else { t.id.clone() };
                if seen.contains(&id) {
                    let nid = n.to_string();
                    id_map.insert(id.clone(), nid.clone());
                    id = nid;
                }
                while seen.contains(&id) {
                    n += 1;
                    id = n.to_string();
                }
                seen.insert(id.clone());
                n = n.max(id.parse::<usize>().unwrap_or(0) + 1);
                let title = short(if t.title.is_empty() { &t.details } else { &t.title }, 120);
                let details = if t.details.is_empty() { t.title.clone() } else { t.details.clone() };
                let mut x = task_for(id, title, details, t.after.iter().map(|d| id_map.get(d).cloned().unwrap_or(d.clone())).collect(), &a);
                x.round = round;
                x
            })
            .collect();
        let ids: std::collections::HashSet<String> = tasks.iter().map(|t| t.id.clone()).chain(existing).collect();
        for t in tasks.iter_mut() {
            let me = t.id.clone();
            t.after.retain(|x| ids.contains(x) && *x != me);
        }
        (tasks, pool, n)
    }

    fn review_prompt(&self, reviewer: &Agent, can_fix: bool) -> String {
        let team = self.team();
        let mut out = vec![
            self.brain_ctx(reviewer),
            String::new(),
            format!("=== TEAM MODE: FINAL REVIEW{} (you are the lead) ===", if team.round > 0 { format!(" AFTER FIX ROUND {}", team.round) } else { String::new() }),
            format!("Goal from the user: {}", team.goal.clone().unwrap_or_default()),
            format!("Project folder: {}", self.workspace()),
            String::new(),
            "What each member did:".into(),
        ];
        for t in &team.tasks {
            out.push(format!(
                "--- #{} {} [{}{}] {} ---\n{}",
                t.id, t.title, t.agent_name,
                t.rerouted.as_ref().map(|r| format!(", taken over from {r}")).unwrap_or_default(),
                t.status.to_uppercase(),
                clip(t.result.as_deref().unwrap_or("(no answer)"), 2500)
            ));
        }
        out.extend([String::new(), "Check that the pieces fit together. If the project has a build or tests, run them. Fix small integration problems yourself.".into()]);
        if can_fix {
            out.push(format!("If bigger work is still broken or missing, end your reply with a drift-plan block of fix tasks (at most 4) for the members best suited. Members: {}. Only add that block when real work is left.", self.names()));
        }
        out.push("When nothing is left, end with the result only: 1 to 3 short lines on what now works and anything left for the user.".into());
        out.join("\n")
    }

    fn task_prompt(&self, a: &Agent, t: &Task) -> String {
        let team = self.team();
        let mut out = vec![
            self.brain_ctx(a),
            String::new(),
            "=== TEAM MODE ===".into(),
            format!("You are \"{}\", one member of a team working at the same time in: {}", a.name, self.workspace()),
            format!("Lead: {}. Goal from the user: {}", team.lead_name.clone().unwrap_or_default(), team.goal.clone().unwrap_or_default()),
            String::new(),
            "Whole plan:".into(),
        ];
        for x in &team.tasks {
            out.push(format!("#{} [{}] {} ({})", x.id, x.agent_name, x.title, if x.id == t.id { "YOUR TASK".to_string() } else { x.status.clone() }));
        }
        out.extend([String::new(), format!("=== YOUR TASK #{}: {} ===", t.id, t.title), t.details.clone()]);
        let deps: Vec<&Task> = t.after.iter().filter_map(|d| team.tasks.iter().find(|x| &x.id == d)).collect();
        if !deps.is_empty() {
            out.push(String::new());
            out.push("Results of the tasks you waited for:".into());
            for d in deps {
                out.push(format!("#{} by {}: {}", d.id, d.agent_name, clip(d.result.as_deref().unwrap_or("(none)"), 1500)));
            }
        }
        out.extend([
            String::new(),
            "Rules:".into(),
            "- Do only your task. Other members are changing other parts right now.".into(),
            "- Do not edit files that belong to another running task, and never undo their changes.".into(),
            "- When you finish, say which files you changed and anything the others must know.".into(),
            format!("- End with: BRAIN:DONE {}", t.brain_id.clone().unwrap_or_default()),
        ]);
        out.join("\n")
    }

    fn write_note(&self) {
        let team = self.team();
        let ws = self.workspace();
        let st = self.hub.st.lock();
        let note = team.note_file.clone().unwrap_or_else(|| {
            let g: String = crate::brain::clean_title(&team.goal.clone().unwrap_or_default()).chars().take(40).collect();
            format!("team/{} {}.md", &stamp()[..10], g.trim())
        });
        let goal = team.goal.clone().unwrap_or_default();
        let mut lines = vec![
            format!("# Team: {}", short(&goal.replace('\n', " "), 80)),
            String::new(),
            format!("Lead: ({}) · Members: {} · Status: {}", team.lead_name.clone().unwrap_or_default(), team.members.as_array().into_iter().flatten().map(|m| format!("({})", m["name"].as_str().unwrap_or(""))).collect::<Vec<_>>().join(" "), team.status),
            format!("Project: [[project]] · Tasks: [[tasks]] · Folder: `{ws}`"),
            String::new(),
            "## Goal".into(),
            goal,
            String::new(),
            "## Plan".into(),
        ];
        for t in &team.tasks {
            lines.push(format!("- [{}] #{} {} → ({}){} · {}", if t.status == "done" { "x" } else { " " }, t.id, t.title, t.agent_name, if t.after.is_empty() { String::new() } else { format!(" after #{}", t.after.join(", #")) }, t.status));
        }
        if let Some(s) = &team.summary {
            lines.extend([String::new(), "## Summary".into(), s.clone()]);
        }
        let _ = st.brain.write(&note, &(lines.join("\n") + "\n"));
        drop(st);
        self.with_team(|m| m.note_file = Some(note));
    }
}

pub fn start(hub: &Arc<Hub>, s: TeamStart) -> Result<Value, String> {
    let (members, lead, team_id, stop) = {
        let mut st = hub.st.lock();
        if st.team_runs.contains_key(&s.thread_id) {
            return Err("A team is already working in this chat. Stop it first.".into());
        }
        let mut ids = s.agent_ids.clone();
        ids.dedup();
        let members: Vec<Agent> = ids.iter().filter_map(|id| st.config.agent(id).cloned()).filter(|a| prov::IDS.contains(&a.provider.as_str())).collect();
        if members.len() < 2 {
            return Err("Pick at least two accounts for team mode.".into());
        }
        let lead = members.iter().find(|a| a.id == s.lead_id).cloned().unwrap_or_else(|| members[0].clone());
        if Hub::busy(&st, &lead.id, &s.thread_id) {
            return Err(format!("{} (the lead) is busy. Wait or pick another lead.", lead.name));
        }
        let t = st.threads.iter_mut().find(|t| t.id == s.thread_id).ok_or("Chat not found.")?;
        let user = Msg { id: uid("m_"), role: "user".into(), text: s.text.clone(), t: now_ms(), team: json!(true), to_name: Some(format!("Team · {}", members.iter().map(|a| a.name.as_str()).collect::<Vec<_>>().join(", "))), ..Default::default() };
        let team = Msg {
            id: uid("m_"), role: "team".into(), t: now_ms(), status: "planning".into(), goal: Some(s.text.clone()),
            lead_id: Some(lead.id.clone()), lead_name: Some(lead.name.clone()),
            members: json!(members.iter().map(|a| json!({ "id": a.id, "name": a.name, "color": a.color, "provider": a.provider })).collect::<Vec<_>>()),
            ..Default::default()
        };
        let team_id = team.id.clone();
        t.messages.push(user);
        t.messages.push(team);
        if t.title == "New chat" {
            t.title = title_from(&s.text);
        }
        t.agent_id = Some(lead.id.clone());
        t.team = json!({ "agentIds": members.iter().map(|a| &a.id).collect::<Vec<_>>(), "leadId": lead.id });
        t.updated = now_ms();
        let user_msg = t.messages[t.messages.len() - 2].clone();
        let stop = Arc::new(AtomicBool::new(false));
        st.team_runs.insert(s.thread_id.clone(), stop.clone());
        hub.save_threads(&st);
        hub.push_threads(&st);
        hub.send_ev("push:msg", json!({ "threadId": s.thread_id, "msg": user_msg }));
        (members, lead, team_id, stop)
    };
    let ctx = Ctx { hub: hub.clone(), thread_id: s.thread_id.clone(), team_id: team_id.clone(), stop, picks: s.picks, members };
    ctx.update();
    tokio::spawn(async move {
        let r = flow(&ctx, &lead).await;
        let stopped = ctx.stopped();
        ctx.with_team(|m| {
            if let Err(e) = &r {
                m.status = "error".into();
                m.error = e.clone();
            }
            if stopped && m.status != "done" {
                m.status = "stopped".into();
            }
            for x in m.tasks.iter_mut() {
                if stopped && (x.status == "pending" || x.status == "running") {
                    x.status = "stopped".into();
                }
            }
            m.ended = Some(now_ms());
        });
        ctx.write_note();
        {
            let mut st = ctx.hub.st.lock();
            st.team_runs.remove(&ctx.thread_id);
        }
        ctx.update();
        let st = ctx.hub.st.lock();
        ctx.hub.push_threads(&st);
    });
    Ok(json!({ "ok": true, "msgId": team_id }))
}

async fn flow(c: &Ctx, lead: &Agent) -> Result<(), String> {
    // ---- 1. plan ----
    let plan = c.turn(lead, "plan", c.plan_prompt(lead), json!({})).await;
    let Some(plan) = plan else { return Ok(()) };
    if c.stopped() {
        return Ok(());
    }
    if plan.status == "error" {
        return Err(format!("{} could not plan: {}", lead.name, plan.error));
    }
    let goal = c.team().goal.unwrap_or_default();
    let mut raw = parse_plan(&plan.text);
    let tagged = DIRECT_RE.is_match(&plan.text);
    if plan.status == "done" && (tagged || (raw.is_none() && simple_ask(&goal))) {
        let answer = strip_plan(&DIRECT_RE.replace_all(&plan.text, ""));
        let answer = if answer.trim().is_empty() { "Done.".to_string() } else { answer.trim().to_string() };
        c.set_msg_text(&plan.id, answer.clone(), Some("answer"));
        c.with_team(|m| {
            m.direct = true;
            m.tasks.clear();
            m.summary = Some(clip(&answer, 4000));
            m.status = "done".into();
        });
        c.event(format!("{} answered directly. No team work needed.", lead.name));
        return Ok(());
    }
    let stripped = strip_plan(&plan.text);
    c.set_msg_text(&plan.id, if stripped.is_empty() { "Plan ready.".into() } else { stripped }, None);
    if raw.is_none() {
        c.event(format!("{} gave no task list. Asking again.", lead.name));
        c.update();
        let ask = [
            "=== TEAM MODE: YOU ARE THE LEAD ===".to_string(),
            "Your last answer had no task list, so the team cannot start.".into(),
            format!("Members: {}. Give every member at least one task.", c.names()),
            "Reply with ONLY this block, filled in. No other text.".into(),
            "```drift-plan".into(),
            "{\"tasks\":[{\"id\":\"1\",\"agent\":\"<member name>\",\"title\":\"<short title>\",\"details\":\"<what to do>\",\"after\":[]}]}".into(),
            "```".into(),
            String::new(),
            format!("User request: {goal}"),
        ]
        .join("\n");
        let Some(again) = c.turn(lead, "plan", ask, json!({ "retry": true })).await else { return Ok(()) };
        if c.stopped() {
            return Ok(());
        }
        raw = if again.status == "done" { parse_plan(&again.text) } else { None };
        let s = strip_plan(&again.text);
        c.set_msg_text(&again.id, if !s.is_empty() { s } else if raw.is_some() { "Task list ready.".into() } else { "No task list.".into() }, None);
    }
    let usable_now: Vec<Agent> = c.members.iter().filter(|a| c.usable(a)).cloned().collect();
    let tasks = match raw {
        Some(raw) => {
            let (tasks, pool, mut n) = c.assign(&raw, 1);
            let mut seen: std::collections::HashSet<String> = tasks.iter().map(|t| t.id.clone()).collect();
            let mut next = move || {
                while seen.contains(&n.to_string()) {
                    n += 1;
                }
                seen.insert(n.to_string());
                n += 1;
                (n - 1).to_string()
            };
            balance(tasks, &pool, &mut next)
        }
        None => {
            c.event("No task list from the lead. Drift split the work itself.".into());
            let l = if c.usable(lead) { lead.clone() } else { usable_now.first().cloned().unwrap_or(lead.clone()) };
            auto_split(&goal, &l, if usable_now.is_empty() { &c.members } else { &usable_now })
        }
    };
    for t in &tasks {
        if let Some(f) = &t.moved_from {
            c.event(format!("#{} moved from {f} to {} so everyone works.", t.id, t.agent_name));
        }
        if t.check {
            c.event(format!("{} will check the others' work (#{}).", t.agent_name, t.id));
        }
    }
    let n_members = tasks.iter().map(|t| &t.agent_id).collect::<std::collections::HashSet<_>>().len();
    c.event(format!("{} handed out {} tasks to {n_members} members.", lead.name, tasks.len()));
    c.with_team(|m| {
        m.tasks = tasks;
        m.status = "running".into();
    });
    c.write_note();
    c.update();

    // ---- 2. work, review, fix rounds ----
    loop {
        let pending: Vec<String> = c.team().tasks.iter().filter(|t| t.status == "pending").map(|t| t.id.clone()).collect();
        work(c, &pending).await;
        if c.stopped() {
            return Ok(());
        }
        c.with_team(|m| m.status = "reviewing".into());
        c.update();
        let reviewer = if c.usable(lead) { lead.clone() } else { c.members.iter().find(|a| c.usable(a)).cloned().unwrap_or(lead.clone()) };
        let round = c.team().round;
        let can_fix = round < MAX_FIX_ROUNDS;
        let Some(rm) = c.turn(&reviewer, "review", c.review_prompt(&reviewer, can_fix), json!({ "round": round })).await else { return Ok(()) };
        if c.stopped() {
            return Ok(());
        }
        let fixes = if can_fix && rm.status == "done" { parse_plan(&rm.text) } else { None };
        if let Some(fixes) = fixes {
            let s = strip_plan(&rm.text);
            c.set_msg_text(&rm.id, if s.is_empty() { "Some fixes needed.".into() } else { s }, None);
            c.with_team(|m| m.round += 1);
            let first = c.team().tasks.len() + 1;
            let (mut new, _, _) = c.assign(&fixes[..fixes.len().min(4)], first);
            for t in new.iter_mut() {
                t.fix = true;
                if !t.title.starts_with("Fix") {
                    t.title = format!("Fix: {}", t.title);
                }
                c.event(format!("{} sent a fix to {}: {}", reviewer.name, t.agent_name, t.title));
            }
            c.with_team(|m| {
                m.tasks.extend(new);
                m.status = "running".into();
            });
            c.write_note();
            c.update();
            continue;
        }
        c.with_team(|m| {
            m.summary = Some(clip(&rm.text, 4000));
            m.status = if rm.status == "done" { "done".into() } else { "error".into() };
            if rm.status != "done" {
                m.error = if rm.error.is_empty() { "Review failed.".into() } else { rm.error.clone() };
            }
        });
        return Ok(());
    }
}

/// Runs pending tasks, in parallel where they do not wait on each other.
async fn work(c: &Ctx, ids: &[String]) {
    {
        let tasks = c.team().tasks;
        let lead = c.team().lead_name.unwrap_or_default();
        let mut brain_ids = Vec::new();
        {
            let st = c.hub.st.lock();
            for t in tasks.iter().filter(|t| ids.contains(&t.id) && t.brain_id.is_none()) {
                brain_ids.push((t.id.clone(), st.brain.add_task(&format!("[Team] {} → {}", t.title, t.agent_name), &lead)));
            }
        }
        c.with_team(|m| {
            for (id, b) in brain_ids {
                if let Some(t) = m.tasks.iter_mut().find(|t| t.id == id) {
                    t.brain_id = Some(b);
                }
            }
        });
        c.hub.send_ev("push:brain", Value::Null);
    }
    let mut running: Vec<(String, String, tokio::task::JoinHandle<Option<Msg>>)> = Vec::new();
    let finished = |s: &str| ["done", "error", "stopped"].contains(&s);
    while !c.stopped() {
        let all = c.team().tasks;
        let ready: Vec<Task> = all
            .iter()
            .filter(|t| ids.contains(&t.id) && t.status == "pending" && t.after.iter().all(|d| all.iter().find(|x| &x.id == d).map(|x| finished(&x.status)).unwrap_or(true)))
            .cloned()
            .collect();
        for t in ready {
            if running.iter().any(|(_, aid, _)| *aid == t.agent_id) {
                continue;
            }
            let Some(a) = c.members.iter().find(|a| a.id == t.agent_id).cloned() else { continue };
            c.with_team(|m| {
                if let Some(x) = m.tasks.iter_mut().find(|x| x.id == t.id) {
                    x.status = "running".into();
                    x.started_at = Some(now_ms());
                }
            });
            c.update();
            let prompt = c.task_prompt(&a, &t);
            // Each task runs in its own future; the hub does the real work in the background.
            let fut = {
                let hub = c.hub.clone();
                let thread_id = c.thread_id.clone();
                let team_id = c.team_id.clone();
                let stop = c.stop.clone();
                let picks = c.picks.clone();
                let members = c.members.clone();
                let (tid, title) = (t.id.clone(), t.title.clone());
                async move {
                    let ctx = Ctx { hub, thread_id, team_id, stop, picks, members };
                    ctx.turn(&a, "task", prompt, json!({ "taskId": tid, "taskTitle": title })).await
                }
            };
            running.push((t.id.clone(), t.agent_id.clone(), tokio::spawn(fut)));
        }
        if running.is_empty() {
            break;
        }
        // Wait for whichever task ends first.
        let (idx, res) = loop {
            if let Some(i) = running.iter().position(|(_, _, h)| h.is_finished()) {
                let (_, _, h) = running.remove(i);
                break (i, h.await.ok().flatten());
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        };
        let _ = idx;
        let Some(m) = res else {
            // A stopped run: mark whatever ended without a message.
            c.with_team(|tm| {
                for x in tm.tasks.iter_mut().filter(|x| x.status == "running" && !running.iter().any(|(id, _, _)| *id == x.id)) {
                    x.status = "stopped".into();
                    x.ended_at = Some(now_ms());
                }
            });
            continue;
        };
        let tid = m.team["taskId"].as_str().unwrap_or("").to_string();
        let mut reroute = None;
        c.with_team(|tm| {
            if let Some(x) = tm.tasks.iter_mut().find(|x| x.id == tid) {
                x.ended_at = Some(now_ms());
                x.msg_id = Some(m.id.clone());
                x.result = Some(clip(if m.text.is_empty() { &m.error } else { &m.text }, 3000));
                x.status = if m.status == "done" { "done".into() } else { "error".into() };
                if x.status == "error" && x.rerouted.is_none() && m.error != "Stopped by you." {
                    reroute = Some((x.id.clone(), x.agent_id.clone(), x.agent_name.clone(), x.brain_id.clone()));
                } else if x.status == "done" {
                    reroute = None;
                }
            }
        });
        if m.status == "done" {
            let t = c.team().tasks.into_iter().find(|x| x.id == tid);
            if let Some(b) = t.and_then(|t| t.brain_id) {
                let st = c.hub.st.lock();
                st.brain.complete_task(&b, m.agent_name.as_deref().unwrap_or(""));
            }
        }
        if let Some((id, from_id, from_name, _)) = reroute {
            if !c.stopped() {
                let other = c.members.iter().find(|a| a.id != from_id && c.usable(a) && !Hub::busy(&c.hub.st.lock(), &a.id, &c.thread_id)).or_else(|| c.members.iter().find(|a| a.id != from_id && c.usable(a))).cloned();
                if let Some(o) = other {
                    c.event(format!("{from_name} failed #{id}. {} takes over.", o.name));
                    c.with_team(|tm| {
                        if let Some(x) = tm.tasks.iter_mut().find(|x| x.id == id) {
                            x.rerouted = Some(from_name.clone());
                            x.agent_id = o.id.clone();
                            x.agent_name = o.name.clone();
                            x.color = o.color.clone();
                            x.status = "pending".into();
                        }
                    });
                }
            }
        }
        c.hub.send_ev("push:brain", Value::Null);
        c.update();
    }
    if c.stopped() {
        return;
    }
    c.with_team(|m| {
        for t in m.tasks.iter_mut().filter(|t| ids.contains(&t.id) && t.status == "pending") {
            t.status = "error".into();
            t.result = Some("Skipped: it waited on a task that never ran.".into());
        }
    });
}

pub fn stop(hub: &Arc<Hub>, thread_id: &str) -> bool {
    let has = hub.st.lock().team_runs.contains_key(thread_id);
    hub.stop_thread(thread_id);
    has
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plan() {
        let t = "Plan:\n```drift-plan\n{\"tasks\":[{\"id\":\"1\",\"agent\":\"Codex 1\",\"title\":\"API\",\"after\":[]},{\"id\":2,\"agent\":\"claude\",\"title\":\"Tests\",\"after\":[\"#1\"],}]}\n```";
        let p = parse_plan(t).unwrap();
        assert_eq!(p.len(), 2);
        assert_eq!(p[1].after, vec!["1"]);
        assert_eq!(strip_plan(t), "Plan:");
    }
    #[test]
    fn asks() {
        assert!(simple_ask("are you done?"));
        assert!(!simple_ask("fix the login page"));
    }
}
