//! Adapters for each AI CLI: how to build the command line for one headless turn,
//! how to turn one stdout line into events, and how to sign in.
//! The prompt always goes in on stdin (or a file), so there is no shell quoting trouble on Windows.
use crate::config::Agent;
use crate::util::{short, IS_WIN};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::Path;

pub static LIMIT_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)rate.?limit|usage limit|limit reached|quota|resource[_ ]exhausted|too many requests|\b429\b|hit your limit").unwrap()
});

#[derive(Debug, Clone)]
pub enum Ev {
    Session { id: String, model: String },
    Text { text: String, delta: bool },
    /// A piece of text still being written; the whole block follows as Text and replaces it.
    Live(String),
    Thinking(String),
    Command { id: String, command: String },
    Tool { id: String, name: String, detail: String, touched: Vec<String> },
    Output { id: String, text: String, is_error: bool },
    Usage { input: i64, output: i64, cached: i64 },
    Limit(Value),
    Error(String),
    Done { session: String, is_error: bool, error_text: String, usage: Option<(i64, i64, i64)>, cost: f64 },
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub id: &'static str,
    pub label: &'static str,
    pub default_cli: &'static str,
    pub login_hint: &'static str,
    pub usage_hint: &'static str,
    pub models: Vec<&'static str>,
    pub efforts: Vec<&'static str>,
    pub strengths: &'static str,
    pub install: &'static str,
}

pub const IDS: [&str; 6] = ["claude", "codex", "antigravity", "gemini", "copilot", "custom"];

pub fn info(id: &str) -> ProviderInfo {
    let std5 = vec!["low", "medium", "high", "xhigh", "max"];
    match id {
        "claude" => ProviderInfo {
            id: "claude", label: "Claude Code", default_cli: "claude",
            login_hint: "In the window that opens, type /login and finish sign-in in the browser. Then close it.",
            usage_hint: "Type /usage to see the official plan limits for this account.",
            models: vec!["fable", "opus", "sonnet", "haiku"], efforts: std5,
            strengths: "careful multi-file coding, refactors, architecture and code review",
            install: "npm i -g @anthropic-ai/claude-code",
        },
        "codex" => ProviderInfo {
            id: "codex", label: "Codex", default_cli: "codex",
            login_hint: "Finish ChatGPT sign-in in the browser that opens. Then close the window.",
            usage_hint: "Type /status to see the official plan limits for this account.",
            models: vec![], efforts: std5,
            strengths: "fast implementation, tests, scripts and debugging",
            install: "npm i -g @openai/codex",
        },
        "antigravity" => ProviderInfo {
            id: "antigravity", label: "Antigravity", default_cli: "agy",
            login_hint: "Pick Google sign-in and finish in the browser. Then type /quit.",
            usage_hint: "Shows the official Antigravity quota for this account.",
            models: vec!["Gemini 3 Pro", "Gemini 3 Flash", "Claude Sonnet 5.5", "Claude Opus 5.5", "GPT-OSS 120B"], efforts: vec![],
            strengths: "Gemini, Claude and GPT models with separate quota pools, very large context, UI and web work, research",
            install: "irm https://antigravity.google/cli/install.ps1 | iex",
        },
        "gemini" => ProviderInfo {
            id: "gemini", label: "Gemini CLI", default_cli: "gemini",
            login_hint: "Pick \"Login with Google\" and finish in the browser. Then type /quit.",
            usage_hint: "Type /stats to see usage for this session.",
            models: vec![], efforts: vec![],
            strengths: "large context reading and summaries",
            install: "npm i -g @google/gemini-cli",
        },
        "copilot" => ProviderInfo {
            id: "copilot", label: "GitHub Copilot", default_cli: "copilot",
            login_hint: "Type /login and finish GitHub sign-in in the browser. Then type /exit.",
            usage_hint: "Type /usage to see what this session used.",
            models: vec!["auto", "claude-sonnet-5.5", "gpt-6.2-sol"], efforts: std5,
            strengths: "GitHub work: issues, pull requests, Actions, and code changes that end in a PR",
            install: "npm i -g @github/copilot",
        },
        _ => ProviderInfo {
            id: "custom", label: "Custom CLI", default_cli: "", login_hint: "", usage_hint: "",
            models: vec![], efforts: vec![], strengths: "general help", install: "",
        },
    }
}

pub fn label(id: &str) -> &'static str {
    info(id).label
}

pub fn supports_resume(id: &str) -> bool {
    matches!(id, "claude" | "antigravity" | "codex")
}
pub fn plain_text(id: &str) -> bool {
    matches!(id, "copilot" | "custom")
}
pub fn prompt_file(id: &str) -> bool {
    id == "copilot"
}
pub fn keep_stdin_open(id: &str) -> bool {
    id == "antigravity"
}
pub fn login_command(id: &str) -> &'static str {
    match id {
        "claude" => "claude",
        "codex" => "codex login",
        "antigravity" => "agy",
        "gemini" => "gemini",
        "copilot" => "copilot",
        _ => "",
    }
}
pub fn usage_command(id: &str) -> &'static str {
    match id {
        "claude" => "claude",
        "codex" => "codex",
        "antigravity" => "agy usage",
        "gemini" => "gemini",
        "copilot" => "copilot",
        _ => "",
    }
}

