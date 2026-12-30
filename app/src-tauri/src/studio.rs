//! What Apply Studio needs from the computer: the person's own Claude Code, a
//! complete copy of a font their resume uses, and somewhere to save the result.
//!
//! Claude Code runs as a plain question and answer. It gets no tools, no files
//! and no project, and every key that could bill an API account is hidden from
//! it, so it can only use the subscription it is signed in to.

use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::Manager;

const MAX_INPUT: usize = 400 * 1024;
const MAX_OUTPUT: u64 = 4 * 1024 * 1024;
const MAX_FONT: u64 = 24 * 1024 * 1024;
const MAX_PDF: usize = 12 * 1024 * 1024;
const TIME_LIMIT: Duration = Duration::from_secs(300);
const HIDDEN: [&str; 12] = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_MODEL",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_MANTLE",
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SSE_PORT",
    "CLAUDE_EFFORT",
];

#[derive(Default)]
pub struct Running(Mutex<HashMap<String, Arc<Mutex<Child>>>>);

#[derive(Serialize)]
pub struct EngineStatus {
    installed: bool,
    signed_in: bool,
    method: Option<String>,
}

#[derive(Serialize)]
pub struct Reply {
    ok: bool,
    out: String,
    err: String,
}

fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Apps opened from the Dock don't get the terminal's PATH, so the usual places are checked too.
fn claude_places(home: Option<&Path>, path: Option<&std::ffi::OsStr>) -> Vec<PathBuf> {
    let name = if cfg!(windows) { "claude.exe" } else { "claude" };
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = home {
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".claude").join("local"));
        dirs.push(home.join(".npm-global").join("bin"));
        dirs.push(home.join(".bun").join("bin"));
        dirs.push(home.join(".volta").join("bin"));
        // Node version managers keep one folder per version; the newest wins.
        if let Ok(entries) = std::fs::read_dir(home.join(".nvm").join("versions").join("node")) {
            let mut versions: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
            versions.sort();
            dirs.extend(versions.into_iter().rev().map(|v| v.join("bin")));
        }
        if cfg!(windows) {
            dirs.push(home.join("AppData").join("Local").join("Microsoft").join("WinGet").join("Links"));
        }
    }
    if cfg!(unix) {
        dirs.push("/opt/homebrew/bin".into());
        dirs.push("/usr/local/bin".into());
    }
    if let Some(path) = path {
        dirs.extend(std::env::split_paths(path).filter(|p| p.is_absolute()));
    }
    dirs.into_iter().map(|d| d.join(name)).collect()
}

fn find_claude() -> Option<PathBuf> {
    claude_places(home().as_deref(), std::env::var_os("PATH").as_deref())
        .into_iter()
        .find(|p| p.is_file())
}

fn command(claude: &Path, folder: &Path) -> Command {
    let mut cmd = Command::new(claude);
    cmd.current_dir(folder);
    for key in HIDDEN {
        cmd.env_remove(key);
    }
    cmd.env("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1");
    // A script-based install needs node, which sits next to it.
    let mut path = vec![claude.parent().unwrap_or(folder).to_path_buf()];
    if cfg!(unix) {
        path.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].map(PathBuf::from));
    }
    if let Some(old) = std::env::var_os("PATH") {
        path.extend(std::env::split_paths(&old));
    }
    if let Ok(joined) = std::env::join_paths(path) {
        cmd.env("PATH", joined);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    cmd
}

/// An empty folder, so no project file or setting is picked up.
fn empty_folder(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let folder = app
        .path()
        .app_cache_dir()
        .map_err(|_| "folder".to_string())?
        .join("studio-empty");
    std::fs::create_dir_all(&folder).map_err(|_| "folder".to_string())?;
    Ok(folder)
}

