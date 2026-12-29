//! Local hook socket server (Windows named pipe / Unix domain socket). Accepts
//! JSON lines from the `dump-hook` relay, emits them to the page, and holds the
//! connection open for permission/question requests until the user decides (or
//! a timeout fires).

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::time::timeout;

use crate::Shared;

#[cfg(windows)]
const PIPE_NAME: &str = r"\\.\pipe\dump-hook";

/// Per-user socket path for the Unix fallback (macOS/Linux).
#[cfg(unix)]
fn socket_path() -> std::path::PathBuf {
    std::env::temp_dir().join("dump-hook.sock")
}
const MAX_PAYLOAD: usize = 1_048_576;
const RECV_TIMEOUT: Duration = Duration::from_secs(5);
const HOLD_TIMEOUT: Duration = Duration::from_secs(115);

#[cfg(windows)]
pub async fn run(app: AppHandle, shared: Arc<Shared>) {
    use tokio::net::windows::named_pipe::ServerOptions;

    let mut first = true;
    loop {
        let mut opts = ServerOptions::new();
        if !first {
            let _ = opts.first_pipe_instance(false);
        }
        first = false;

        let server = match opts.create(PIPE_NAME) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[dump] create pipe failed: {e}");
                tokio::time::sleep(Duration::from_millis(500)).await;
                first = true;
                continue;
            }
        };

        if let Err(e) = server.connect().await {
            eprintln!("[dump] pipe connect failed: {e}");
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        }

        let app = app.clone();
        let shared = shared.clone();
        tokio::spawn(async move {
            handle_client(server, app, shared).await;
        });
    }
}

#[cfg(unix)]
pub async fn run(app: AppHandle, shared: Arc<Shared>) {
    use std::os::unix::fs::PermissionsExt;

    let path = socket_path();
    // A crashed run leaves the socket file behind; bind would fail on it.
    let _ = std::fs::remove_file(&path);
    let listener = match tokio::net::UnixListener::bind(&path) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[dump] bind {} failed: {e}", path.display());
            return;
        }
    };
    // The payload can carry private messages: keep the socket user-only.
    let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                let app = app.clone();
                let shared = shared.clone();
                tokio::spawn(async move {
                    handle_client(stream, app, shared).await;
                });
            }
            Err(e) => {
                eprintln!("[dump] accept failed: {e}");
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    }
}

async fn handle_client<S>(mut pipe: S, app: AppHandle, shared: Arc<Shared>)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    // Read one newline-terminated message, up to MAX_PAYLOAD bytes.
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let read_res = timeout(RECV_TIMEOUT, async {
        loop {
            if buf.len() >= MAX_PAYLOAD {
                return Err(());
            }
            let n = pipe.read(&mut tmp).await.map_err(|_| ())?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
            if buf.contains(&b'\n') {
                break;
            }
        }
        Ok(())
    })
    .await;

    if read_res.is_err() || read_res.unwrap().is_err() {
        return;
    }

    let text = String::from_utf8_lossy(&buf);
    let line = text.lines().next().unwrap_or("").trim();
    if line.is_empty() {
        return;
    }

    let mut payload: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(_) => return,
    };

    // Validate coucou_agent: clear it if invalid.
    let raw_agent = payload
        .get("coucou_agent")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if !raw_agent.is_empty() && validate_agent(&raw_agent).is_none() {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("coucou_agent".into(), Value::String(String::new()));
        }
    }
    let coucou_agent = payload
        .get("coucou_agent")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let event_name = payload
        .get("hook_event_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let tool_name = payload
        .get("tool_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let hold = is_hold_event(&event_name, &tool_name, &coucou_agent, &payload);

    let id = uuid::Uuid::new_v4().to_string();

    let event = serde_json::json!({"id": id, "payload": payload});
    let _ = app.emit("hook-event", event);

    if hold {
        let (tx, rx) = tokio::sync::oneshot::channel::<String>();
        {
            let mut map = shared.pending.lock().unwrap();
            map.insert(id.clone(), tx);
        }

        // Wait for a decision, a hang-up, or the safety timeout.
        let mut response: Option<String> = None;
        tokio::select! {
            res = timeout(HOLD_TIMEOUT, rx) => {
                match res {
                    Ok(Ok(r)) => { response = Some(r); }
                    _ => { response = Some(String::from("{\"permissionDecision\":\"ask\"}")); }
                }
            }
            _ = async {
                let mut b = [0u8; 1];
                loop {
                    match pipe.read(&mut b).await {
                        Ok(0) | Err(_) => break,
                        _ => {}
                    }
                }
            } => {
                // Client closed (handled in terminal): do not write.
            }
        }

        {
            let mut map = shared.pending.lock().unwrap();
            map.remove(&id);
        }

        if let Some(resp) = response {
            let _ = pipe.write_all(resp.as_bytes()).await;
            let _ = pipe.write_all(b"\n").await;
            let _ = pipe.flush().await;
        }
    } else if event_name == "PermissionRequest" {
        // External agents (and AskUserQuestion) get "ask" immediately.
        let _ = pipe
            .write_all(b"{\"permissionDecision\":\"ask\"}\n")
            .await;
        let _ = pipe.flush().await;
    }
    // Otherwise just close the pipe (EOF) — the relay exits.
}

fn validate_agent(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > 24 || raw == "claude" {
        return None;
    }
    for c in raw.chars() {
        let ok = c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
        if !ok {
            return None;
        }
    }
    Some(raw.to_string())
}

fn is_hold_event(event_name: &str, tool_name: &str, coucou_agent: &str, payload: &Value) -> bool {
    if event_name == "PreToolUse" && tool_name == "AskUserQuestion" {
        return true;
    }
    if event_name == "PermissionRequest" {
        if tool_name == "AskUserQuestion" {
            return false;
        }
        let is_external = !coucou_agent.is_empty()
            && coucou_agent != "claude"
            && validate_agent(coucou_agent).is_some();
        if is_external {
            // Codex/Copilot/Muse/Hermes use the card; other external agents ask in terminal.
            return coucou_agent == "codex"
                || coucou_agent == "copilot"
                || coucou_agent == "muse"
                || coucou_agent == "hermes";
        }
        // Claude Code itself (and Cursor/VS Code/terminal) use the card.
        return true;
    }
    // AskUserQuestion via --ask arrives as PreToolUse with coucou_kind.
    if payload.get("coucou_kind").and_then(|v| v.as_str()) == Some("ask_user_question") {
        return true;
    }
    false
}