/// Env vars that give an account its own sign-in folder.
pub fn profile_env(a: &Agent, profile: &Path) -> Vec<(String, String)> {
    if a.use_default_login {
        return vec![];
    }
    let p = profile.to_string_lossy().to_string();
    match a.provider.as_str() {
        "claude" => vec![("CLAUDE_CONFIG_DIR".into(), p)],
        "codex" => vec![("CODEX_HOME".into(), p)],
        "antigravity" | "gemini" => vec![("HOME".into(), p.clone()), ("USERPROFILE".into(), p)],
        "copilot" => vec![("HOME".into(), p.clone()), ("USERPROFILE".into(), p.clone()), ("XDG_CONFIG_HOME".into(), p)],
        _ => vec![],
    }
}

/// The program to start. Antigravity installs outside PATH on Windows.
pub fn resolve_cli(a: &Agent) -> String {
    let cli = if a.cli_path.trim().is_empty() { info(&a.provider).default_cli.to_string() } else { a.cli_path.trim().to_string() };
    if a.provider == "antigravity" && cli == "agy" && IS_WIN {
        if let Ok(l) = std::env::var("LOCALAPPDATA") {
            let p = Path::new(&l).join("agy").join("bin").join("agy.exe");
            if p.exists() {
                return p.to_string_lossy().into();
            }
        }
    }
    cli
}

pub struct BuildOpts<'a> {
    pub resume: Option<&'a str>,
    pub effort: &'a str,
    pub images: &'a [String],
    pub github: bool,
    pub prompt_file: Option<&'a str>,
    /// Drift's standing rules. Claude gets them as part of its system prompt (cached, and
    /// read as instructions rather than as part of the user's message).
    pub system: Option<&'a str>,
    /// Gemini: a policy file that lets it run the usual dev commands on its own.
    pub policy_file: Option<&'a str>,
}

/// Commands an agent may run on its own in the default (Edits) mode: read, build, test,
/// package and git tools. Shared by the Gemini policy.
pub const DEV_COMMANDS: [&str; 52] = [
    "ls", "cat", "head", "tail", "wc", "grep", "rg", "find", "tree", "pwd", "which", "echo", "diff", "git", "gh", "npm", "npx", "pnpm", "yarn", "bun", "bunx", "node", "deno", "tsc",
    "python", "python3", "py", "pip", "pip3", "uv", "pytest", "cargo", "rustc", "go", "make", "cmake", "dotnet", "gradle", "./gradlew", "mvn", "flutter", "dart", "swift", "xcodebuild",
    "expo", "eslint", "prettier", "ruff", "black", "mkdir", "touch", "cp",
];
const READ_COMMANDS: [&str; 18] = ["ls", "cat", "head", "tail", "wc", "grep", "rg", "find", "tree", "pwd", "which", "diff", "git status", "git log", "git diff", "git show", "gh pr view", "gh issue view"];

/// The Gemini policy for one approval mode: dev commands and web tools allowed in auto_edit,
/// read-only ones in default (Safe). Headless Gemini refuses anything a rule does not allow.
pub fn gemini_policy(approval: &str) -> String {
    let list = |xs: &[&str]| xs.iter().map(|c| format!("\"{c}\"")).collect::<Vec<_>>().join(", ");
    let (cmds, mode) = if approval == "safe" { (list(&READ_COMMANDS), "default") } else { (list(&DEV_COMMANDS), "autoEdit") };
    format!(
        "# Written by Drift for each run.\n[[rule]]\ntoolName = \"run_shell_command\"\ncommandPrefix = [{cmds}]\ndecision = \"allow\"\npriority = 500\nmodes = [\"{mode}\"]\n\n[[rule]]\ntoolName = [\"google_web_search\", \"web_fetch\"]\ndecision = \"allow\"\npriority = 500\nmodes = [\"{mode}\"]\n"
    )
}

