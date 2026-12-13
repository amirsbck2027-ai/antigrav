//! Small things done with the tools the OS already has, so Drift needs no extra libraries:
//! a screenshot of one part of the screen, and one phrase of speech to text.
use crate::util::{command, data_dir, now_ms, IS_WIN};
use serde_json::{json, Value};
use std::time::Duration;

const PS_DPI: &str = r#"Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class Dpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'; [Dpi]::SetProcessDPIAware() | Out-Null;"#;

async fn run(program: &str, args: &[&str], secs: u64) -> Result<String, String> {
    let mut c = command(program);
    c.args(args).stdin(std::process::Stdio::null()).kill_on_drop(true);
    match tokio::time::timeout(Duration::from_secs(secs), c.output()).await {
        Ok(Ok(o)) if o.status.success() => Ok(String::from_utf8_lossy(&o.stdout).trim().to_string()),
        Ok(Ok(o)) => Err(String::from_utf8_lossy(&o.stderr).lines().map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or("It did not work.").to_string()),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => Err(format!("{program} is not on this computer.")),
        Ok(Err(e)) => Err(e.to_string()),
        Err(_) => Err("Timed out.".into()),
    }
}

/// Captures a screen rectangle to a PNG in the attachments folder.
/// `x, y, w, h` are physical pixels; macOS wants points, so it gets them divided by `scale`.
pub async fn screenshot(a: &Value) -> Result<Value, String> {
    let n = |k: &str| a[k].as_f64().unwrap_or(0.0);
    let (x, y, w, h, sc) = (n("x").round() as i64, n("y").round() as i64, n("w").round() as i64, n("h").round() as i64, n("scale").max(1.0));
    if w < 8 || h < 8 || w > 10000 || h > 10000 || x.abs() > 40000 || y.abs() > 40000 {
        return Err("Nothing to capture.".into());
    }
    let dir = data_dir().join("attachments");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let f = dir.join(format!("screen-{}.png", now_ms()));
    let path = f.to_string_lossy().to_string();
    if IS_WIN {
        let script = format!(
            "{PS_DPI} Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap {w}, {h}; $g = [System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen({x}, {y}, 0, 0, $b.Size); $b.Save('{}', [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $b.Dispose()",
            path.replace('\'', "''")
        );
        run("powershell", &["-NoProfile", "-NonInteractive", "-Command", &script], 20).await?;
    } else if cfg!(target_os = "macos") {
        let r = format!("{},{},{},{}", (x as f64 / sc).round(), (y as f64 / sc).round(), (w as f64 / sc).round(), (h as f64 / sc).round());
        run("screencapture", &["-x", "-R", &r, &path], 20).await?;
    } else {
        let geo = format!("{x},{y} {w}x{h}");
        if run("grim", &["-g", &geo, &path], 20).await.is_err() {
            run("import", &["-window", "root", "-crop", &format!("{w}x{h}+{x}+{y}"), &path], 20).await.map_err(|_| "Install grim (Wayland) or ImageMagick (X11) to take screenshots.".to_string())?;
        }
    }
    if !f.exists() {
        return Err("The screenshot was not saved.".into());
    }
    Ok(json!({ "path": path }))
}

/// Listens for one phrase with the Windows speech engine and returns the text.
/// Other systems use the browser's own speech input instead.
pub async fn listen_once(lang: &str) -> Result<Value, String> {
    if !IS_WIN {
        return Err("Speech input here uses the system browser engine.".into());
    }
    let culture = if lang.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && !lang.is_empty() { lang } else { "en-US" };
    let script = format!(
        "Add-Type -AssemblyName System.Speech; try {{ $r = New-Object System.Speech.Recognition.SpeechRecognitionEngine([System.Globalization.CultureInfo]'{culture}') }} catch {{ $r = New-Object System.Speech.Recognition.SpeechRecognitionEngine }}; \
         $r.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar)); $r.SetInputToDefaultAudioDevice(); \
         $r.InitialSilenceTimeout = [TimeSpan]::FromSeconds(6); $r.EndSilenceTimeout = [TimeSpan]::FromSeconds(1.1); \
         $res = $r.Recognize([TimeSpan]::FromSeconds(25)); if ($res) {{ [Console]::OutputEncoding = [Text.Encoding]::UTF8; $res.Text }}"
    );
    let text = run("powershell", &["-NoProfile", "-NonInteractive", "-Command", &script], 40).await.map_err(|e| format!("Speech input failed: {e}. Check that a microphone is on and Windows speech is set up."))?;
    Ok(json!({ "text": text }))
}
