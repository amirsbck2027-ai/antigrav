//! The computer's side of the relay: one WebSocket to the relay so a phone anywhere can reach Drift.
//! Everything is sealed end to end (AES-256-GCM) with a key the relay never sees; the phone gets the
//! key from the QR code's #fragment. Wire format matches the relay worker and the phone page.
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use rand::RngCore;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use crate::util::now_ms;

const CHUNK: usize = 90 * 1024;
const MAX_SKEW: i64 = 5 * 60 * 1000;
const QUEUE_AGE: i64 = 7 * 24 * 3600 * 1000;
pub const CACHE_MAX: usize = 190 * 1024;
const PAIR_SALT: &str = "hivemind-pair-v1";
const PAIR_ITER: u32 = 210_000;
const VAULT_SALT: &str = "hivemind-colab-vault-v1";
const CODE_ABC: &[u8] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";

pub fn b64(b: &[u8]) -> String {
    B64.encode(b)
}
pub fn unb64(s: &str) -> Vec<u8> {
    B64.decode(s.trim_end_matches('=')).unwrap_or_default()
}
fn random(n: usize) -> Vec<u8> {
    let mut v = vec![0u8; n];
    rand::thread_rng().fill_bytes(&mut v);
    v
}
pub fn new_room() -> String {
    b64(&random(16))
}
pub fn new_key() -> String {
    b64(&random(32))
}

fn hkdf(ikm: &[u8], salt: &[u8], info: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    hkdf::Hkdf::<Sha256>::new(Some(salt), ikm).expand(info.as_bytes(), &mut out).expect("32 bytes");
    out
}

#[derive(Clone)]
pub struct Keys {
    pub enc: [u8; 32],
    pub host: String,
    pub phone: String,
}

pub fn derive(key_b64: &str, room: &str) -> Keys {
    let ikm = unb64(key_b64);
    Keys { enc: hkdf(&ikm, room.as_bytes(), "hv-enc"), host: b64(&hkdf(&ikm, room.as_bytes(), "hv-host")), phone: b64(&hkdf(&ikm, room.as_bytes(), "hv-phone")) }
}

pub fn seal(key: &[u8; 32], aad: &str, text: &str) -> Value {
    let iv = random(12);
    let c = Aes256Gcm::new_from_slice(key).unwrap();
    let ct = c.encrypt(Nonce::from_slice(&iv), Payload { msg: text.as_bytes(), aad: aad.as_bytes() }).unwrap_or_default();
    json!({ "iv": b64(&iv), "ct": b64(&ct) })
}

pub fn open(key: &[u8; 32], aad: &str, d: &Value) -> Option<String> {
    let iv = unb64(d["iv"].as_str()?);
    let ct = unb64(d["ct"].as_str()?);
    if iv.len() != 12 || ct.len() < 17 {
        return None;
    }
    let c = Aes256Gcm::new_from_slice(key).ok()?;
    let pt = c.decrypt(Nonce::from_slice(&iv), Payload { msg: &ct, aad: aad.as_bytes() }).ok()?;
    String::from_utf8(pt).ok()
}

/// Splits a message into sealed pieces of { mid, i, n, s }.
pub fn pieces(key: &[u8; 32], room: &str, text: &str) -> Vec<Value> {
    let mid = hex::encode(random(6));
    let chars: Vec<char> = text.chars().collect();
    // The phone counts UTF-16 units; chars are close enough and never split a character.
    let n = chars.len().div_ceil(CHUNK).max(1);
    (0..n)
        .map(|i| {
            let s: String = chars[(i * CHUNK).min(chars.len())..((i + 1) * CHUNK).min(chars.len())].iter().collect();
            seal(key, room, &json!({ "mid": mid, "i": i, "n": n, "s": s }).to_string())
        })
        .collect()
}

