//! GitHub through the official GitHub CLI (gh) and git. Sign-in stays inside gh.
//! Drift only asks gh for the token when it starts an agent, keeps it in memory, never on disk.
//! Every value goes in as its own argument (no shell), so names and messages cannot run commands.
use crate::util::{command, now_ms, IS_WIN};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub struct Out {
    pub ok: bool,
    pub missing: bool,
    pub out: String,
    pub err: String,
}

pub async fn run(cmd: &str, args: &[&str], cwd: Option<&Path>, secs: u64) -> Out {
    let mut c = command(cmd);
    c.args(args).stdin(std::process::Stdio::null()).kill_on_drop(true).env("GH_PROMPT_DISABLED", "1").env("GIT_TERMINAL_PROMPT", "0");
    if let Some(d) = cwd {
        c.current_dir(d);
    }
    match tokio::time::timeout(Duration::from_secs(secs), c.output()).await {
        Ok(Ok(o)) => Out { ok: o.status.success(), missing: false, out: String::from_utf8_lossy(&o.stdout).trim().to_string(), err: String::from_utf8_lossy(&o.stderr).trim().to_string() },
        Ok(Err(e)) => Out { ok: false, missing: e.kind() == std::io::ErrorKind::NotFound, out: String::new(), err: e.to_string() },
        Err(_) => Out { ok: false, missing: false, out: String::new(), err: "Timed out.".into() },
    }
}

/// gh on Windows installs to Program Files and is not always on PATH for desktop apps.
pub fn gh_path() -> String {
    if IS_WIN {
        for base in [std::env::var("ProgramFiles").ok(), std::env::var("ProgramFiles(x86)").ok(), std::env::var("LOCALAPPDATA").ok().map(|l| format!("{l}\\Programs"))].into_iter().flatten() {
            let p = PathBuf::from(base).join("GitHub CLI").join("gh.exe");
            if p.exists() {
                return p.to_string_lossy().into();
            }
        }
    }
    "gh".into()
}

fn first_err(o: &Out, fallback: &str) -> String {
    let s = if o.err.is_empty() { &o.out } else { &o.err };
    s.lines().map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or(fallback).to_string()
}

fn url_in(s: &str) -> String {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"https://github\.com/\S+").unwrap());
    RE.find(s).map(|m| m.as_str().to_string()).unwrap_or_default()
}

pub struct GitHub {
    pub gh: String,
    pub state: Mutex<Value>,
    token: Mutex<(String, i64)>,
}

impl GitHub {
    pub fn new() -> GitHub {
        GitHub { gh: gh_path(), state: Mutex::new(json!({ "installed": null, "signedIn": false, "login": "", "name": "", "checkedAt": 0 })), token: Mutex::new((String::new(), 0)) }
    }