/// Runs a program with a time limit. `keep` lets another call stop it.
fn run(mut cmd: Command, input: &str, limit: Duration, keep: impl FnOnce(&Arc<Mutex<Child>>)) -> Result<Reply, String> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "start".to_string())?;
    let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    let child = Arc::new(Mutex::new(child));
    keep(&child);
    let text = input.to_string();
    let writer = std::thread::spawn(move || {
        if let Some(mut pipe) = stdin {
            let _ = pipe.write_all(text.as_bytes());
        }
    });
    fn drain(pipe: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<Vec<u8>> {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(pipe) = pipe {
                let _ = pipe.take(MAX_OUTPUT).read_to_end(&mut bytes);
            }
            bytes
        })
    }
    let (out, err) = (drain(stdout), drain(stderr));
    let started = Instant::now();
    let status = loop {
        let done = child
            .lock()
            .map_err(|_| "start".to_string())?
            .try_wait()
            .map_err(|_| "start".to_string())?;
        if let Some(status) = done {
            break status;
        }
        if started.elapsed() > limit {
            if let Ok(mut child) = child.lock() {
                let _ = child.kill();
                let _ = child.wait();
            }
            return Err("timeout".to_string());
        }
        std::thread::sleep(Duration::from_millis(40));
    };
    let _ = writer.join();
    let read = |h: std::thread::JoinHandle<Vec<u8>>| String::from_utf8_lossy(&h.join().unwrap_or_default()).into_owned();
    Ok(Reply { ok: status.success(), out: read(out), err: read(err) })
}

#[tauri::command]
pub async fn studio_engine_status(app: tauri::AppHandle) -> Result<EngineStatus, String> {
    let folder = empty_folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(claude) = find_claude() else {
            return Ok(EngineStatus { installed: false, signed_in: false, method: None });
        };
        let mut cmd = command(&claude, &folder);
        cmd.args(["auth", "status"]);
        let reply = run(cmd, "", Duration::from_secs(20), |_| {})?;
        let method = serde_json::from_str::<serde_json::Value>(&reply.out)
            .ok()
            .and_then(|v| v.get("authMethod")?.as_str().map(str::to_string));
        Ok(EngineStatus { installed: true, signed_in: reply.ok, method })
    })
    .await
    .map_err(|_| "start".to_string())?
}

fn word(value: &str) -> bool {
    !value.is_empty() && !value.starts_with('-') && value.len() < 60 && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

#[tauri::command]
pub async fn studio_ask(
    app: tauri::AppHandle,
    id: String,
    system: String,
    input: String,
    schema: String,
    model: String,
    effort: String,
) -> Result<Reply, String> {
    if input.len() + system.len() + schema.len() > MAX_INPUT || !word(&model) || !word(&effort) || !word(&id) {
        return Err("input".to_string());
    }
    let folder = empty_folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let claude = find_claude().ok_or_else(|| "missing".to_string())?;
        let ask = |safe: bool| {
            let mut cmd = command(&claude, &folder);
            cmd.args(["-p", "--output-format", "json", "--tools", "", "--disallowedTools", "mcp__*", "--strict-mcp-config", "--no-session-persistence"]);
            if safe {
                cmd.arg("--safe-mode");
            }
            cmd.args(["--model", &model, "--effort", &effort, "--system-prompt", &system, "--json-schema", &schema]);
            let running = app.state::<Running>();
            let reply = run(cmd, &input, TIME_LIMIT, |child| {
                if let Ok(mut all) = running.0.lock() {
                    all.insert(id.clone(), child.clone());
                }
            });
            if let Ok(mut all) = running.0.lock() {
                all.remove(&id);
            }
            reply
        };
        let first = ask(true)?;
        // Versions from before the option existed stop on it before doing anything.
        if !first.ok && first.out.trim().is_empty() && first.err.contains("--safe-mode") {
            return ask(false);
        }
        Ok(first)
    })
    .await
    .map_err(|_| "start".to_string())?
}

#[tauri::command]
pub fn studio_stop(running: tauri::State<'_, Running>, id: String) {
    let child = running.0.lock().ok().and_then(|all| all.get(&id).cloned());
    if let Some(child) = child {
        if let Ok(mut child) = child.lock() {
            let _ = child.kill();
        }
    }
}

fn font_folders(home: Option<&Path>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        if let Some(home) = home {
            out.push(home.join("Library/Fonts"));
        }
        out.extend(
            [
                "/Library/Fonts",
                "/System/Library/Fonts/Supplemental",
                "/System/Library/Fonts",
                "/Applications/Microsoft Word.app/Contents/Resources/DFonts",
            ]
            .map(PathBuf::from),
        );
    } else if cfg!(windows) {
        if let Some(home) = home {
            out.push(home.join("AppData\\Local\\Microsoft\\Windows\\Fonts"));
        }
        out.push(PathBuf::from(std::env::var_os("WINDIR").unwrap_or_else(|| "C:\\Windows".into())).join("Fonts"));
    } else {
        if let Some(home) = home {
            out.push(home.join(".local/share/fonts"));
        }
        out.extend(["/usr/share/fonts/truetype", "/usr/share/fonts"].map(PathBuf::from));
    }
    out
}