/// What Claude may run on its own in the default (auto edit) mode. In print mode a command
/// that is not allowed is refused outright, so without this list Claude could edit files but
/// never build, test or look around, which is the biggest gap to the Claude Code app.
pub const CLAUDE_AUTO_TOOLS: &str = "WebSearch,WebFetch,Bash(ls:*),Bash(cat:*),Bash(head:*),Bash(tail:*),Bash(wc:*),Bash(grep:*),Bash(rg:*),Bash(find:*),Bash(tree:*),Bash(pwd),Bash(which:*),Bash(echo:*),Bash(diff:*),Bash(git:*),Bash(gh:*),Bash(npm:*),Bash(npx:*),Bash(pnpm:*),Bash(yarn:*),Bash(bun:*),Bash(bunx:*),Bash(node:*),Bash(deno:*),Bash(tsc:*),Bash(python:*),Bash(python3:*),Bash(py:*),Bash(pip:*),Bash(pip3:*),Bash(uv:*),Bash(pytest:*),Bash(cargo:*),Bash(rustc:*),Bash(go:*),Bash(make:*),Bash(cmake:*),Bash(dotnet:*),Bash(gradle:*),Bash(./gradlew:*),Bash(mvn:*),Bash(flutter:*),Bash(dart:*),Bash(swift:*),Bash(xcodebuild:*),Bash(expo:*),Bash(eslint:*),Bash(prettier:*),Bash(ruff:*),Bash(black:*),Bash(mkdir:*),Bash(touch:*),Bash(cp:*),Bash(mv:*)";
const CLAUDE_SAFE_TOOLS: &str = "WebSearch,WebFetch,Bash(ls:*),Bash(cat:*),Bash(head:*),Bash(tail:*),Bash(wc:*),Bash(grep:*),Bash(rg:*),Bash(find:*),Bash(tree:*),Bash(pwd),Bash(git status:*),Bash(git log:*),Bash(git diff:*),Bash(git show:*),Bash(gh pr view:*),Bash(gh issue view:*)";

/// Args go straight to the program (no shell), so they need no extra quotes.
fn win_q(s: &str) -> String {
    s.to_string()
}