    pub async fn status(&self, force: bool) -> Value {
        {
            let s = self.state.lock();
            if !force && now_ms() - s["checkedAt"].as_i64().unwrap_or(0) < 60_000 {
                return s.clone();
            }
        }
        let v = run(&self.gh, &["--version"], None, 20).await;
        if !v.ok {
            let s = json!({ "installed": false, "signedIn": false, "login": "", "name": "", "checkedAt": now_ms(),
                "error": if v.missing { "GitHub CLI (gh) is not installed.".to_string() } else { v.err.lines().next().unwrap_or("").to_string() } });
            *self.state.lock() = s.clone();
            return s;
        }
        let u = run(&self.gh, &["api", "user", "--jq", "{login: .login, name: .name}"], None, 20).await;
        let j: Value = if u.ok { serde_json::from_str(&u.out).unwrap_or(Value::Null) } else { Value::Null };
        let login = j["login"].as_str().unwrap_or("").to_string();
        static AUTH: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)auth login|not logged|no oauth token|authentication").unwrap());
        static VER: Lazy<Regex> = Lazy::new(|| Regex::new(r"\d+\.\d+\.\d+").unwrap());
        let s = json!({
            "installed": true, "version": VER.find(&v.out).map(|m| m.as_str()).unwrap_or(""),
            "signedIn": !login.is_empty(), "login": login, "name": j["name"].as_str().unwrap_or(""), "checkedAt": now_ms(),
            "error": if !login.is_empty() || AUTH.is_match(&u.err) { String::new() } else { u.err.lines().next().unwrap_or("").to_string() },
        });
        if login.is_empty() {
            *self.token.lock() = (String::new(), 0);
        }
        *self.state.lock() = s.clone();
        s
    }

    /// Token for agents, cached for 10 minutes.
    pub async fn token(&self) -> String {
        {
            let t = self.token.lock();
            if !t.0.is_empty() && now_ms() - t.1 < 600_000 {
                return t.0.clone();
            }
        }
        let r = run(&self.gh, &["auth", "token"], None, 20).await;
        let v = if r.ok { r.out.lines().next().unwrap_or("").trim().to_string() } else { String::new() };
        *self.token.lock() = (v.clone(), now_ms());
        v
    }

    pub async fn setup_git(&self) -> Result<Value, String> {
        let r = run(&self.gh, &["auth", "setup-git"], None, 30).await;
        if !r.ok {
            return Err(first_err(&r, "gh auth setup-git failed."));
        }
        Ok(json!({ "ok": true }))
    }

    pub async fn logout(&self) -> Result<Value, String> {
        let s = self.status(true).await;
        let Some(login) = s["login"].as_str().filter(|l| !l.is_empty()).map(String::from) else { return Ok(json!({ "ok": true })) };
        let r = run(&self.gh, &["auth", "logout", "--hostname", "github.com", "--user", &login], None, 30).await;
        *self.token.lock() = (String::new(), 0);
        self.status(true).await;
        if !r.ok {
            return Err(first_err(&r, "Sign out failed."));
        }
        Ok(json!({ "ok": true }))
    }

    pub async fn repos(&self) -> Result<Value, String> {
        let r = run(&self.gh, &["repo", "list", "--limit", "100", "--json", "nameWithOwner,description,isPrivate,updatedAt,url,defaultBranchRef"], None, 40).await;
        if !r.ok {
            return Err(first_err(&r, "Could not list repositories."));
        }
        let list: Vec<Value> = serde_json::from_str(&r.out).unwrap_or_default();
        Ok(Value::Array(list.iter().map(|x| json!({
            "name": x["nameWithOwner"], "desc": x["description"].as_str().unwrap_or(""), "private": x["isPrivate"].as_bool().unwrap_or(false),
            "updated": x["updatedAt"].as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp_millis()).unwrap_or(0),
            "url": x["url"], "branch": x["defaultBranchRef"]["name"].as_str().unwrap_or(""),
        })).collect()))
    }

    pub async fn clone(&self, name: &str, parent: &str) -> Result<Value, String> {
        static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[\w.-]+/[\w.-]+$").unwrap());
        if !RE.is_match(name) {
            return Err("Use owner/repo.".into());
        }
        let _ = std::fs::create_dir_all(parent);
        let dir = Path::new(parent).join(name.split('/').nth(1).unwrap_or(name));
        if dir.join(".git").exists() {
            return Ok(json!({ "dir": dir, "existed": true }));
        }
        let d = dir.to_string_lossy().to_string();
        let r = run(&self.gh, &["repo", "clone", name, &d], None, 600).await;
        if !r.ok {
            return Err(first_err(&r, "Clone failed."));
        }
        Ok(json!({ "dir": d }))
    }
}

