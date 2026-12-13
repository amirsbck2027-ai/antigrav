//! Phone alerts through standard Web Push (RFC 8030, 8291, 8292). The phone page subscribes
//! once; when a chat finishes, Drift encrypts a short note to the phone's key and hands it to the
//! phone's own push service (Apple, Google or Mozilla). Nothing goes through a Drift server.
use crate::util::{data_dir, now_ms, read_json, write_json};
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use once_cell::sync::Lazy;
use p256::ecdsa::{signature::Signer, Signature, SigningKey};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::{PublicKey, SecretKey};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Serialize, Deserialize, Default, Clone)]
struct Store {
    #[serde(default)]
    subs: Vec<Sub>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Sub {
    endpoint: String,
    p256dh: String,
    auth: String,
    #[serde(default)]
    at: i64,
}

static STORE: Lazy<Mutex<Store>> = Lazy::new(|| Mutex::new(read_json(&file()).unwrap_or_default()));
const SECRET: &str = "webpush.vapid";

fn file() -> std::path::PathBuf {
    data_dir().join("push.json")
}

/// The VAPID key that signs every push. Made once, kept in the protected secrets file.
fn vapid_key() -> SecretKey {
    let hex_key = crate::secret::get(SECRET);
    if let Some(k) = hex::decode(hex_key.trim()).ok().and_then(|b| SecretKey::from_slice(&b).ok()) {
        return k;
    }
    let k = SecretKey::random(&mut rand::rngs::OsRng);
    crate::secret::set(SECRET, &hex::encode(k.to_bytes()));
    k
}

/// The public half, for the phone's `applicationServerKey`.
pub fn public_key() -> String {
    B64.encode(vapid_key().public_key().to_encoded_point(false).as_bytes())
}

pub fn count() -> usize {
    STORE.lock().subs.len()
}

pub fn subscribe(v: &Value) -> Result<Value, String> {
    let endpoint = v["endpoint"].as_str().unwrap_or("").trim().to_string();
    let p256dh = v["keys"]["p256dh"].as_str().unwrap_or("").to_string();
    let auth = v["keys"]["auth"].as_str().unwrap_or("").to_string();
    if !endpoint.starts_with("https://") || endpoint.len() > 1000 {
        return Err("That push address is not valid.".into());
    }
    let ua = B64.decode(p256dh.trim_end_matches('=')).map_err(|_| "Bad phone key.")?;
    PublicKey::from_sec1_bytes(&ua).map_err(|_| "Bad phone key.")?;
    if B64.decode(auth.trim_end_matches('=')).map(|a| a.len()).unwrap_or(0) != 16 {
        return Err("Bad phone key.".into());
    }
    let mut s = STORE.lock();
    s.subs.retain(|x| x.endpoint != endpoint);
    s.subs.push(Sub { endpoint, p256dh, auth, at: now_ms() });
    let n = s.subs.len();
    if n > 8 {
        s.subs.drain(..n - 8);
    }
    let _ = write_json(&file(), &*s);
    Ok(json!({ "ok": true, "count": s.subs.len() }))
}

pub fn unsubscribe(endpoint: &str) -> Value {
    let mut s = STORE.lock();
    if endpoint.is_empty() {
        s.subs.clear();
    } else {
        s.subs.retain(|x| x.endpoint != endpoint);
    }
    let _ = write_json(&file(), &*s);
    json!({ "ok": true, "count": s.subs.len() })
}

/// The aes128gcm body for one push (RFC 8291), with a fresh key and salt each time.
pub fn encrypt(ua_public: &[u8], auth: &[u8], payload: &[u8]) -> Result<Vec<u8>, String> {
    use aes_gcm::aead::{Aead, KeyInit};
    use hkdf::Hkdf;
    use sha2::Sha256;
    let ua = PublicKey::from_sec1_bytes(ua_public).map_err(|_| "bad key")?;
    let eph = p256::ecdh::EphemeralSecret::random(&mut rand::rngs::OsRng);
    let as_public = eph.public_key().to_encoded_point(false);
    let shared = eph.diffie_hellman(&ua);
    let mut info = b"WebPush: info\0".to_vec();
    info.extend_from_slice(ua_public);
    info.extend_from_slice(as_public.as_bytes());
    let mut ikm = [0u8; 32];
    Hkdf::<Sha256>::new(Some(auth), shared.raw_secret_bytes().as_slice()).expand(&info, &mut ikm).map_err(|_| "hkdf")?;
    let salt: [u8; 16] = rand::random();
    let prk = Hkdf::<Sha256>::new(Some(&salt), &ikm);
    let mut cek = [0u8; 16];
    let mut nonce = [0u8; 12];
    prk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).map_err(|_| "hkdf")?;
    prk.expand(b"Content-Encoding: nonce\0", &mut nonce).map_err(|_| "hkdf")?;
    let mut plain = payload.to_vec();
    plain.push(2); // last (and only) record
    let ct = aes_gcm::Aes128Gcm::new_from_slice(&cek).map_err(|_| "aes")?.encrypt(aes_gcm::Nonce::from_slice(&nonce), plain.as_slice()).map_err(|_| "aes")?;
    let mut body = salt.to_vec();
    body.extend_from_slice(&4096u32.to_be_bytes());
    body.push(as_public.as_bytes().len() as u8);
    body.extend_from_slice(as_public.as_bytes());
    body.extend_from_slice(&ct);
    Ok(body)
}

