//! Updates from GitHub Releases: finds a newer Drift, keeps its release notes, downloads the
//! Windows installer in the background and runs it when the user says so. On other systems it
//! points to the release page. No signing keys or extra services needed.
use crate::util::{data_dir, now_ms, IS_WIN};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::path::PathBuf;

pub const REPO: &str = "amirsbck2027-ai/antigrav";

pub fn newer(a: &str, b: &str) -> bool {
    let p = |s: &str| s.trim_start_matches('v').split(['.', '-']).take(3).map(|x| x.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    p(a) > p(b)
}

/// A release newer than the running app.
#[derive(Clone, Debug, Default)]
pub struct Release {
    pub version: String,
    /// The installer for this system; empty when there is none (then the page is the way).
    pub url: String,
    pub size: u64,
    pub notes: String,
    pub page: String,
    pub date: String,
}

impl Release {
    pub fn json(&self, state: &str) -> Value {
        json!({
            "state": state, "version": self.version, "notes": self.notes, "page": self.page,
            "date": self.date, "size": self.size, "installable": !self.url.is_empty(), "checkedAt": now_ms(),
        })
    }
}

fn client() -> reqwest::Client {
    reqwest::Client::builder().timeout(std::time::Duration::from_secs(30)).build().unwrap_or_default()
}

async fn releases() -> Result<Vec<Value>, String> {
    let url = format!("https://api.github.com/repos/{REPO}/releases?per_page=15");
    let r = client().get(url).header("User-Agent", "drift-updater").header("Accept", "application/vnd.github+json").send().await.map_err(|_| "No connection to GitHub. Check your internet and try again.".to_string())?;
    if r.status().as_u16() == 403 || r.status().as_u16() == 429 {
        return Err("GitHub is busy right now. Drift will try again later.".into());
    }
    if !r.status().is_success() {
        return Err(format!("GitHub answered {}.", r.status().as_u16()));
    }
    r.json().await.map_err(|e| e.to_string())
}

fn installer(rel: &Value) -> Option<&Value> {
    rel["assets"].as_array().into_iter().flatten().find(|a| {
        let n = a["name"].as_str().unwrap_or("").to_lowercase();
        n.starts_with("drift") && n.ends_with("-setup.exe")
    })
}

/// Cleans GitHub's release body for the app: no HTML comments, no CRs, not too long.
fn tidy(body: &str) -> String {
    let mut s = body.replace('\r', "");
    while let (Some(a), Some(b)) = (s.find("<!--"), s.find("-->")) {
        if b < a { break; }
        s.replace_range(a..b + 3, "");
    }
    let s = s.trim();
    if s.chars().count() > 6000 { format!("{}…", s.chars().take(6000).collect::<String>()) } else { s.to_string() }
}

fn to_release(rel: &Value) -> Release {
    let tag = rel["tag_name"].as_str().unwrap_or("");
    let asset = if IS_WIN { installer(rel) } else { None };
    Release {
        version: tag.trim_start_matches('v').to_string(),
        url: asset.and_then(|a| a["browser_download_url"].as_str()).unwrap_or("").to_string(),
        size: asset.and_then(|a| a["size"].as_u64()).unwrap_or(0),
        notes: tidy(rel["body"].as_str().unwrap_or("")),
        page: rel["html_url"].as_str().unwrap_or("").to_string(),
        date: rel["published_at"].as_str().unwrap_or("").to_string(),
    }
}

/// The newest stable release that ships a Windows installer, if it is newer than `current`.
/// Notes of every release in between are joined, newest first, so nothing is missed.
pub async fn check(current: &str) -> Result<Option<Release>, String> {
    let list = releases().await?;
    let stable: Vec<&Value> = list.iter().filter(|r| r["draft"] != true && r["prerelease"] != true && installer(r).is_some()).collect();
    let Some(top) = stable.first() else { return Ok(None) };
    let mut rel = to_release(top);
    if !newer(&rel.version, current) {
        return Ok(None);
    }
    let between: Vec<String> = stable
        .iter()
        .skip(1)
        .filter(|r| newer(r["tag_name"].as_str().unwrap_or(""), current))
        .map(|r| { let x = to_release(r); format!("### {}\n\n{}", x.version, if x.notes.is_empty() { "Small fixes.".into() } else { x.notes }) })
        .collect();
    if !between.is_empty() {
        rel.notes = format!("### {}\n\n{}\n\n{}", rel.version, if rel.notes.is_empty() { "Small fixes." } else { &rel.notes }, between.join("\n\n"));
    }
    Ok(Some(rel))
}

/// Release notes of one version, for the "What's new" note after an update.
pub async fn notes(version: &str) -> Result<Value, String> {
    let list = releases().await?;
    let v = version.trim_start_matches('v');
    let rel = list.iter().find(|r| r["tag_name"].as_str().unwrap_or("").trim_start_matches('v') == v).ok_or("No notes for this version.")?;
    let x = to_release(rel);
    Ok(json!({ "version": x.version, "notes": x.notes, "page": x.page, "date": x.date }))
}

pub fn installer_path(version: &str) -> PathBuf {
    data_dir().join("updates").join(format!("Drift-{version}-setup.exe"))
}

/// Removes installers of other versions, so old downloads do not pile up.
pub fn prune(keep: &str) {
    let dir = data_dir().join("updates");
    let keep = installer_path(keep);
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if e.path() != keep {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// Downloads the installer; `progress` gets (percent 0..100, bytes per second).
pub async fn download(url: &str, version: &str, size: u64, progress: impl Fn(f64, f64)) -> Result<PathBuf, String> {
    let f = installer_path(version);
    if f.metadata().map(|m| m.len() == size && size > 0).unwrap_or(false) {
        return Ok(f);
    }
    let _ = std::fs::create_dir_all(f.parent().unwrap());
    prune(version);
    let r = reqwest::Client::new().get(url).header("User-Agent", "drift-updater").send().await.map_err(|_| "The download could not start. Check your internet.".to_string())?;
    if !r.status().is_success() {
        return Err(format!("Download failed ({}).", r.status().as_u16()));
    }
    let tmp = f.with_extension("part");
    let mut out = tokio::fs::File::create(&tmp).await.map_err(|e| e.to_string())?;
    let mut got = 0u64;
    let start = now_ms();
    let mut last = 0i64;
    let mut s = r.bytes_stream();
    use tokio::io::AsyncWriteExt;
    while let Some(c) = s.next().await {
        let c = c.map_err(|_| "The download was cut off. Try again.".to_string())?;
        out.write_all(&c).await.map_err(|e| e.to_string())?;
        got += c.len() as u64;
        if size > 0 && now_ms() - last > 250 {
            last = now_ms();
            let secs = ((now_ms() - start) as f64 / 1000.0).max(0.25);
            progress(got as f64 * 100.0 / size as f64, got as f64 / secs);
        }
    }
    out.flush().await.map_err(|e| e.to_string())?;
    drop(out);
    if size > 0 && got != size {
        let _ = std::fs::remove_file(&tmp);
        return Err("The download was cut short. Try again.".into());
    }
    std::fs::rename(&tmp, &f).map_err(|e| e.to_string())?;
    Ok(f)
}

/// Starts the installer (passive mode: progress only) and returns; the app should exit next.
pub fn install(f: &PathBuf) -> Result<(), String> {
    crate::util::std_command(&f.to_string_lossy()).args(["/P", "/R"]).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn versions() {
        assert!(super::newer("v1.2.10", "1.2.9"));
        assert!(!super::newer("v1.2.0", "1.2.0"));
        assert!(super::newer("2.0.0", "1.99.99"));
        assert!(!super::newer("1.0.0", "1.0.0-dev"));
    }
    #[test]
    fn tidy_notes() {
        assert_eq!(super::tidy("a<!-- x -->b\r\n"), "ab");
    }
}