// ---- git in a working folder ----
pub async fn git_info(cwd: &str) -> Value {
    let p = Path::new(cwd);
    if cwd.is_empty() || !p.exists() {
        return json!({ "repo": false });
    }
    let top = run("git", &["rev-parse", "--show-toplevel"], Some(p), 8).await;
    if !top.ok {
        return json!({ "repo": false, "noGit": top.missing });
    }
    let (br, st, rem, list) = tokio::join!(
        run("git", &["rev-parse", "--abbrev-ref", "HEAD"], Some(p), 8),
        run("git", &["status", "--porcelain"], Some(p), 8),
        run("git", &["remote", "get-url", "origin"], Some(p), 8),
        run("git", &["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads/"], Some(p), 8),
    );
    let remote = if rem.ok { rem.out.clone() } else { String::new() };
    static GH: Lazy<Regex> = Lazy::new(|| Regex::new(r"github\.com[/:]([\w.-]+/[\w.-]+?)(?:\.git)?$").unwrap());
    json!({
        "repo": true, "root": top.out, "branch": if br.ok { br.out } else { String::new() },
        "changed": if st.ok { st.out.lines().filter(|l| !l.is_empty()).count() } else { 0 },
        "remote": remote, "github": GH.captures(&remote).map(|c| c[1].to_string()).unwrap_or_default(),
        "branches": if list.ok { list.out.lines().filter(|l| !l.is_empty()).take(30).collect::<Vec<_>>() } else { vec![] },
    })
}

static REF_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[\w./@+-]{1,120}$").unwrap());
fn ref_ok(r: &str) -> bool {
    REF_RE.is_match(r) && !r.starts_with('-') && !r.contains("..")
}

pub async fn git_checkout(cwd: &str, branch: &str, create: bool) -> Result<Value, String> {
    if !ref_ok(branch) {
        return Err("That is not a valid branch name.".into());
    }
    let args: Vec<&str> = if create { vec!["checkout", "-b", branch] } else { vec!["checkout", branch] };
    let r = run("git", &args, Some(Path::new(cwd)), 30).await;
    if !r.ok {
        return Err(first_err(&r, "git checkout failed."));
    }
    Ok(git_info(cwd).await)
}

pub async fn git_init(cwd: &str) -> Result<Value, String> {
    let r = run("git", &["init"], Some(Path::new(cwd)), 30).await;
    if !r.ok {
        return Err(first_err(&r, "git init failed."));
    }
    Ok(git_info(cwd).await)
}

/// Straight-to-GitHub actions for one working folder.
pub struct Repo {
    gh: String,
    cwd: PathBuf,
}

fn ms(v: &Value) -> i64 {
    v.as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp_millis()).unwrap_or(0)
}

impl Repo {
    pub fn new(gh: &str, cwd: &str) -> Result<Repo, String> {
        if cwd.is_empty() || !Path::new(cwd).exists() {
            return Err("That folder does not exist.".into());
        }
        Ok(Repo { gh: gh.into(), cwd: cwd.into() })
    }
    async fn git(&self, args: &[&str], secs: u64) -> Out {
        run("git", args, Some(&self.cwd), secs).await
    }
    async fn ghr(&self, args: &[&str], secs: u64) -> Out {
        run(&self.gh, args, Some(&self.cwd), secs).await
    }
    fn json(o: &Out) -> Vec<Value> {
        serde_json::from_str(if o.out.is_empty() { "[]" } else { &o.out }).unwrap_or_default()
    }

    pub async fn changes(&self) -> Value {
        let (st, ab, last) = tokio::join!(
            self.git(&["status", "--porcelain=v1", "-uall"], 30),
            self.git(&["rev-list", "--left-right", "--count", "@{upstream}...HEAD"], 30),
            self.git(&["log", "-8", "--pretty=format:%h%x09%s%x09%an%x09%ct"], 30),
        );
        static LINE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*(\S{1,2})\s+(.+)$").unwrap());
        let files: Vec<Value> = if st.ok {
            st.out.lines().filter(|l| !l.is_empty()).take(400).map(|l| match LINE.captures(l) { Some(c) => json!({ "st": &c[1], "path": &c[2] }), None => json!({ "st": "?", "path": l }) }).collect()
        } else {
            vec![]
        };
        let (mut behind, mut ahead, mut up) = (0, 0, false);
        if ab.ok {
            let n: Vec<i64> = ab.out.split_whitespace().filter_map(|x| x.parse().ok()).collect();
            behind = *n.first().unwrap_or(&0);
            ahead = *n.get(1).unwrap_or(&0);
            up = true;
        }
        let commits: Vec<Value> = if last.ok {
            last.out.lines().filter(|l| !l.is_empty()).map(|l| {
                let p: Vec<&str> = l.split('\t').collect();
                json!({ "sha": p.first(), "msg": p.get(1), "who": p.get(2), "t": p.get(3).and_then(|t| t.parse::<i64>().ok()).unwrap_or(0) * 1000 })
            }).collect()
        } else {
            vec![]
        };
        json!({ "files": files, "ahead": ahead, "behind": behind, "upstream": up, "commits": commits })
    }