/// Matches on letters and digits only, in the order the names were given. Never opens a path from the caller.
fn find_font(folders: &[PathBuf], names: &[String]) -> Option<PathBuf> {
    let files: Vec<(String, PathBuf)> = folders
        .iter()
        .filter_map(|f| std::fs::read_dir(f).ok())
        .flat_map(|entries| entries.flatten().map(|e| e.path()))
        .filter(|p| p.extension().and_then(|e| e.to_str()).is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "ttf" | "otf")))
        .filter_map(|p| {
            let stem: String = p.file_stem()?.to_str()?.chars().filter(char::is_ascii_alphanumeric).collect();
            Some((stem.to_ascii_lowercase(), p))
        })
        .collect();
    names.iter().find_map(|n| files.iter().find(|(stem, _)| stem == n).map(|(_, p)| p.clone()))
}

#[tauri::command]
pub async fn studio_font(names: Vec<String>) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = find_font(&font_folders(home().as_deref()), &names[..names.len().min(12)]).ok_or_else(|| "none".to_string())?;
        if std::fs::metadata(&path).map_err(|_| "none".to_string())?.len() > MAX_FONT {
            return Err("none".to_string());
        }
        std::fs::read(path).map(tauri::ipc::Response::new).map_err(|_| "none".to_string())
    })
    .await
    .map_err(|_| "none".to_string())?
}

