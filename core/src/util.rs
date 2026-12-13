//! Small helpers used everywhere: ids, time, text clipping, atomic JSON files.
use serde::{de::DeserializeOwned, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub const IS_WIN: bool = cfg!(windows);

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

static SEQ: AtomicU64 = AtomicU64::new(0);

/// Short unique id like the old app made: prefix + time + counter + random.
pub fn uid(prefix: &str) -> String {
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let r: u32 = rand::random();
    format!("{prefix}{}{}{}", radix36(now_ms() as u64), radix36(n % 1296), radix36((r % 46656) as u64))
}

pub fn radix36(mut n: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(D[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap()
}

/// Cuts a string to n chars and adds an ellipsis.
pub fn short(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        return s.to_string();
    }
    let cut: String = s.chars().take(n).collect();
    format!("{cut}…")
}

/// Cuts a long output and says how much was left out.
pub fn clip(s: &str, n: usize) -> String {
    let len = s.chars().count();
    if len <= n {
        return s.to_string();
    }
    let cut: String = s.chars().take(n).collect();
    format!("{cut}\n… ({} more chars)", len - n)
}

pub fn read_json<T: DeserializeOwned>(file: &Path) -> Option<T> {
    let text = std::fs::read_to_string(file).ok()?;
    serde_json::from_str(&text).ok()
}

/// Writes to a temp file then renames, so a crash never leaves half a file.
pub fn write_json<T: Serialize>(file: &Path, data: &T) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    let text = serde_json::to_vec(data).map_err(std::io::Error::other)?;
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, file)
}

pub fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

/// Where Drift keeps its data: %APPDATA%\Drift on Windows, ~/.config/Drift elsewhere.
pub fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("DRIFT_DATA") {
        return PathBuf::from(d);
    }
    dirs::config_dir().unwrap_or_else(home).join("Drift")
}

/// The old Electron app's folder, for the one-time move to Drift.
pub fn legacy_dir() -> PathBuf {
    dirs::config_dir().unwrap_or_else(home).join("Hivemind")
}

pub fn exists(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok()
}

/// Quote a command for cmd.exe when it holds spaces.
pub fn quote_cmd(cmd: &str) -> String {
    if cmd.contains(char::is_whitespace) && !(cmd.starts_with('"') && cmd.ends_with('"')) {
        format!("\"{cmd}\"")
    } else {
        cmd.to_string()
    }
}

/// A tokio Command that never flashes a console window on Windows.
pub fn command(program: &str) -> tokio::process::Command {
    #[allow(unused_mut)]
    let mut c = tokio::process::Command::new(program);
    #[cfg(windows)]
    {
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

/// Same for std (blocking) commands.
pub fn std_command(program: &str) -> std::process::Command {
    #[allow(unused_mut)]
    let mut c = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    c
}

/// Finds a program on PATH (with Windows extensions). Returns the name back when not found.
pub fn which(bin: &str) -> Option<PathBuf> {
    let p = Path::new(bin);
    if p.is_absolute() {
        return p.exists().then(|| p.to_path_buf());
    }
    let path = std::env::var_os("PATH")?;
    let exts: Vec<String> = if IS_WIN {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
            .split(';')
            .map(|s| s.to_lowercase())
            .collect()
    } else {
        vec![String::new()]
    };
    for dir in std::env::split_paths(&path) {
        for ext in &exts {
            let f = dir.join(format!("{bin}{ext}"));
            if f.is_file() {
                return Some(f);
            }
        }
    }
    None
}

/// Local day key, like 2026-12-13.
pub fn day_key(t_ms: i64) -> String {
    use chrono::{Local, TimeZone};
    Local
        .timestamp_millis_opt(t_ms)
        .single()
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

/// "2026-12-13 09:41"
pub fn stamp() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M").to_string()
}

pub fn sha256_hex(data: &[u8]) -> String {
    use sha2::Digest;
    hex::encode(sha2::Sha256::digest(data))
}