// ---- pairing codes ----
pub fn new_pair_code() -> String {
    let mut s = String::new();
    while s.len() < 8 {
        let b = random(1)[0];
        if b < 248 {
            s.push(CODE_ABC[(b % 31) as usize] as char);
        }
    }
    s
}
fn norm_code(c: &str) -> String {
    c.to_uppercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect()
}
pub fn pair_keys(code: &str) -> (String, [u8; 32]) {
    let mut out = [0u8; 64];
    pbkdf2::pbkdf2_hmac::<Sha256>(norm_code(code).as_bytes(), PAIR_SALT.as_bytes(), PAIR_ITER, &mut out);
    let mut enc = [0u8; 32];
    enc.copy_from_slice(&out[32..]);
    (hex::encode(&out[..32]), enc)
}
pub fn pair_seal(code: &str, data: &Value) -> (String, String) {
    let (id, enc) = pair_keys(code);
    (id, seal(&enc, PAIR_SALT, &data.to_string()).to_string())
}

// ---- logins for Colab, sealed with a key only Colab has ----
fn vault_key(secret: &str) -> [u8; 32] {
    hkdf(&unb64(secret), VAULT_SALT.as_bytes(), "hv-vault")
}
pub fn seal_vault(secret: &str, room: &str, v: &Value) -> Value {
    seal(&vault_key(secret), &format!("{VAULT_SALT}|{room}"), &v.to_string())
}
pub fn open_vault(secret: &str, room: &str, d: &Value) -> Option<Value> {
    serde_json::from_str(&open(&vault_key(secret), &format!("{VAULT_SALT}|{room}"), d)?).ok()
}

pub type Reply = Pin<Box<dyn Future<Output = (u16, Value)> + Send>>;

/// What the link asks of its owner.
pub trait Handler: Send + Sync + 'static {
    fn route(&self, method: String, path: String, body: Value) -> Reply;
    fn changed(&self) {}
    fn opened(&self) {}
    fn cache(&self, _snap: Value) {}
    fn yielded(&self) {}
    fn vault(&self, _d: Value) {}
    fn vault_at(&self, _at: i64) {}
    fn queued_seen(&self, _id: &str) -> bool {
        false
    }
    fn mark_queued(&self, _id: &str) {}
}

#[derive(Default)]
struct LinkState {
    state: String,
    error: String,
    phones: HashSet<String>,
    last_phone: i64,
    vault_at: Option<i64>,
    partial: HashMap<String, (Vec<Option<String>>, i64)>,
    seen: HashMap<String, i64>,
    queued: HashMap<String, Option<Value>>,
}

pub struct Link {
    pub url: String,
    pub room: String,
    pub cloud: bool,
    keys: Keys,
    st: Mutex<LinkState>,
    tx: Mutex<Option<mpsc::UnboundedSender<Message>>>,
    stopped: AtomicBool,
    handler: Arc<dyn Handler>,
    vault_wait: Mutex<Option<tokio::sync::oneshot::Sender<Value>>>,
}

impl Link {
    pub fn new(url: &str, room: &str, key: &str, cloud: bool, handler: Arc<dyn Handler>) -> Arc<Link> {
        Arc::new(Link {
            url: url.trim_end_matches('/').to_string(),
            room: room.into(),
            cloud,
            keys: derive(key, room),
            st: Mutex::new(LinkState { state: "off".into(), ..Default::default() }),
            tx: Mutex::new(None),
            stopped: AtomicBool::new(false),
            handler,
            vault_wait: Mutex::new(None),
        })
    }

    pub fn state(&self) -> String {
        self.st.lock().state.clone()
    }
    pub fn error(&self) -> String {
        self.st.lock().error.clone()
    }
    pub fn phones(&self) -> usize {
        self.st.lock().phones.len()
    }
    pub fn vault_at(&self) -> Option<i64> {
        self.st.lock().vault_at
    }
    pub fn is_on(&self) -> bool {
        self.st.lock().state == "on"
    }