/// Whether a link may be opened for someone's portfolio: a public web address, never this computer or its network.
fn public_link(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")) else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("").rsplit('@').next().unwrap_or("").split(':').next().unwrap_or("").to_ascii_lowercase();
    if host.is_empty() || host == "localhost" || host.ends_with(".local") || host.ends_with(".localhost") || !host.contains('.') { return false; }
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() { return !(ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_unspecified()); }
    !host.starts_with('[') && url.len() <= 2000 && !url.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// The page at a link someone gave about their work (a portfolio), read once with the system's own curl:
/// that page and nothing else, at most 3 MB, within 10 seconds.
#[tauri::command]
pub async fn studio_fetch_page(url: String) -> Result<String, String> {
    if !public_link(&url) { return Err("link".to_string()); }
    tauri::async_runtime::spawn_blocking(move || {
        let out = std::process::Command::new("curl")
            .args(["-sL", "--proto", "=http,https", "--max-redirs", "4", "--max-time", "10", "--max-filesize", "3000000", "-A", "Mozilla/5.0 (Macintosh) Nightjar", "--", &url])
            .output().map_err(|_| "offline".to_string())?;
        if !out.status.success() || out.stdout.is_empty() { return Err("offline".to_string()); }
        Ok(String::from_utf8_lossy(&out.stdout[..out.stdout.len().min(3_000_000)]).into_owned())
    })
    .await
    .map_err(|_| "offline".to_string())?
}

/// What a file is, from its own bytes: only a resume in one of these forms can be saved.
fn save_kind(kind: &str, bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    match kind {
        "pdf" if bytes.starts_with(b"%PDF-") => Some(("PDF", "pdf")),
        "docx" if bytes.starts_with(b"PK\x03\x04") => Some(("Word", "docx")),
        "tex" if !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok_and(|t| t.contains('\\')) => Some(("LaTeX", "tex")),
        _ => None,
    }
}

/// Asks where to save and writes the file there. The place always comes from the person, never from the page.
#[tauri::command]
pub async fn studio_save_file(app: tauri::AppHandle, name: String, kind: String, bytes: Vec<u8>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some((label, ending)) = save_kind(&kind, &bytes).filter(|_| bytes.len() <= MAX_PDF) else {
        return Err("input".to_string());
    };
    let name: String = name.chars().filter(|c| !matches!(c, '/' | '\\' | ':' | '\0'..='\u{1f}')).take(120).collect();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(picked) = app.dialog().file().set_file_name(&name).add_filter(label, &[ending]).blocking_save_file() else {
            return Ok(None);
        };
        let mut path = picked.into_path().map_err(|_| "save".to_string())?;
        if path.extension().and_then(|e| e.to_str()).is_none_or(|e| !e.eq_ignore_ascii_case(ending)) {
            path.as_mut_os_string().push(format!(".{ending}"));
        }
        std::fs::write(&path, bytes).map_err(|_| "save".to_string())?;
        Ok(path.file_name().map(|n| n.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|_| "save".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_only_what_a_file_says_it_is() {
        assert_eq!(save_kind("pdf", b"%PDF-1.7"), Some(("PDF", "pdf")));
        assert_eq!(save_kind("docx", b"PK\x03\x04rest"), Some(("Word", "docx")));
        assert_eq!(save_kind("tex", b"\\documentclass{article}"), Some(("LaTeX", "tex")));
        for (kind, bytes) in [("pdf", &b"PK\x03\x04"[..]), ("docx", b"%PDF-"), ("tex", b"plain words"), ("tex", b"\\a\0b"), ("sh", b"#!/bin/sh"), ("app", b"PK\x03\x04")] {
            assert_eq!(save_kind(kind, bytes), None);
        }
    }

    #[test]
    fn looks_in_the_usual_places_before_the_path() {
        let path = std::env::join_paths(["/somewhere/else", "relative"].map(PathBuf::from)).expect("path");
        let places = claude_places(Some(Path::new("/home/me")), Some(&path));
        assert!(places[0].starts_with("/home/me/.local/bin"));
        assert!(places.iter().any(|p| p.starts_with("/somewhere/else")));
        assert!(places.iter().all(|p| p.is_absolute()));
    }

    #[test]
    fn only_plain_words_reach_the_command_line() {
        assert!(word("claude-opus-5-6"));
        assert!(!word("--settings"));
        assert!(!word("a b"));
        assert!(!word(""));
    }

    #[cfg(unix)]
    #[test]
    fn hides_keys_that_would_bill_an_account() {
        let cmd = command(Path::new("/bin/echo"), Path::new("/tmp"));
        let hidden: Vec<_> = cmd.get_envs().filter(|(_, v)| v.is_none()).map(|(k, _)| k.to_owned()).collect();
        for key in ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK"] {
            assert!(hidden.iter().any(|k| k == key));
        }
    }

    #[cfg(unix)]
    #[test]
    fn passes_input_and_stops_a_program_that_hangs() {
        let reply = run(Command::new("cat"), "a resume", Duration::from_secs(5), |_| {}).expect("cat runs");
        assert!(reply.ok);
        assert_eq!(reply.out, "a resume");
        let mut slow = Command::new("sleep");
        slow.arg("30");
        let started = Instant::now();
        assert_eq!(run(slow, "", Duration::from_millis(200), |_| {}).err().as_deref(), Some("timeout"));
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn finds_fonts_by_letters_only_and_in_order() {
        let folder = std::env::temp_dir().join(format!("nightjar-fonts-{}", std::process::id()));
        std::fs::create_dir_all(&folder).expect("folder");
        for f in ["Times New Roman Bold.ttf", "Arial.ttf", "Arial.txt"] {
            std::fs::write(folder.join(f), b"x").expect("file");
        }
        let names = |n: &[&str]| n.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let found = find_font(std::slice::from_ref(&folder), &names(&["timesnewromanpsboldmt", "timesnewromanbold"]));
        assert!(found.is_some_and(|p| p.ends_with("Times New Roman Bold.ttf")));
        assert!(find_font(std::slice::from_ref(&folder), &names(&["../arial"])).is_none());
        std::fs::remove_dir_all(&folder).expect("cleanup");
    }
}

#[cfg(test)]
mod link_tests {
    use super::public_link;
    #[test]
    fn opens_public_pages_only() {
        assert!(public_link("https://maya.dev/projects"));
        assert!(public_link("http://www.example.com/a?b=c"));
        for bad in ["file:///etc/passwd", "https://localhost:3000", "http://127.0.0.1/x", "http://192.168.1.4", "http://10.0.0.1", "https://printer.local", "https://intranet/x", "ftp://x.com", "https://a.com/ b", "https://user@169.254.1.1/"] {
            assert!(!public_link(bad), "{bad}");
        }
    }
}

