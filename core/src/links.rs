//! Links worth lifting out of terminal output and replies into the chat.
use once_cell::sync::Lazy;
use regex::Regex;

static ANSI: Lazy<Regex> = Lazy::new(|| Regex::new(r"\x1b\[[0-9;?]*[ -/]*[@-~]").unwrap());

/// The Expo Go address a dev server prints, like exp://192.168.1.5:8081 or exp://u.abc.exp.direct.
pub fn find_expo(text: &str) -> Option<String> {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\bexps?://[A-Za-z0-9.-]+(?::\d{2,5})?(?:/[A-Za-z0-9._~%/-]*)?").unwrap());
    let s = ANSI.replace_all(text, "");
    let u = RE.find_iter(&s).last()?.as_str().trim_end_matches(['.', ',']).to_string();
    (u.len() <= 300).then_some(u)
}

/// A local web address a dev server prints (Vite, Next, Expo web, Flutter web …), for the iPhone viewer.
pub fn find_web_preview(text: &str) -> Option<String> {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\bhttps?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3})(?::\d{2,5})(?:/[A-Za-z0-9._~%/#?=&-]*)?").unwrap());
    let s = ANSI.replace_all(text, "");
    // Prefer the "Local:" line and skip debugger / devtools addresses.
    let all: Vec<&str> = RE.find_iter(&s).map(|m| m.as_str()).filter(|u| !u.contains("debugger") && !u.contains("devtools") && !u.contains("/__")).collect();
    let u = all.first()?.trim_end_matches(['.', ',', ')']).replace("0.0.0.0", "localhost");
    (u.len() <= 300).then_some(u)
}

/// A rough finish time for a team run: average time of the finished tasks over the accounts still working.
pub fn team_eta(tasks: &[crate::model::Task], now: i64) -> Option<i64> {
    let done: Vec<_> = tasks.iter().filter(|t| t.started_at.is_some() && t.ended_at.is_some() && (t.status == "done" || t.status == "error")).collect();
    if done.is_empty() {
        return None;
    }
    let avg = done.iter().map(|t| (t.ended_at.unwrap() - t.started_at.unwrap()) as f64).sum::<f64>() / done.len() as f64;
    let open: Vec<_> = tasks.iter().filter(|t| t.status == "pending" || t.status == "running").collect();
    if open.is_empty() {
        return None;
    }
    let mut work = 0.0;
    for t in &open {
        work += match (t.status.as_str(), t.started_at) {
            ("running", Some(s)) => (avg - (now - s) as f64).max(avg * 0.15),
            _ => avg,
        };
    }
    let lanes = open.iter().map(|t| &t.agent_id).collect::<std::collections::HashSet<_>>().len().max(1) as f64;
    Some((now as f64 + work / lanes).round() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn links() {
        assert_eq!(find_expo("Metro waiting on \x1b[1mexp://192.168.1.5:8081\x1b[22m.").as_deref(), Some("exp://192.168.1.5:8081"));
        assert_eq!(find_web_preview("  ➜  Local:   http://localhost:5173/\n  ➜  Network: http://192.168.1.4:5173/").as_deref(), Some("http://localhost:5173/"));
        assert_eq!(find_web_preview("Web is waiting on http://localhost:8081").as_deref(), Some("http://localhost:8081"));
    }
}