    /// Stage everything, commit, push. Never force.
    pub async fn commit_push(&self, message: &str, push: bool) -> Result<Value, String> {
        let msg: String = message.trim().chars().take(2000).collect();
        let st = self.git(&["status", "--porcelain"], 30).await;
        if st.ok && !st.out.trim().is_empty() {
            if msg.is_empty() {
                return Err("Write a commit message first.".into());
            }
            let r = self.git(&["add", "-A"], 60).await;
            if !r.ok {
                return Err(first_err(&r, "git add failed."));
            }
            let r = self.git(&["commit", "-m", &msg], 60).await;
            if !r.ok {
                return Err(first_err(&r, "git commit failed."));
            }
        }
        if !push {
            return Ok(json!({ "ok": true }));
        }
        let br = self.git(&["rev-parse", "--abbrev-ref", "HEAD"], 10).await;
        if br.out.is_empty() || br.out == "HEAD" {
            return Err("Not on a branch. Switch to a branch first.".into());
        }
        let r = self.git(&["push", "-u", "origin", &br.out], 180).await;
        if !r.ok {
            return Err(first_err(&r, "git push failed."));
        }
        Ok(json!({ "ok": true, "branch": br.out }))
    }

    pub async fn pull(&self) -> Result<Value, String> {
        let r = self.git(&["pull", "--ff-only"], 180).await;
        if !r.ok {
            return Err(first_err(&r, "git pull failed."));
        }
        Ok(json!({ "ok": true, "text": r.out.lines().last().unwrap_or("") }))
    }

    pub async fn publish(&self, name: &str, private: bool) -> Result<Value, String> {
        static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[\w.-]{1,100}$").unwrap());
        if !RE.is_match(name) {
            return Err("Use letters, numbers, dot, dash or underscore for the name.".into());
        }
        if !self.git(&["rev-parse", "HEAD"], 10).await.ok {
            self.git(&["add", "-A"], 60).await;
            let c = self.git(&["commit", "-m", "First commit"], 60).await;
            if !c.ok {
                return Err(first_err(&c, "Could not make the first commit."));
            }
        }
        let r = self.ghr(&["repo", "create", name, if private { "--private" } else { "--public" }, "--source", ".", "--remote", "origin", "--push"], 180).await;
        if !r.ok {
            return Err(first_err(&r, "Could not create the repository."));
        }
        Ok(json!({ "ok": true, "url": url_in(&r.out) }))
    }

    pub async fn prs(&self) -> Result<Value, String> {
        let r = self.ghr(&["pr", "list", "--state", "all", "--limit", "20", "--json", "number,title,headRefName,baseRefName,state,isDraft,url,author,updatedAt"], 30).await;
        if !r.ok {
            return Err(first_err(&r, "Could not list pull requests."));
        }
        Ok(Value::Array(Self::json(&r).iter().map(|p| json!({
            "n": p["number"], "title": p["title"], "head": p["headRefName"], "base": p["baseRefName"],
            "state": if p["isDraft"].as_bool() == Some(true) { json!("DRAFT") } else { p["state"].clone() }, "url": p["url"], "by": p["author"]["login"], "t": ms(&p["updatedAt"]),
        })).collect()))
    }