pub fn build_args(a: &Agent, o: &BuildOpts) -> Vec<String> {
    let mut args: Vec<String> = Vec::new();
    let push = |args: &mut Vec<String>, xs: &[&str]| args.extend(xs.iter().map(|s| s.to_string()));
    let effort_ok = |e: &str, list: &[&str]| !e.is_empty() && list.contains(&e);
    match a.provider.as_str() {
        "claude" => {
            let mode = match a.approval.as_str() { "safe" => "default", "full" => "bypassPermissions", _ => "acceptEdits" };
            push(&mut args, &["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", mode]);
            if a.approval != "full" {
                args.push("--allowedTools".into());
                args.push(win_q(if a.approval == "safe" { CLAUDE_SAFE_TOOLS } else { CLAUDE_AUTO_TOOLS }));
            }
            if let Some(sys) = o.system.filter(|s| !s.is_empty()) {
                args.push("--append-system-prompt".into());
                args.push(sys.into());
            }
            if !a.model.is_empty() { args.push("--model".into()); args.push(a.model.clone()); }
            if effort_ok(o.effort, &["low", "medium", "high", "xhigh", "max"]) { args.push("--effort".into()); args.push(o.effort.into()); }
            if let Some(r) = o.resume { args.push("--resume".into()); args.push(r.into()); }
        }
        "codex" => {
            // `exec resume <id>` keeps Codex's own memory of the chat, like the Codex app.
            push(&mut args, &["exec"]);
            if o.resume.is_some() { args.push("resume".into()); }
            push(&mut args, &["--json", "--skip-git-repo-check"]);
            // The sandbox goes through -c: `exec resume` has no --sandbox flag, and newer
            // Codex dropped --full-auto (it now fails with "unexpected argument").
            match a.approval.as_str() {
                "safe" => push(&mut args, &["-c", "sandbox_mode=\"read-only\""]),
                "full" => push(&mut args, &["--dangerously-bypass-approvals-and-sandbox"]),
                _ => {
                    push(&mut args, &["-c", "sandbox_mode=\"workspace-write\"", "-c", "approval_policy=\"never\""]);
                    if o.github { push(&mut args, &["-c", "sandbox_workspace_write.network_access=true"]); }
                }
            }
            // Drift's rules as developer instructions: read as instructions, not as the user's words.
            if let Some(sys) = o.system.filter(|s| !s.is_empty()) {
                args.push("-c".into());
                args.push(format!("developer_instructions={}", serde_json::to_string(sys).unwrap_or_default()));
            }
            if !a.model.is_empty() { args.push("-m".into()); args.push(a.model.clone()); }
            if effort_ok(o.effort, &["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]) {
                args.push("-c".into());
                args.push(format!("model_reasoning_effort=\"{}\"", o.effort));
            }
            // --image=<file>: the short form takes many values and would swallow what follows.
            for img in o.images { args.push(format!("--image={img}")); }
            if let Some(r) = o.resume { args.push(r.into()); }
            args.push("-".into());
        }
        "antigravity" => {
            push(&mut args, &["--input-format", "stream-json", "--output-format", "stream-json"]);
            if a.approval == "full" { args.push("--dangerously-skip-permissions".into()); }
            else { args.push("--mode".into()); args.push(if a.approval == "safe" { "plan" } else { "accept-edits" }.into()); }
            if !a.model.is_empty() { args.push("--model".into()); args.push(a.model.clone()); }
            if let Some(r) = o.resume { args.push("--conversation".into()); args.push(r.into()); }
        }
        "gemini" => {
            if !a.plain_output { push(&mut args, &["--output-format", "stream-json"]); }
            let mode = match a.approval.as_str() { "safe" => "default", "full" => "yolo", _ => "auto_edit" };
            push(&mut args, &["--approval-mode", mode]);
            if let Some(p) = o.policy_file.filter(|_| a.approval != "full") { args.push("--policy".into()); args.push(p.into()); }
            if !a.model.is_empty() { args.push("-m".into()); args.push(a.model.clone()); }
        }
        "copilot" => {
            let ask = format!("Your full instructions are in the file {}. Read that file first, then do what it says.", o.prompt_file.unwrap_or(""));
            args.push("-p".into());
            args.push(win_q(&ask));
            match a.approval.as_str() {
                "full" => args.push("--allow-all-tools".into()),
                "auto_edit" => {
                    push(&mut args, &["--allow-tool", "write"]);
                    if o.github {
                        args.push("--allow-tool".into()); args.push(win_q("shell(git)"));
                        args.push("--allow-tool".into()); args.push(win_q("shell(gh)"));
                    }
                }
                _ => {}
            }
            if !a.model.is_empty() { args.push("--model".into()); args.push(a.model.clone()); }
            if effort_ok(o.effort, &["none", "minimal", "low", "medium", "high", "xhigh", "max"]) { args.push("--reasoning-effort".into()); args.push(o.effort.into()); }
        }
        _ => args.extend(a.extra_args.split_whitespace().map(String::from)),
    }
    args
}

pub fn stdin_payload(provider: &str, prompt: &str) -> String {
    if provider == "antigravity" {
        let mut s = json!({ "event": "user", "message": { "content": prompt } }).to_string();
        s.push('\n');
        s
    } else {
        prompt.to_string()
    }
}

// ---------- tool details ----------
const DETAIL_KEYS: [&str; 20] = ["filepath", "path", "absolutepath", "targetfile", "notebookpath", "file", "filename", "directorypath", "searchpath",
    "pattern", "query", "searchquery", "url", "command", "commandline", "description", "title", "prompt", "action", "name"];
const FILE_KEYS: [&str; 7] = ["filepath", "path", "absolutepath", "targetfile", "notebookpath", "file", "filename"];

fn flat_keys(input: &Map<String, Value>) -> HashMap<String, &Value> {
    input.iter().map(|(k, v)| (k.to_lowercase().replace(['_', '-'], ""), v)).collect()
}

/// The one value that says what a tool call was about (a file, a search, a link), never raw JSON.
pub fn tool_detail(input: &Value) -> String {
    match input {
        Value::Null => String::new(),
        Value::Object(o) => {
            let m = flat_keys(o);
            for k in DETAIL_KEYS {
                if let Some(Value::String(s)) = m.get(k) {
                    if !s.trim().is_empty() { return short(s, 160); }
                }
            }
            for v in o.values() {
                if let Value::String(s) = v {
                    if !s.trim().is_empty() && s.len() < 200 { return short(s, 160); }
                }
            }
            String::new()
        }
        Value::String(s) => short(s, 160),
        v => short(&v.to_string(), 160),
    }
}

pub fn touched_from(input: &Value) -> Vec<String> {
    let Value::Object(o) = input else { return vec![] };
    let m = flat_keys(o);
    let mut out: Vec<String> = Vec::new();
    for k in FILE_KEYS {
        if let Some(Value::String(s)) = m.get(k) {
            if !out.contains(s) { out.push(s.clone()); }
        }
    }
    out
}

fn s(v: &Value, k: &str) -> String {
    match v.get(k) { Some(Value::String(s)) => s.clone(), Some(Value::Number(n)) => n.to_string(), _ => String::new() }
}
fn n(v: &Value, k: &str) -> i64 {
    v.get(k).and_then(|x| x.as_i64().or_else(|| x.as_f64().map(|f| f as i64))).unwrap_or(0)
}

pub fn agy_name(n: &str) -> String {
    let l = n.to_lowercase();
    let m = match l.as_str() {
        "read_file" | "view_file" | "view_code_item" | "view_file_outline" => "Read",
        "edit_file" | "replace_file_content" | "multi_replace_file_content" => "Edit",
        "write_to_file" | "create_file" => "Write",
        "list_dir" | "list_directory" => "List",
        "find_by_name" | "grep_search" | "codebase_search" => "Search",
        "search_web" => "WebSearch",
        "read_url_content" => "WebFetch",
        "manage_task" | "task_boundary" => "Plan",
        _ => "",
    };
    if !m.is_empty() { return m.into(); }
    let t = if n.is_empty() { "tool".to_string() } else { n.replace('_', " ") };
    let mut c = t.chars();
    match c.next() { Some(f) => f.to_uppercase().collect::<String>() + c.as_str(), None => t }
}

/// One stdout line (already parsed as JSON) to events.
pub fn parse_line(provider: &str, o: &Value) -> Vec<Ev> {
    let mut ev = Vec::new();
    if !o.is_object() { return ev; }
    let typ = s(o, "type");
    match provider {
        "claude" => match typ.as_str() {
            "system" if s(o, "subtype") == "init" => ev.push(Ev::Session { id: s(o, "session_id"), model: s(o, "model") }),
            // Word-by-word text while Claude writes (--include-partial-messages).
            "stream_event" => {
                if o.pointer("/event/delta/type").and_then(|x| x.as_str()) == Some("text_delta") {
                    let t = o.pointer("/event/delta/text").and_then(|x| x.as_str()).unwrap_or("");
                    if !t.is_empty() { ev.push(Ev::Live(t.into())); }
                }
            }
            "assistant" => {
                for c in o.pointer("/message/content").and_then(|c| c.as_array()).into_iter().flatten() {
                    match s(c, "type").as_str() {
                        "text" => { let t = s(c, "text"); if !t.is_empty() { ev.push(Ev::Text { text: t, delta: false }); } }
                        "thinking" => { let t = s(c, "thinking"); if !t.is_empty() { ev.push(Ev::Thinking(t)); } }
                        "tool_use" => {
                            let name = s(c, "name");
                            let input = c.get("input").cloned().unwrap_or(Value::Null);
                            if name == "Bash" || name == "PowerShell" {
                                ev.push(Ev::Command { id: s(c, "id"), command: s(&input, "command") });
                            } else {
                                ev.push(Ev::Tool { id: s(c, "id"), name, detail: tool_detail(&input), touched: touched_from(&input) });
                            }
                        }
                        _ => {}
                    }
                }
            }
            "user" => {
                for c in o.pointer("/message/content").and_then(|c| c.as_array()).into_iter().flatten() {
                    if s(c, "type") == "tool_result" {
                        let text = match c.get("content") {
                            Some(Value::Array(a)) => a.iter().map(|x| s(x, "text")).collect::<Vec<_>>().join("\n"),
                            Some(Value::String(t)) => t.clone(),
                            _ => String::new(),
                        };
                        ev.push(Ev::Output { id: s(c, "tool_use_id"), text, is_error: c.get("is_error").and_then(|b| b.as_bool()).unwrap_or(false) });
                    }
                }
            }
            "rate_limit_event" => ev.push(Ev::Limit(o.get("rate_limit_info").cloned().unwrap_or_else(|| o.clone()))),
            "result" => {
                let u = o.get("usage").cloned().unwrap_or(Value::Null);
                let is_err = o.get("is_error").and_then(|b| b.as_bool()).unwrap_or(false);
                let input = n(&u, "input_tokens") + n(&u, "cache_creation_input_tokens") + n(&u, "cache_read_input_tokens");
                let err = if is_err { let r = s(o, "result"); short(if r.is_empty() { &typ } else { &r }, 400) } else { String::new() };
                ev.push(Ev::Done {
                    session: s(o, "session_id"), is_error: is_err, error_text: err,
                    usage: Some((input, n(&u, "output_tokens"), n(&u, "cache_read_input_tokens"))),
                    cost: o.get("total_cost_usd").and_then(|x| x.as_f64()).unwrap_or(0.0),
                });
            }
            _ => {}
        },
        "codex" => {
            match typ.as_str() {
                "thread.started" => { ev.push(Ev::Session { id: s(o, "thread_id"), model: String::new() }); return ev; }
                "item.started" | "item.updated" | "item.completed" => {
                    let it = o.get("item").cloned().unwrap_or(Value::Null);
                    let done = typ == "item.completed";
                    let t = { let a = s(&it, "type"); if a.is_empty() { s(&it, "item_type") } else { a } };
                    let id = s(&it, "id");
                    match t.as_str() {
                        "agent_message" if done => ev.push(Ev::Text { text: s(&it, "text"), delta: false }),
                        "reasoning" if done => ev.push(Ev::Thinking(s(&it, "text"))),
                        "command_execution" => {
                            if typ == "item.started" || done { ev.push(Ev::Command { id: id.clone(), command: s(&it, "command") }); }
                            if done {
                                let code = it.get("exit_code").and_then(|x| x.as_i64());
                                ev.push(Ev::Output { id, text: s(&it, "aggregated_output"), is_error: matches!(code, Some(c) if c != 0) });
                            }
                        }
                        "file_change" if done => {
                            let paths: Vec<String> = it.get("changes").and_then(|c| c.as_array()).into_iter().flatten().map(|c| s(c, "path")).collect();
                            ev.push(Ev::Tool { id, name: "Edit".into(), detail: short(&paths.join(", "), 160), touched: paths });
                        }
                        "mcp_tool_call" if done => {
                            let srv = { let x = s(&it, "server"); if x.is_empty() { "mcp".into() } else { x } };
                            ev.push(Ev::Tool { id, name: format!("{srv}.{}", s(&it, "tool")), detail: String::new(), touched: vec![] });
                        }
                        "web_search" if done => ev.push(Ev::Tool { id, name: "WebSearch".into(), detail: short(&s(&it, "query"), 160), touched: vec![] }),
                        "todo_list" if done => {
                            let items: Vec<String> = it.get("items").and_then(|c| c.as_array()).into_iter().flatten().map(|x| s(x, "text")).collect();
                            ev.push(Ev::Tool { id, name: "Plan".into(), detail: short(&items.join(" · "), 160), touched: vec![] });
                        }
                        "error" if done => ev.push(Ev::Error({ let m = s(&it, "message"); if m.is_empty() { "error".into() } else { m } })),
                        _ => {}
                    }
                    return ev;
                }
                "turn.completed" => {
                    let u = o.get("usage").cloned().unwrap_or(Value::Null);
                    ev.push(Ev::Done { session: String::new(), is_error: false, error_text: String::new(),
                        usage: Some((n(&u, "input_tokens"), n(&u, "output_tokens"), n(&u, "cached_input_tokens"))), cost: 0.0 });
                    return ev;
                }
                "turn.failed" => {
                    let m = o.pointer("/error/message").and_then(|x| x.as_str()).unwrap_or("turn failed");
                    ev.push(Ev::Done { session: String::new(), is_error: true, error_text: short(m, 400), usage: Some((0, 0, 0)), cost: 0.0 });
                    return ev;
                }
                "error" => { ev.push(Ev::Error({ let m = s(o, "message"); if m.is_empty() { "error".into() } else { m } })); return ev; }
                _ => {}
            }
            // Older event format: { id, msg: { type, ... } }
            if let Some(m) = o.get("msg").filter(|m| m.is_object()) {
                match s(m, "type").as_str() {
                    "agent_message" => ev.push(Ev::Text { text: s(m, "message"), delta: false }),
                    "agent_reasoning" => ev.push(Ev::Thinking(s(m, "text"))),
                    "exec_command_begin" => {
                        let cmd = match m.get("command") { Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(" "), Some(Value::String(x)) => x.clone(), _ => String::new() };
                        ev.push(Ev::Command { id: s(m, "call_id"), command: cmd });
                    }
                    "exec_command_end" => {
                        let mut t = s(m, "aggregated_output");
                        if t.is_empty() { t = s(m, "stdout"); }
                        if t.is_empty() { t = s(m, "stderr"); }
                        ev.push(Ev::Output { id: s(m, "call_id"), text: t, is_error: n(m, "exit_code") != 0 });
                    }
                    "token_count" => {
                        if let Some(u) = m.pointer("/info/last_token_usage") {
                            ev.push(Ev::Usage { input: n(u, "input_tokens"), output: n(u, "output_tokens"), cached: 0 });
                        }
                    }
                    "error" => ev.push(Ev::Error(s(m, "message"))),
                    _ => {}
                }
            }
        }
        "antigravity" => {
            let event = s(o, "event");
            if event == "init" {
                ev.push(Ev::Session { id: s(o, "conversation_id"), model: o.pointer("/init/model").and_then(|x| x.as_str()).unwrap_or("").into() });
            } else if event == "step_update" {
                let st = o.get("step_update").cloned().unwrap_or(Value::Null);
                if st.get("subagent_info").is_some_and(|x| !x.is_null()) { return ev; }
                let id = format!("agy-{}", s(&st, "step_index"));
                match s(&st, "step_type").as_str() {
                    "agent_response" => {
                        let th = s(&st, "thinking_delta");
                        if !th.is_empty() { ev.push(Ev::Thinking(th)); }
                        let tx = s(&st, "text_delta");
                        if !tx.is_empty() { ev.push(Ev::Text { text: tx, delta: true }); }
                    }
                    "tool" => {
                        let t = st.get("tool_info").cloned().unwrap_or(Value::Null);
                        let raw = { let a = s(&t, "name"); if a.is_empty() { s(&st, "tool_name") } else { a } };
                        let name = agy_name(&raw);
                        let p = t.get("parameters").cloned().unwrap_or(Value::Null);
                        let is_cmd = Regex::new(r"(?i)command|shell|terminal|bash|exec").unwrap().is_match(&name);
                        let cmd = ["command", "CommandLine", "commandLine", "cmd"].iter().map(|k| s(&p, k)).find(|x| !x.is_empty());
                        match (is_cmd, cmd) {
                            (true, Some(c)) => ev.push(Ev::Command { id: id.clone(), command: c }),
                            _ => ev.push(Ev::Tool { id: id.clone(), name, detail: tool_detail(&p), touched: touched_from(&p) }),
                        }
                        let has_err = t.get("error").is_some_and(|x| !x.is_null());
                        if s(&st, "state") == "DONE" && (t.get("output").is_some_and(|x| !x.is_null()) || has_err) {
                            let out = match t.get("output") { Some(Value::String(x)) => x.clone(), Some(Value::Null) | None => t.pointer("/error/message").and_then(|x| x.as_str()).unwrap_or("").into(), Some(x) => x.to_string() };
                            ev.push(Ev::Output { id, text: out, is_error: has_err });
                        }
                    }
                    _ => {}
                }
            } else if event == "result" {
                let r = o.get("result").cloned().unwrap_or(Value::Null);
                let u = r.get("usage").cloned().unwrap_or(Value::Null);
                let status = s(&r, "status");
                let bad = !status.is_empty() && status != "SUCCESS";
                let err = r.pointer("/error/message").and_then(|x| x.as_str()).map(String::from).unwrap_or_else(|| s(&r, "error"));
                ev.push(Ev::Done {
                    session: s(&r, "conversation_id"), is_error: bad,
                    error_text: if bad { if err.is_empty() { format!("Antigravity ended with status {status}") } else { err } } else { String::new() },
                    usage: Some((n(&u, "input_tokens"), n(&u, "output_tokens") + n(&u, "thinking_tokens"), 0)), cost: 0.0,
                });
            } else if event == "error" || o.get("error").is_some_and(|x| !x.is_null()) {
                let m = o.pointer("/error/message").and_then(|x| x.as_str()).map(String::from).unwrap_or_else(|| { let m = s(o, "message"); if m.is_empty() { s(o, "error") } else { m } });
                ev.push(Ev::Error(m));
            }
        }
        "gemini" => match typ.as_str() {
            "init" => ev.push(Ev::Session { id: s(o, "session_id"), model: s(o, "model") }),
            "message" => {
                let c = s(o, "content");
                if s(o, "role") == "assistant" && !c.is_empty() {
                    ev.push(Ev::Text { text: c, delta: o.get("delta").and_then(|x| x.as_bool()).unwrap_or(false) });
                }
            }
            "tool_use" => {
                let p = o.get("parameters").cloned().unwrap_or(Value::Null);
                if s(o, "tool_name") == "run_shell_command" { ev.push(Ev::Command { id: s(o, "tool_id"), command: s(&p, "command") }); }
                else { ev.push(Ev::Tool { id: s(o, "tool_id"), name: s(o, "tool_name"), detail: tool_detail(&p), touched: touched_from(&p) }); }
            }
            "tool_result" => {
                let mut t = s(o, "output");
                if t.is_empty() { t = o.pointer("/error/message").and_then(|x| x.as_str()).unwrap_or("").into(); }
                ev.push(Ev::Output { id: s(o, "tool_id"), text: t, is_error: s(o, "status") == "error" });
            }
            "error" => ev.push(Ev::Error(s(o, "message"))),
            "result" => {
                let st = o.get("stats").cloned().unwrap_or(Value::Null);
                let bad = s(o, "status") == "error";
                let i = { let a = n(&st, "input_tokens"); if a == 0 { n(&st, "input") } else { a } };
                let out = { let a = n(&st, "output_tokens"); if a == 0 { n(&st, "output") } else { a } };
                ev.push(Ev::Done { session: String::new(), is_error: bad,
                    error_text: if bad { short(o.pointer("/error/message").and_then(|x| x.as_str()).unwrap_or("error"), 400) } else { String::new() },
                    usage: Some((i, out, 0)), cost: 0.0 });
            }
            _ => {}
        },
        _ => {}
    }
    ev
}

static NOISE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)256-color|YOLO mode is enabled|Ripgrep is not available|Loaded cached credentials|DeprecationWarning|ExperimentalWarning|--trace-deprecation|^\s*at .+\(.+:\d+:\d+\)$").unwrap()
});