/// `Authorization: vapid t=…, k=…` for one push service (RFC 8292).
fn vapid_header(endpoint: &str) -> String {
    let aud = endpoint.splitn(4, '/').take(3).collect::<Vec<_>>().join("/");
    let head = B64.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
    let claims = B64.encode(json!({ "aud": aud, "exp": now_ms() / 1000 + 12 * 3600, "sub": "mailto:alerts@drift-app.dev" }).to_string());
    let msg = format!("{head}.{claims}");
    let key = vapid_key();
    let sig: Signature = SigningKey::from(&key).sign(msg.as_bytes());
    format!("vapid t={msg}.{}, k={}", B64.encode(sig.to_bytes()), B64.encode(key.public_key().to_encoded_point(false).as_bytes()))
}

/// Sends one alert to every paired phone that asked for them. Dead subscriptions are dropped.
pub async fn notify(title: &str, body: &str, thread_id: &str) {
    let subs = STORE.lock().subs.clone();
    if subs.is_empty() {
        return;
    }
    let payload = json!({ "title": title, "body": body, "threadId": thread_id, "tag": thread_id }).to_string();
    let client = match reqwest::Client::builder().timeout(Duration::from_secs(20)).build() {
        Ok(c) => c,
        Err(_) => return,
    };
    let mut dead = vec![];
    for s in subs {
        let (Ok(ua), Ok(auth)) = (B64.decode(s.p256dh.trim_end_matches('=')), B64.decode(s.auth.trim_end_matches('='))) else { continue };
        let Ok(enc) = encrypt(&ua, &auth, payload.as_bytes()) else { continue };
        let r = client
            .post(&s.endpoint)
            .header("TTL", "86400")
            .header("Urgency", "high")
            .header("Content-Encoding", "aes128gcm")
            .header("Content-Type", "application/octet-stream")
            .header("Authorization", vapid_header(&s.endpoint))
            .body(enc)
            .send()
            .await;
        if let Ok(r) = r {
            if r.status().as_u16() == 404 || r.status().as_u16() == 410 {
                dead.push(s.endpoint.clone());
            }
        }
    }
    if !dead.is_empty() {
        let mut st = STORE.lock();
        st.subs.retain(|x| !dead.contains(&x.endpoint));
        let _ = write_json(&file(), &*st);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::aead::{Aead, KeyInit};
    use hkdf::Hkdf;
    use sha2::Sha256;

    // Decrypt as a phone would, to prove the record format round-trips.
    #[test]
    fn round_trip() {
        let ua_secret = SecretKey::random(&mut rand::rngs::OsRng);
        let ua_pub = ua_secret.public_key().to_encoded_point(false);
        let auth: [u8; 16] = rand::random();
        let body = encrypt(ua_pub.as_bytes(), &auth, b"hello phone").unwrap();
        let salt = &body[..16];
        let idlen = body[20] as usize;
        let as_pub = &body[21..21 + idlen];
        let ct = &body[21 + idlen..];
        let shared = p256::ecdh::diffie_hellman(ua_secret.to_nonzero_scalar(), PublicKey::from_sec1_bytes(as_pub).unwrap().as_affine());
        let mut info = b"WebPush: info\0".to_vec();
        info.extend_from_slice(ua_pub.as_bytes());
        info.extend_from_slice(as_pub);
        let mut ikm = [0u8; 32];
        Hkdf::<Sha256>::new(Some(&auth), shared.raw_secret_bytes().as_slice()).expand(&info, &mut ikm).unwrap();
        let prk = Hkdf::<Sha256>::new(Some(salt), &ikm);
        let (mut cek, mut nonce) = ([0u8; 16], [0u8; 12]);
        prk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).unwrap();
        prk.expand(b"Content-Encoding: nonce\0", &mut nonce).unwrap();
        let pt = aes_gcm::Aes128Gcm::new_from_slice(&cek).unwrap().decrypt(aes_gcm::Nonce::from_slice(&nonce), ct).unwrap();
        assert_eq!(&pt[..pt.len() - 1], b"hello phone");
        assert_eq!(*pt.last().unwrap(), 2);
    }
}
