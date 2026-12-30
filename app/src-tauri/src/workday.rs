//! Workday's public job API, asked from this computer.
//!
//! Workday's boards send no CORS headers, so the app's web view can't read them
//! with fetch. This reads them with the system's own curl instead: only Workday's
//! public job API (/wday/cxs/ on a myworkdayjobs.com host), saying it is Nightjar,
//! without following redirects, at most 5 MB within 20 seconds. A board that
//! answers with a bot check is reported as such and left alone.

use std::io::Write;
use std::process::{Command, Stdio};

const USER_AGENT: &str = "nightjar/0.1 (+https://github.com/skptre/nightjar)";
const MAX_BYTES: usize = 5_000_000;
const MAX_BODY: usize = 64 * 1024;

#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkdayReply {
    pub status: u16,
    pub body: String,
    /// Cloudflare answered with a bot check: leave this board alone.
    pub challenged: bool,
}

/// Whether an address is Workday's public job API and nothing else.
pub fn workday_api(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else { return false };
    if url.len() > 2000 || url.chars().any(|c| c.is_whitespace() || c.is_control()) { return false; }
    let (host, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    let mut labels = host.split('.');
    let (Some(tenant), Some(wd), Some("myworkdayjobs"), Some("com"), None) =
        (labels.next(), labels.next(), labels.next(), labels.next(), labels.next()) else { return false };
    !tenant.is_empty()
        && tenant.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        && wd.len() > 2 && wd.starts_with("wd") && wd[2..].chars().all(|c| c.is_ascii_digit())
        && path.starts_with("/wday/cxs/")
        && !path.contains("/../")
}

/// The status, body and bot check of curl's output with headers first (`-D -`).
pub fn parse_reply(raw: &[u8]) -> Option<WorkdayReply> {
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = String::from_utf8_lossy(&raw[..split]);
    let mut lines = head.lines();
    let status = lines.next()?.split_whitespace().nth(1)?.parse::<u16>().ok()?;
    let challenged = lines.any(|line| {
        let mut parts = line.splitn(2, ':');
        parts.next().is_some_and(|name| name.trim().eq_ignore_ascii_case("cf-mitigated"))
            && parts.next().is_some_and(|value| value.trim().eq_ignore_ascii_case("challenge"))
    });
    let body = &raw[split + 4..];
    Some(WorkdayReply { status, body: String::from_utf8_lossy(&body[..body.len().min(MAX_BYTES)]).into_owned(), challenged })
}

/// One request to Workday's public job API: GET, or POST with a JSON body (a search).
#[tauri::command]
pub async fn workday_request(url: String, body: Option<String>) -> Result<WorkdayReply, String> {
    if !workday_api(&url) { return Err("address".to_string()); }
    if body.as_ref().is_some_and(|b| b.len() > MAX_BODY) { return Err("input".to_string()); }
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new("curl");
        cmd.args(["-s", "-D", "-", "--proto", "=https", "--max-redirs", "0", "--max-time", "20",
            "--max-filesize", &MAX_BYTES.to_string(), "-A", USER_AGENT, "-H", "Accept: application/json"]);
        if body.is_some() { cmd.args(["-H", "Content-Type: application/json", "--data-binary", "@-"]); }
        cmd.args(["--", &url]).stdin(if body.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped()).stderr(Stdio::null());
        let mut child = cmd.spawn().map_err(|_| "offline".to_string())?;
        if let (Some(text), Some(mut stdin)) = (body, child.stdin.take()) {
            stdin.write_all(text.as_bytes()).map_err(|_| "offline".to_string())?;
        }
        let out = child.wait_with_output().map_err(|_| "offline".to_string())?;
        parse_reply(&out.stdout).ok_or_else(|| "offline".to_string())
    })
    .await
    .map_err(|_| "offline".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_workday_job_api_addresses() {
        assert!(workday_api("https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers/jobs"));
        assert!(workday_api("https://my-co.wd103.myworkdayjobs.com/wday/cxs/my-co/Ext/job/Austin-TX/Intern_R1"));
        for bad in [
            "http://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers/jobs",
            "https://acme.wd5.myworkdayjobs.com.evil.com/wday/cxs/x",
            "https://evil.com/acme.wd5.myworkdayjobs.com/wday/cxs/x",
            "https://acme.wdx.myworkdayjobs.com/wday/cxs/x",
            "https://acme.wd5.myworkdayjobs.com/Careers/job/x",
            "https://user@acme.wd5.myworkdayjobs.com/wday/cxs/x",
            "https://acme.wd5.myworkdayjobs.com:8443/wday/cxs/x",
            "https://a.b.wd5.myworkdayjobs.com/wday/cxs/x",
            "https://acme.wd5.myworkdayjobs.com/wday/cxs/../../x",
            "https://acme.wd5.myworkdayjobs.com/wday/cxs/a b",
            "",
        ] {
            assert!(!workday_api(bad), "{bad}");
        }
    }

    /// Talks to Workday for real: run by hand with `cargo test --lib -- --ignored workday`.
    #[test]
    #[ignore]
    fn workday_answers_this_computer() {
        let board = "https://lplfinancial.wd1.myworkdayjobs.com/wday/cxs/lplfinancial/External/jobs";
        let body = r#"{"appliedFacets":{},"limit":1,"offset":0,"searchText":"intern"}"#.to_string();
        let search = tauri::async_runtime::block_on(workday_request(board.into(), Some(body))).unwrap();
        assert_eq!(search.status, 200, "{}", &search.body[..search.body.len().min(200)]);
        assert!(!search.challenged);
        assert!(search.body.contains("\"total\""));
        let gone = "https://lplfinancial.wd1.myworkdayjobs.com/wday/cxs/lplfinancial/External/job/X/Nope_R0";
        let reply = tauri::async_runtime::block_on(workday_request(gone.into(), None)).unwrap();
        assert_eq!(reply.status, 404);
        assert!(tauri::async_runtime::block_on(workday_request("https://example.com/wday/cxs/x".into(), None)).is_err());
    }

    #[test]
    fn reads_status_body_and_bot_checks() {
        let ok = parse_reply(b"HTTP/2 200\r\ncontent-type: application/json\r\n\r\n{\"total\":1}").unwrap();
        assert_eq!(ok, WorkdayReply { status: 200, body: "{\"total\":1}".into(), challenged: false });
        let check = parse_reply(b"HTTP/2 429\r\nCF-Mitigated: challenge\r\n\r\n<html>").unwrap();
        assert!(check.challenged);
        assert_eq!(check.status, 429);
        let gone = parse_reply(b"HTTP/1.1 404 Not Found\r\n\r\n{\"errorCode\":\"S21\"}").unwrap();
        assert_eq!(gone.status, 404);
        assert!(parse_reply(b"garbage").is_none());
    }
}