    pub async fn pr_create(&self, a: &Value) -> Result<Value, String> {
        let title = a["title"].as_str().unwrap_or("");
        let body = a["body"].as_str().unwrap_or("");
        let base = a["base"].as_str().unwrap_or("");
        let mut args: Vec<String> = vec!["pr".into(), "create".into()];
        if !title.is_empty() {
            args.extend(["--title".into(), title.chars().take(250).collect(), "--body".into(), body.chars().take(60000).collect()]);
        } else {
            args.push("--fill".into());
        }
        if !base.is_empty() {
            if !ref_ok(base) {
                return Err("Bad base branch.".into());
            }
            args.extend(["--base".into(), base.into()]);
        }
        if a["draft"].as_bool() == Some(true) {
            args.push("--draft".into());
        }
        let r = self.ghr(&args.iter().map(String::as_str).collect::<Vec<_>>(), 60).await;
        if !r.ok {
            return Err(first_err(&r, "Could not open the pull request."));
        }
        Ok(json!({ "ok": true, "url": url_in(&r.out) }))
    }

    pub async fn pr_merge(&self, n: i64, method: &str) -> Result<Value, String> {
        let m = match method { "merge" => "--merge", "rebase" => "--rebase", _ => "--squash" };
        let r = self.ghr(&["pr", "merge", &n.to_string(), m, "--delete-branch"], 60).await;
        if !r.ok {
            return Err(first_err(&r, "Could not merge."));
        }
        Ok(json!({ "ok": true }))
    }

    pub async fn issues(&self) -> Result<Value, String> {
        let r = self.ghr(&["issue", "list", "--state", "open", "--limit", "25", "--json", "number,title,labels,url,author,updatedAt,comments"], 30).await;
        if !r.ok {
            return Err(first_err(&r, "Could not list issues."));
        }
        Ok(Value::Array(Self::json(&r).iter().map(|i| json!({
            "n": i["number"], "title": i["title"], "labels": i["labels"].as_array().into_iter().flatten().take(4).map(|l| l["name"].clone()).collect::<Vec<_>>(),
            "url": i["url"], "by": i["author"]["login"], "t": ms(&i["updatedAt"]), "comments": i["comments"].as_array().map(|c| c.len()).unwrap_or(0),
        })).collect()))
    }

    pub async fn issue_create(&self, title: &str, body: &str) -> Result<Value, String> {
        if title.trim().is_empty() {
            return Err("Give the issue a title.".into());
        }
        let t: String = title.chars().take(250).collect();
        let b: String = body.chars().take(60000).collect();
        let r = self.ghr(&["issue", "create", "--title", &t, "--body", &b], 60).await;
        if !r.ok {
            return Err(first_err(&r, "Could not create the issue."));
        }
        Ok(json!({ "ok": true, "url": url_in(&r.out) }))
    }

    pub async fn releases(&self) -> Result<Value, String> {
        let (r, tags) = tokio::join!(
            self.ghr(&["release", "list", "--limit", "15", "--json", "tagName,name,isLatest,isDraft,isPrerelease,publishedAt,createdAt"], 30),
            self.git(&["tag", "--sort=-v:refname"], 30),
        );
        if !r.ok {
            return Err(first_err(&r, "Could not list releases."));
        }
        Ok(json!({
            "list": Self::json(&r).iter().map(|x| json!({ "tag": x["tagName"], "name": x["name"].as_str().filter(|s| !s.is_empty()).map(|s| json!(s)).unwrap_or(x["tagName"].clone()),
                "latest": x["isLatest"], "draft": x["isDraft"], "pre": x["isPrerelease"], "t": ms(if x["publishedAt"].is_string() { &x["publishedAt"] } else { &x["createdAt"] }) })).collect::<Vec<_>>(),
            "tags": if tags.ok { tags.out.lines().filter(|l| !l.is_empty()).take(30).collect::<Vec<_>>() } else { vec![] },
        }))
    }