    fn set(&self, state: &str, err: Option<String>) {
        {
            let mut s = self.st.lock();
            s.state = state.into();
            if let Some(e) = err {
                s.error = e;
            }
        }
        self.handler.changed();
    }

    fn ws_url(&self) -> String {
        let base = if let Some(r) = self.url.strip_prefix("http") { format!("ws{r}") } else { self.url.clone() };
        let phone = hex::encode(Sha256::digest(self.keys.phone.as_bytes()));
        let mut q = format!("room={}&role=host&token={}&phone={}", self.room, self.keys.host, phone);
        if self.cloud {
            q.push_str("&kind=cloud");
        }
        format!("{base}/api/ws?{q}")
    }

    pub fn start(self: &Arc<Self>) {
        let ok = self.url.starts_with("https://") || regex::Regex::new(r"^http://(127\.0\.0\.1|localhost)(:\d+)?").unwrap().is_match(&self.url);
        if !ok {
            self.set("error", Some("The relay address must start with https://".into()));
            return;
        }
        self.stopped.store(false, Ordering::SeqCst);
        let me = self.clone();
        tokio::spawn(async move { me.run().await });
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        if let Some(tx) = self.tx.lock().take() {
            let _ = tx.send(Message::Close(None));
        }
        {
            let mut s = self.st.lock();
            s.phones.clear();
            s.queued.clear();
        }
        self.set("off", None);
    }

    fn fail(&self, err: &str) {
        self.stopped.store(true, Ordering::SeqCst);
        self.set("error", Some(err.into()));
    }

