//! Terminals you open inside a chat. Each keeps its own folder and runs one command at a time.
//! `cd` is handled here since every command is its own process. Dev-server links in the output
//! (Expo Go, local web addresses) are lifted into the chat for the phone and iPhone viewer.
use crate::hub::{kill_tree, Hub};
use crate::links::{find_expo, find_web_preview};
use crate::util::{command, home, IS_WIN};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::AsyncReadExt;

const MAX_OUT: usize = 4_000_000;

#[derive(Default)]
struct Shell {
    cwd: PathBuf,
    pid: Option<u32>,
    running: bool,
    thread_id: String,
    tail: String,
    expo: String,
    preview: String,
}

pub struct Shells {
    map: Mutex<HashMap<String, Shell>>,
    hub: Arc<Hub>,
}

impl Shells {
    pub fn new(hub: Arc<Hub>) -> Arc<Shells> {
        Arc::new(Shells { map: Mutex::new(HashMap::new()), hub })
    }

    fn emit(&self, ch: &str, v: Value) {
        self.hub.send_ev(ch, v)
    }

    pub fn run(self: &Arc<Self>, id: &str, cwd: &str, line: &str, thread_id: &str) -> Value {
        if id.is_empty() {
            return json!({ "error": "No terminal." });
        }
        let line = line.trim().to_string();
        let mut map = self.map.lock();
        let s = map.entry(id.to_string()).or_insert_with(|| Shell {
            cwd: if !cwd.is_empty() && std::path::Path::new(cwd).exists() { PathBuf::from(cwd) } else { home() },
            ..Default::default()
        });
        if !thread_id.is_empty() {
            s.thread_id = thread_id.into();
        }
        let cur = s.cwd.to_string_lossy().to_string();
        if line.is_empty() {
            return json!({ "ok": true, "cwd": cur });
        }
        if s.running {
            return json!({ "error": "Still running. Stop it first." });
        }
        // cd without chaining is handled here.
        if (line == "cd" || line.starts_with("cd ")) && !line.contains(['&', '|', ';']) {
            let to = line[2..].trim().trim_matches(['"', '\'']).to_string();
            let next = if to.is_empty() || to == "~" {
                home()
            } else if let Some(rest) = to.strip_prefix("~/").or_else(|| to.strip_prefix("~\\")) {
                home().join(rest)
            } else {
                s.cwd.join(&to)
            };
            if next.is_dir() {
                s.cwd = next.canonicalize().unwrap_or(next);
                let c = s.cwd.to_string_lossy().to_string();
                self.emit("push:termExit", json!({ "id": id, "code": 0, "cwd": c }));
                return json!({ "ok": true, "cwd": c });
            }
            self.emit("push:termOut", json!({ "id": id, "data": format!("cd: no such folder: {to}\n"), "err": true }));
            self.emit("push:termExit", json!({ "id": id, "code": 1, "cwd": cur }));
            return json!({ "ok": true, "cwd": cur });
        }
        let mut cmd = if IS_WIN {
            let mut c = command(&std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".into()));
            c.arg("/S").arg("/C").arg(&line);
            c
        } else {
            let mut c = command(&std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()));
            c.arg("-c").arg(&line);
            c
        };
        cmd.current_dir(&s.cwd).env("FORCE_COLOR", "0").env("NO_COLOR", "1").env("TERM", "dumb").env("CI", "1").env("BROWSER", "none")
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(unix)]
        cmd.process_group(0);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                self.emit("push:termOut", json!({ "id": id, "data": format!("{e}\n"), "err": true }));
                self.emit("push:termExit", json!({ "id": id, "code": 1, "cwd": cur }));
                return json!({ "ok": true, "cwd": cur });
            }
        };
        s.pid = child.id();
        s.running = true;
        drop(map);
        let me = self.clone();
        let id2 = id.to_string();
        tokio::spawn(async move {
            let out = child.stdout.take().unwrap();
            let err = child.stderr.take().unwrap();
            let sent = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let pump = |mut r: Box<dyn tokio::io::AsyncRead + Unpin + Send>, is_err: bool| {
                let me = me.clone();
                let id = id2.clone();
                let sent = sent.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    loop {
                        match r.read(&mut buf).await {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                if sent.fetch_add(n, std::sync::atomic::Ordering::Relaxed) > MAX_OUT {
                                    continue;
                                }
                                let data = String::from_utf8_lossy(&buf[..n]).to_string();
                                me.saw(&id, &data);
                                me.emit("push:termOut", json!({ "id": id, "data": data, "err": is_err }));
                            }
                        }
                    }
                })
            };
            let a = pump(Box::new(out), false);
            let b = pump(Box::new(err), true);
            let code = child.wait().await.ok().and_then(|s| s.code()).unwrap_or(-1);
            let _ = a.await;
            let _ = b.await;
            me.ended(&id2, code);
        });
        json!({ "ok": true, "cwd": cur, "running": true })
    }

    /// Watches output for an Expo Go link or a local web address.
    fn saw(&self, id: &str, data: &str) {
        let (thread, expo, preview) = {
            let mut map = self.map.lock();
            let Some(s) = map.get_mut(id) else { return };
            s.tail.push_str(data);
            if s.tail.len() > 800 {
                let cut = s.tail.ceil_char_boundary(s.tail.len() - 800);
                s.tail = s.tail[cut..].to_string();
            }
            let mut e = None;
            let mut p = None;
            if let Some(u) = find_expo(&s.tail) {
                if u != s.expo {
                    s.expo = u.clone();
                    e = Some(u);
                }
            }
            if let Some(u) = find_web_preview(&s.tail) {
                if u != s.preview {
                    s.preview = u.clone();
                    p = Some(u);
                }
            }
            (s.thread_id.clone(), e, p)
        };
        if thread.is_empty() {
            return;
        }
        if let Some(u) = expo {
            self.hub.set_expo(&thread, &u, "Terminal");
        }
        if let Some(u) = preview {
            self.hub.set_preview(&thread, &u, "Terminal");
        }
    }

    fn ended(&self, id: &str, code: i32) {
        let (cwd, thread, expo, preview) = {
            let mut map = self.map.lock();
            let Some(s) = map.get_mut(id) else { return };
            s.running = false;
            s.pid = None;
            s.tail.clear();
            (s.cwd.to_string_lossy().to_string(), s.thread_id.clone(), std::mem::take(&mut s.expo), std::mem::take(&mut s.preview))
        };
        self.emit("push:termExit", json!({ "id": id, "code": code, "cwd": cwd }));
        // The server stopped: its links stop working too.
        if !thread.is_empty() {
            let st = self.hub.st.lock();
            let t = st.threads.iter().find(|t| t.id == thread);
            let clear_e = !expo.is_empty() && t.is_some_and(|t| t.expo["url"].as_str() == Some(&expo));
            let clear_p = !preview.is_empty() && t.is_some_and(|t| t.preview["url"].as_str() == Some(&preview));
            drop(st);
            if clear_e {
                self.hub.set_expo(&thread, "", "");
            }
            if clear_p {
                self.hub.set_preview(&thread, "", "");
            }
        }
    }

    pub fn kill(&self, id: &str) -> Value {
        if let Some(s) = self.map.lock().get(id) {
            if s.running {
                kill_tree(s.pid);
            }
        }
        json!({ "ok": true })
    }

    pub fn close(&self, id: &str) -> Value {
        self.kill(id);
        self.map.lock().remove(id);
        json!({ "ok": true })
    }

    pub fn stop_all(&self) {
        for s in self.map.lock().values() {
            if s.running {
                kill_tree(s.pid);
            }
        }
    }
}