    pub async fn release_create(&self, a: &Value) -> Result<Value, String> {
        let tag = a["tag"].as_str().unwrap_or("");
        if !ref_ok(tag) {
            return Err("Give a tag like v1.2.3.".into());
        }
        let mut args: Vec<String> = vec!["release".into(), "create".into(), tag.into(), "--title".into(), a["title"].as_str().filter(|s| !s.is_empty()).unwrap_or(tag).chars().take(250).collect()];
        let gen = a["generate"].as_bool() == Some(true);
        if gen {
            args.push("--generate-notes".into());
        }
        match a["notes"].as_str().filter(|s| !s.is_empty()) {
            Some(n) => args.extend(["--notes".into(), n.chars().take(100000).collect()]),
            None if !gen => args.extend(["--notes".into(), String::new()]),
            _ => {}
        }
        if a["draft"].as_bool() == Some(true) {
            args.push("--draft".into());
        }
        if a["prerelease"].as_bool() == Some(true) {
            args.push("--prerelease".into());
        }
        if let Some(t) = a["target"].as_str().filter(|s| !s.is_empty()) {
            if !ref_ok(t) {
                return Err("Bad target branch.".into());
            }
            args.extend(["--target".into(), t.into()]);
        }
        for f in a["files"].as_array().into_iter().flatten().take(20).filter_map(|f| f.as_str()) {
            if Path::new(f).exists() {
                args.push(f.into());
            }
        }
        let r = self.ghr(&args.iter().map(String::as_str).collect::<Vec<_>>(), 900).await;
        if !r.ok {
            return Err(first_err(&r, "Could not publish the release."));
        }
        Ok(json!({ "ok": true, "url": url_in(&r.out) }))
    }