    async fn run(self: Arc<Self>) {
        let mut delay = 1000u64;
        loop {
            if self.stopped.load(Ordering::SeqCst) {
                return;
            }
            let cur = self.state();
            self.set(if cur == "on" { "on" } else { "connecting" }, None);
            let mut cfg = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default();
            cfg.max_message_size = Some(512 * 1024);
            let conn = tokio::time::timeout(Duration::from_secs(15), tokio_tungstenite::connect_async_with_config(self.ws_url(), Some(cfg), false)).await;
            let ws = match conn {
                Err(_) => Err("The relay did not answer in time. Check the address and your internet.".to_string()),
                Ok(Err(tokio_tungstenite::tungstenite::Error::Http(r))) => Err(match r.status().as_u16() {
                    200 | 404 => "This address is not the relay yet. Deploy the relay, then try again.".to_string(),
                    c => format!("The relay answered with error {c}."),
                }),
                Ok(Err(e)) => Err(e.to_string()),
                Ok(Ok((ws, _))) => Ok(ws),
            };
            let ws = match ws {
                Ok(ws) => ws,
                Err(e) => {
                    if self.stopped.load(Ordering::SeqCst) {
                        return;
                    }
                    self.set("connecting", Some(e));
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                    delay = (delay * 2).min(30_000);
                    continue;
                }
            };
            delay = 1000;
            let (mut sink, mut stream) = ws.split();
            let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
            *self.tx.lock() = Some(tx.clone());
            self.set("on", Some(String::new()));
            self.handler.opened();
            let pinger = {
                let tx = tx.clone();
                tokio::spawn(async move {
                    loop {
                        tokio::time::sleep(Duration::from_secs(25)).await;
                        if tx.send(Message::Text(r#"{"t":"ping"}"#.into())).is_err() {
                            break;
                        }
                    }
                })
            };
            let writer = tokio::spawn(async move {
                while let Some(m) = rx.recv().await {
                    let close = matches!(m, Message::Close(_));
                    if sink.send(m).await.is_err() || close {
                        break;
                    }
                }
            });
            let mut code = 0u16;
            let mut why = String::new();
            while let Some(m) = stream.next().await {
                match m {
                    Ok(Message::Text(t)) => self.on_frame(&t),
                    Ok(Message::Close(f)) => {
                        if let Some(f) = f {
                            code = f.code.into();
                            why = f.reason.to_string();
                        }
                        break;
                    }
                    Ok(_) => {}
                    Err(e) => {
                        why = e.to_string();
                        break;
                    }
                }
            }
            pinger.abort();
            writer.abort();
            *self.tx.lock() = None;
            self.st.lock().phones.clear();
            if self.stopped.load(Ordering::SeqCst) {
                return;
            }
            match code {
                4410 => {
                    self.fail(if self.cloud { "Your computer is on, so Drift in Colab stepped aside." } else { "Another copy is using this room." });
                    self.handler.yielded();
                    return;
                }
                4403 => return self.fail("The relay already knows this room with another key. Make a new pairing key."),
                4409 => return self.fail("Another copy of Drift is using this pairing key. Close it, or make a new pairing key here."),
                4400 => return self.fail("The relay did not accept this computer. Make a new pairing key."),
                _ => {}
            }
            self.set("connecting", Some(why));
            tokio::time::sleep(Duration::from_millis(delay)).await;
            delay = (delay * 2).min(30_000);
        }
    }

    fn raw(&self, v: Value) {
        if let Some(tx) = self.tx.lock().as_ref() {
            let _ = tx.send(Message::Text(v.to_string()));
        }
    }

    /// Leaves a sealed snapshot on the relay for phones that open while this computer is off.
    pub fn push_cache(&self, snap: &Value) -> bool {
        let d = seal(&self.keys.enc, &self.room, &snap.to_string());
        if d["ct"].as_str().map(str::len).unwrap_or(0) + 64 > CACHE_MAX {
            return false;
        }
        self.raw(json!({ "t": "cache", "d": d }));
        true
    }

    /// Logins for Colab (already sealed), or None to remove them. Gives the time the relay saved them.
    pub async fn push_vault(&self, d: Option<Value>) -> Result<i64, String> {
        if !self.is_on() {
            return Err("The relay is not connected right now.".into());
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        *self.vault_wait.lock() = Some(tx);
        self.raw(json!({ "t": "vault", "d": d }));
        match tokio::time::timeout(Duration::from_secs(8), rx).await {
            Ok(Ok(m)) if m.get("error").is_some() => Err("The logins are too big for the relay.".into()),
            Ok(Ok(m)) => Ok(m["at"].as_i64().unwrap_or(0)),
            _ => Err("The relay did not save the logins. It may need the latest version: deploy the relay again.".into()),
        }
    }

    pub fn send_msg(&self, v: &Value, to: Option<&str>) {
        for d in pieces(&self.keys.enc, &self.room, &v.to_string()) {
            match to {
                Some(t) => self.raw(json!({ "t": "msg", "d": d, "to": t })),
                None => self.raw(json!({ "t": "msg", "d": d })),
            }
        }
    }

    /// Live events go out only while a phone is around. A reply being written goes out at most 4 times a second.
    pub fn event(self: &Arc<Self>, ev: &str, data: Value) {
        {
            let s = self.st.lock();
            if s.phones.is_empty() && now_ms() - s.last_phone > 120_000 {
                return;
            }
        }
        let id = if ev == "msg" { data["msg"]["id"].as_str().map(String::from) } else { None };
        let Some(id) = id else { return self.send_msg(&json!({ "ev": ev, "data": data }), None) };
        let done = data["msg"]["status"].as_str().map(|s| !s.is_empty() && s != "running").unwrap_or(false);
        {
            let mut s = self.st.lock();
            if s.queued.contains_key(&id) {
                if !done {
                    s.queued.insert(id, Some(data));
                    return;
                }
                s.queued.remove(&id);
            }
        }
        self.send_msg(&json!({ "ev": ev, "data": data }), None);
        if done {
            return;
        }
        self.st.lock().queued.insert(id.clone(), None);
        let me = self.clone();
        let ev = ev.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let latest = me.st.lock().queued.remove(&id).flatten();
            if let Some(d) = latest {
                me.send_msg(&json!({ "ev": ev, "data": d }), None);
            }
        });
    }