pub fn clean_output(text: &str) -> String {
    text.lines().filter(|l| !l.trim().is_empty() && !NOISE_RE.is_match(l)).collect::<Vec<_>>().join("\n").trim().to_string()
}

/// Known CLI failures in plain words. None when unknown.
pub fn friendly_error(text: &str) -> Option<String> {
    static GEM: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)no longer supported for Gemini Code Assist|migrate to the Antigravity").unwrap());
    static AUTH: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)authentication required|not (signed|logged) in|please (log|sign) ?in|run .*/login|invalid api key|unauthorized").unwrap());
    if GEM.is_match(text) {
        return Some("Google ended Gemini CLI for personal Google plans. Add this Google account as an Antigravity account instead (Settings → Accounts → Add). Gemini CLI still works with a paid Gemini API key.".into());
    }
    if AUTH.is_match(text) {
        return Some("This account is not signed in. Open Settings → Accounts and choose Sign in.".into());
    }
    None
}

/// A chat's name from its first message: plain words, no markdown, not a "You are…" opener.
pub fn title_from(text: &str) -> String {
    static FENCE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)```.*?```").unwrap());
    static LINK: Lazy<Regex> = Lazy::new(|| Regex::new(r"!?\[([^\]]*)\]\([^)]*\)").unwrap());
    static MARK: Lazy<Regex> = Lazy::new(|| Regex::new(r"[*_`#>~|]+").unwrap());
    static WS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
    static LEAD: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^(you are|you're|act as|as an? |hi\b|hey\b|hello\b|please\b|i want you)").unwrap());
    let t = FENCE.replace_all(text, " ");
    let t = LINK.replace_all(&t, "$1");
    let t = MARK.replace_all(&t, "");
    let plain = WS.replace_all(&t, " ").trim().to_string();
    let mut parts: Vec<String> = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = plain.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        cur.push(*c);
        if matches!(c, '.' | '!' | '?') && chars.get(i + 1).is_some_and(|n| n.is_whitespace()) {
            parts.push(cur.trim().to_string());
            cur.clear();
        }
    }
    if !cur.trim().is_empty() { parts.push(cur.trim().to_string()); }
    let pick = parts.iter().find(|x| !LEAD.is_match(x)).or(parts.first()).cloned().unwrap_or_else(|| if plain.is_empty() { "New chat".into() } else { plain.clone() });
    let one = pick.trim_end_matches(['.', '!', '?']).to_string();
    if one.chars().count() <= 48 { return one; }
    let cut: String = one.chars().take(48).collect();
    let at = cut.rfind(' ').filter(|&i| i > 24).unwrap_or(cut.len());
    format!("{}…", &cut[..at])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn titles() {
        assert_eq!(title_from("You are a senior dev. Build me a todo app!"), "Build me a todo app");
        assert_eq!(title_from("hello there"), "hello there");
    }
    #[test]
    fn claude_result() {
        let v: Value = serde_json::from_str(r#"{"type":"result","session_id":"s1","usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":3}}"#).unwrap();
        match &parse_line("claude", &v)[0] { Ev::Done { usage: Some((i, o, c)), .. } => assert_eq!((*i, *o, *c), (13, 5, 3)), _ => panic!() }
    }
    #[test]
    fn claude_live_text() {
        let v: Value = serde_json::from_str(r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}}"#).unwrap();
        match &parse_line("claude", &v)[..] { [Ev::Live(t)] => assert_eq!(t, "Hel"), _ => panic!() }
        let th: Value = serde_json::from_str(r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"x"}}}"#).unwrap();
        assert!(parse_line("claude", &th).is_empty());
    }
}

