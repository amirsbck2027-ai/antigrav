//! Updates from GitHub Releases: finds a newer Drift installer, downloads it in the background,
//! and runs it when the user says so. No signing keys or extra services needed.
use crate::util::{data_dir, now_ms};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::path::PathBuf;

pub const REPO: &str = "amirsbck2027-ai/antigrav";

pub fn newer(a: &str, b: &str) -> bool {
    let p = |s: &str| s.trim_start_matches('v').split(['.', '-']).take(3).map(|x| x.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    p(a) > p(b)
}

/// Latest release with a Windows installer, if newer than `current`.
pub async fn check(current: &str) -> Result<Option<(String, String, u64)>, String> {
    let url = format!("https://api.github.com/repos/{REPO}/releases?per_page=10");
    let r = reqwest::Client::new().get(url).header("User-Agent", "drift-updater").header("Accept", "application/vnd.github+json").send().await.map_err(|_| "No connection to GitHub. Check your internet and try again.".to_string())?;
    if !r.status().is_success() {
        return Err(format!("GitHub answered {}.", r.status().as_u16()));
    }
    let list: Vec<Value> = r.json().await.map_err(|e| e.to_string())?;
    for rel in list.iter().filter(|r| r["draft"] != true && r["prerelease"] != true) {
        let tag = rel["tag_name"].as_str().unwrap_or("");
        let Some(asset) = rel["assets"].as_array().into_iter().flatten().find(|a| {
            let n = a["name"].as_str().unwrap_or("").to_lowercase();
            n.starts_with("drift") && n.ends_with("-setup.exe")
        }) else { continue };
        if !newer(tag, current) {
            return Ok(None);
        }
        return Ok(Some((tag.trim_start_matches('v').to_string(), asset["browser_download_url"].as_str().unwrap_or("").to_string(), asset["size"].as_u64().unwrap_or(0))));
    }
    Ok(None)
}

pub fn installer_path(version: &str) -> PathBuf {
    data_dir().join("updates").join(format!("Drift-{version}-setup.exe"))
}

/// Downloads the installer; `progress` gets 0..100.
pub async fn download(url: &str, version: &str, size: u64, progress: impl Fn(f64)) -> Result<PathBuf, String> {
    let f = installer_path(version);
    if f.metadata().map(|m| m.len() == size && size > 0).unwrap_or(false) {
        return Ok(f);
    }
    let _ = std::fs::create_dir_all(f.parent().unwrap());
    let r = reqwest::Client::new().get(url).header("User-Agent", "drift-updater").send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("Download failed ({}).", r.status().as_u16()));
    }
    let tmp = f.with_extension("part");
    let mut out = tokio::fs::File::create(&tmp).await.map_err(|e| e.to_string())?;
    let mut got = 0u64;
    let mut last = 0i64;
    let mut s = r.bytes_stream();
    use tokio::io::AsyncWriteExt;
    while let Some(c) = s.next().await {
        let c = c.map_err(|e| e.to_string())?;
        out.write_all(&c).await.map_err(|e| e.to_string())?;
        got += c.len() as u64;
        if size > 0 && now_ms() - last > 250 {
            last = now_ms();
            progress(got as f64 * 100.0 / size as f64);
        }
    }
    out.flush().await.map_err(|e| e.to_string())?;
    drop(out);
    if size > 0 && got != size {
        return Err("The download was cut short. Try again.".into());
    }
    std::fs::rename(&tmp, &f).map_err(|e| e.to_string())?;
    Ok(f)
}

/// Starts the installer (passive mode: progress only) and returns; the app should exit next.
pub fn install(f: &PathBuf) -> Result<(), String> {
    crate::util::std_command(&f.to_string_lossy()).args(["/P", "/R"]).spawn().map(|_| ()).map_err(|e| e.to_string())
}

pub fn state(s: &str) -> Value {
    json!({ "state": s })
}

#[cfg(test)]
mod tests {
    #[test]
    fn versions() {
        assert!(super::newer("v1.2.10", "1.2.9"));
        assert!(!super::newer("v1.2.0", "1.2.0"));
        assert!(super::newer("2.0.0", "1.99.99"));
    }
}