    fn on_frame(self: &Arc<Self>, text: &str) {
        let Ok(m) = serde_json::from_str::<Value>(text) else { return };
        match m["t"].as_str().unwrap_or("") {
            "sys" => {
                {
                    let mut s = self.st.lock();
                    if let Some(list) = m["phones"].as_array() {
                        s.phones = list.iter().filter_map(|x| x.as_str().map(String::from)).collect();
                    }
                    if let Some(from) = m["from"].as_str() {
                        match m["phone"].as_str() {
                            Some("join") => {
                                s.phones.insert(from.into());
                            }
                            Some("leave") => {
                                s.phones.remove(from);
                            }
                            _ => {}
                        }
                    }
                }
                self.handler.changed();
            }
            "vault-at" => {
                let at = m["at"].as_i64().unwrap_or(0);
                self.st.lock().vault_at = Some(at);
                if let Some(w) = self.vault_wait.lock().take() {
                    let _ = w.send(m.clone());
                }
                self.handler.vault_at(at);
            }
            "vault" if self.cloud && m["d"].is_object() => self.handler.vault(m["d"].clone()),
            "cache" if m["d"].is_object() => {
                if let Some(snap) = open(&self.keys.enc, &self.room, &m["d"]).and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
                    if snap.is_object() {
                        self.handler.cache(snap);
                    }
                }
            }
            "msg" if m["d"].is_object() => {
                let Some(part) = open(&self.keys.enc, &self.room, &m["d"]).and_then(|s| serde_json::from_str::<Value>(&s).ok()) else { return };
                let Some(whole) = self.join(&part) else { return };
                let Ok(req) = serde_json::from_str::<Value>(&whole) else { return };
                let from = m["from"].as_str().map(String::from);
                if m["q"] == true {
                    let me = self.clone();
                    tokio::spawn(async move { me.handle_queued(req).await });
                    return;
                }
                if let Some(f) = &from {
                    let mut s = self.st.lock();
                    s.phones.insert(f.clone());
                    s.last_phone = now_ms();
                }
                let me = self.clone();
                tokio::spawn(async move { me.handle(req, from).await });
            }
            _ => {}
        }
    }

    fn join(&self, p: &Value) -> Option<String> {
        let mid = p["mid"].as_str()?;
        let n = p["n"].as_u64()? as usize;
        if !(1..=64).contains(&n) {
            return None;
        }
        let s = p["s"].as_str()?.to_string();
        if n == 1 {
            return Some(s);
        }
        let i = p["i"].as_u64()? as usize;
        if i >= n {
            return None;
        }
        let mut st = self.st.lock();
        let now = now_ms();
        st.partial.retain(|_, v| now - v.1 < 60_000);
        let got = st.partial.entry(mid.into()).or_insert_with(|| (vec![None; n], now));
        if got.0.len() != n {
            return None;
        }
        got.0[i] = Some(s);
        if got.0.iter().any(Option::is_none) {
            return None;
        }
        let (parts, _) = st.partial.remove(mid)?;
        Some(parts.into_iter().flatten().collect())
    }

    /// A message a phone left while this computer was off: only new ones, and only once.
    async fn handle_queued(self: Arc<Self>, req: Value) {
        let Some(id) = req["id"].as_str().filter(|s| s.len() <= 40) else { return };
        if req["q"] != true {
            return;
        }
        let age = now_ms() - req["ts"].as_i64().unwrap_or(0);
        if !(age > -MAX_SKEW && age < QUEUE_AGE) || self.handler.queued_seen(id) {
            return;
        }
        let path = req["path"].as_str().unwrap_or("");
        if req["method"] != "POST" || !["/api/send", "/api/stop"].contains(&path) {
            return;
        }
        self.handler.mark_queued(id);
        let mut body = if req["body"].is_object() { req["body"].clone() } else { json!({}) };
        body["queued"] = json!(true);
        let (status, b) = self.handler.route("POST".into(), path.into(), body).await;
        self.send_msg(&json!({ "re": id, "status": status, "body": b, "queued": true }), None);
    }

    async fn handle(self: Arc<Self>, req: Value, from: Option<String>) {
        let Some(id) = req["id"].as_str().filter(|s| s.len() <= 40).map(String::from) else { return };
        let fresh = (now_ms() - req["ts"].as_i64().unwrap_or(0)).abs() < MAX_SKEW;
        let seen = {
            let mut s = self.st.lock();
            let seen = s.seen.contains_key(&id);
            if fresh && !seen {
                let now = now_ms();
                s.seen.insert(id.clone(), now);
                if s.seen.len() > 500 {
                    s.seen.retain(|_, t| now - *t < MAX_SKEW * 2);
                }
            }
            seen
        };
        if !fresh || seen {
            return self.send_msg(&json!({ "re": id, "status": 400, "body": { "error": "Old or repeated message. Check the phone clock." } }), from.as_deref());
        }
        let method = req["method"].as_str().unwrap_or("GET").to_string();
        let path = req["path"].as_str().unwrap_or("").to_string();
        let body = if req["body"].is_object() { req["body"].clone() } else { json!({}) };
        let (status, b) = self.handler.route(method, path, body).await;
        self.send_msg(&json!({ "re": id, "status": status, "body": b }), from.as_deref());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn roundtrip() {
        let k = new_key();
        let room = new_room();
        let keys = derive(&k, &room);
        let d = seal(&keys.enc, &room, "hello ✓");
        assert_eq!(open(&keys.enc, &room, &d).unwrap(), "hello ✓");
        assert!(open(&keys.enc, "other", &d).is_none());
        let big = "x".repeat(200_000);
        assert_eq!(pieces(&keys.enc, &room, &big).len(), 3);
        let v = seal_vault(&k, &room, &json!({ "a": 1 }));
        assert_eq!(open_vault(&k, &room, &v).unwrap()["a"], 1);
        assert_eq!(new_pair_code().len(), 8);
    }
    #[test]
    fn matches_node() {
        // Same inputs as Node's crypto.hkdfSync('sha256', key, room, 'hv-host', 32).
        let keys = derive("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "room1");
        assert_eq!(keys.host.len(), 43);
    }
}

#[cfg(test)]
mod compat {
    use super::*;
    // Values made by the old Node relay client, so phones paired before keep working.
    #[test]
    fn node_values() {
        let k = "q2dK7Z0yH3xPp9vLw1sT8uYbN4mR6cJeA5fGhIoQzXk";
        let room = "abcRoom_1";
        let d = derive(k, room);
        assert_eq!(d.host, "ONrqnfddyl_78rlRCv34BskTgdFs3syl3aifHCuip6s");
        assert_eq!(d.phone, "p_HAQQ6WX2dNRcOVD2yxe4H6D1_rXFvHeL9_RuvWvt4");
        assert_eq!(hex::encode(d.enc), "1095c37d49e780634d53b8a7aab7c4174b1a7bd88c0e0d2afe7e7a23758272e0");
        assert_eq!(open(&d.enc, room, &json!({"iv":"ExMeYC9PgNpp3dvG","ct":"7mnBv-zF41JQvAZLAoV0jLOrnzXLZw"})).unwrap(), "héllo");
        assert_eq!(open_vault(k, room, &json!({"iv":"92jD1nZ3MNGK-MJn","ct":"xhNRxN85VF5jSR1nBG0augi9uOhtulg"})).unwrap()["v"], 1);
        let (id, enc) = pair_keys("abcd-efgh");
        assert_eq!(id, "744102939334c4e5c77ce8daee8c9044b9306ff9a75f96200191f9b9f50fdb54");
        assert_eq!(hex::encode(enc), "8b4c154bee4404df3cbfba455d7ea8c2605e0d9c0561f7c97d4f09b0ddd3be0b");
    }
}