#[cfg(test)]
mod arg_tests {
    use super::*;
    use crate::config::Agent;

    fn agent(p: &str, approval: &str) -> Agent {
        Agent { provider: p.into(), approval: approval.into(), ..Default::default() }
    }

    #[test]
    fn codex_resume_and_rules() {
        let imgs = vec!["/x/a.png".to_string()];
        let o = BuildOpts { resume: Some("th-1"), effort: "high", images: &imgs, github: false, prompt_file: None, system: Some("Rule \"one\"\nline two"), policy_file: None };
        let a = build_args(&agent("codex", "auto_edit"), &o);
        assert_eq!(&a[..2], &["exec", "resume"]);
        assert!(!a.iter().any(|x| x == "--full-auto"));
        assert!(a.contains(&"sandbox_mode=\"workspace-write\"".to_string()));
        assert!(a.contains(&"developer_instructions=\"Rule \\\"one\\\"\\nline two\"".to_string()));
        assert!(a.contains(&"--image=/x/a.png".to_string()));
        assert_eq!(&a[a.len() - 2..], &["th-1", "-"]);
        if std::env::var("DRIFT_PRINT_ARGS").is_ok() {
            let fresh = build_args(&agent("codex", "auto_edit"), &BuildOpts { resume: None, ..o });
            println!("CODEX_ARGS {}", serde_json::to_string(&fresh).unwrap());
            println!("CODEX_RESUME_ARGS {}", serde_json::to_string(&a).unwrap());
            let g = build_args(&agent("gemini", "auto_edit"), &BuildOpts { resume: None, effort: "", images: &[], github: false, prompt_file: None, system: None, policy_file: Some("/tmp/p.toml") });
            println!("GEMINI_ARGS {}", serde_json::to_string(&g).unwrap());
            println!("GEMINI_POLICY {}", serde_json::to_string(&gemini_policy("auto_edit")).unwrap());
        }
    }

    #[test]
    fn gemini_policy_modes() {
        let p = gemini_policy("auto_edit");
        assert!(p.contains("\"npm\"") && p.contains("modes = [\"autoEdit\"]") && p.contains("web_fetch"));
        let s = gemini_policy("safe");
        assert!(s.contains("\"git status\"") && !s.contains("\"npm\"") && s.contains("modes = [\"default\"]"));
    }
}