    pub async fn workflows(&self) -> Result<Value, String> {
        let (w, runs) = tokio::join!(
            self.ghr(&["workflow", "list", "--all", "--json", "id,name,path,state"], 30),
            self.ghr(&["run", "list", "--limit", "20", "--json", "databaseId,displayTitle,status,conclusion,workflowName,headBranch,event,createdAt,updatedAt,url"], 30),
        );
        if !w.ok && !runs.ok {
            return Err(first_err(&w, "Could not read Actions."));
        }
        static MANUAL: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?m)^\s*workflow_dispatch\s*:|[\[,\s]workflow_dispatch[\],\s]|^\s*-\s*workflow_dispatch").unwrap());
        let flows: Vec<Value> = Self::json(&w).iter().map(|x| {
            let manual = std::fs::read_to_string(self.cwd.join(x["path"].as_str().unwrap_or(""))).ok().map(|t| MANUAL.is_match(&t));
            json!({ "id": x["id"], "name": x["name"], "path": x["path"], "on": x["state"] == "active", "manual": manual })
        }).collect();
        Ok(json!({
            "flows": flows,
            "runs": Self::json(&runs).iter().map(|x| json!({ "id": x["databaseId"], "title": x["displayTitle"], "status": x["status"], "result": x["conclusion"].as_str().unwrap_or(""),
                "flow": x["workflowName"], "branch": x["headBranch"], "event": x["event"], "t": ms(&x["createdAt"]), "upd": ms(&x["updatedAt"]), "url": x["url"] })).collect::<Vec<_>>(),
        }))
    }

    pub async fn workflow_run(&self, id: &str, r: &str) -> Result<Value, String> {
        let mut args = vec!["workflow", "run", id];
        if !r.is_empty() {
            if !ref_ok(r) {
                return Err("Bad branch.".into());
            }
            args.extend(["--ref", r]);
        }
        let o = self.ghr(&args, 60).await;
        if !o.ok {
            return Err(first_err(&o, "Could not start the workflow."));
        }
        Ok(json!({ "ok": true }))
    }

    pub async fn run_act(&self, id: i64, act: &str) -> Result<Value, String> {
        let n = id.to_string();
        let args: Vec<&str> = match act { "cancel" => vec!["run", "cancel", &n], "rerunFailed" => vec!["run", "rerun", &n, "--failed"], _ => vec!["run", "rerun", &n] };
        let r = self.ghr(&args, 60).await;
        if !r.ok {
            return Err(first_err(&r, "That did not work."));
        }
        Ok(json!({ "ok": true }))
    }

    /// Everything changed since the last commit as one unified patch, new files included.
    pub async fn diff(&self) -> Value {
        const CAP: usize = 600_000;
        let has_head = self.git(&["rev-parse", "--verify", "-q", "HEAD"], 10).await.ok;
        let (d, un) = tokio::join!(
            async { if has_head { self.git(&["diff", "HEAD", "--no-color", "--no-ext-diff", "-U3", "-M"], 30).await.out } else { String::new() } },
            self.git(&["ls-files", "--others", "--exclude-standard"], 30),
        );
        let mut patch = d;
        let mut cut = patch.len() > CAP;
        let mut extra: Vec<String> = Vec::new();
        if !has_head {
            let all = self.git(&["ls-files", "--cached"], 30).await;
            extra.extend(all.out.lines().filter(|l| !l.is_empty()).map(String::from));
        }
        extra.extend(un.out.lines().filter(|l| !l.is_empty()).map(String::from));
        for (i, f) in extra.iter().enumerate() {
            if patch.len() > CAP || i >= 60 {
                cut = true;
                break;
            }
            let p = self.cwd.join(f);
            let body = match std::fs::metadata(&p) {
                Ok(m) if m.len() <= 200_000 => std::fs::read(&p).ok().and_then(|b| String::from_utf8(b).ok()),
                _ => None,
            };
            patch.push_str(&format!("\ndiff --git a/{f} b/{f}\nnew file\n--- /dev/null\n+++ b/{f}\n"));
            match body {
                Some(t) => {
                    let lines: Vec<&str> = t.lines().collect();
                    patch.push_str(&format!("@@ -0,0 +1,{} @@\n", lines.len()));
                    for l in lines.iter().take(3000) {
                        patch.push('+');
                        patch.push_str(l);
                        patch.push('\n');
                    }
                }
                None => patch.push_str("Binary or large file\n"),
            }
        }
        if patch.len() > CAP {
            patch.truncate(patch.floor_char_boundary(CAP));
            cut = true;
        }
        json!({ "patch": patch, "truncated": cut, "at": now_ms() })
    }

    /// Undo the changes to one file: back to the last commit, or remove it if git never saw it.
    pub async fn revert(&self, path: &str) -> Result<Value, String> {
        if path.is_empty() || path.starts_with('-') || path.contains("..") {
            return Err("Bad file path.".into());
        }
        let un = self.git(&["ls-files", "--others", "--exclude-standard", "--", path], 10).await;
        if un.ok && un.out.lines().any(|l| l == path) {
            std::fs::remove_file(self.cwd.join(path)).map_err(|e| e.to_string())?;
            return Ok(json!({ "ok": true, "removed": true }));
        }
        let r = self.git(&["restore", "--source=HEAD", "--staged", "--worktree", "--", path], 30).await;
        if !r.ok {
            return Err(first_err(&r, "Could not undo that file."));
        }
        Ok(json!({ "ok": true }))
    }

    pub async fn run_log(&self, id: i64) -> Result<Value, String> {
        let n = id.to_string();
        let mut r = self.ghr(&["run", "view", &n, "--log-failed"], 90).await;
        if !r.ok || r.out.trim().is_empty() {
            r = self.ghr(&["run", "view", &n], 60).await;
        }
        if !r.ok {
            return Err(first_err(&r, "Could not read the log."));
        }
        let start = r.out.len().saturating_sub(60000);
        Ok(json!({ "text": &r.out[r.out.ceil_char_boundary(start)..] }))
    }
}
