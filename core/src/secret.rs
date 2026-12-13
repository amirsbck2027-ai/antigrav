//! Small secrets (Colab login tokens) kept on disk. On Windows they are sealed with DPAPI, so only
//! this Windows user can read them; elsewhere the file is readable by this user only.
use crate::util::{data_dir, read_json, write_json};
use serde_json::{Map, Value};
use std::path::PathBuf;

fn file() -> PathBuf {
    data_dir().join("secrets.json")
}

#[cfg(windows)]
fn protect(data: &[u8], seal: bool) -> Option<Vec<u8>> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};
    unsafe {
        let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        let ok = if seal {
            CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut out)
        } else {
            CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut out)
        };
        if ok == 0 || out.pbData.is_null() {
            return None;
        }
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData as _);
        Some(v)
    }
}

#[cfg(not(windows))]
fn protect(data: &[u8], _seal: bool) -> Option<Vec<u8>> {
    Some(data.to_vec())
}

fn all() -> Map<String, Value> {
    read_json(&file()).unwrap_or_default()
}

fn save(m: &Map<String, Value>) {
    let f = file();
    let _ = write_json(&f, m);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o600));
    }
}

pub fn get(key: &str) -> String {
    let Some(s) = all().get(key).and_then(|v| v.as_str()).map(String::from) else { return String::new() };
    let raw = crate::relay::unb64(&s);
    protect(&raw, false).and_then(|v| String::from_utf8(v).ok()).unwrap_or_default()
}

pub fn set(key: &str, value: &str) {
    let mut m = all();
    if value.is_empty() {
        m.remove(key);
    } else if let Some(v) = protect(value.as_bytes(), true) {
        m.insert(key.into(), Value::String(crate::relay::b64(&v)));
    }
    save(&m);
}

pub fn clear_prefix(prefix: &str) {
    let mut m = all();
    m.retain(|k, _| !k.starts_with(prefix));
    save(&m);
}
