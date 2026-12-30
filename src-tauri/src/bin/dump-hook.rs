//! dump-hook — relay used by agent hooks.
//!
//! Reads a JSON payload from stdin, forwards it to the Dump hook socket
//! (Windows named pipe `\\.\pipe\dump-hook`, Unix domain socket in the temp
//! dir), waits for a response (for permission/question requests) and prints it
//! to stdout. Exits immediately (and silently) if Dump is not running, so an
//! agent is never blocked.

use std::io::{Read, Write};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::time::timeout;

#[cfg(windows)]
const PIPE_NAME: &str = r"\\.\pipe\dump-hook";

#[cfg(unix)]
fn socket_path() -> std::path::PathBuf {
    std::env::temp_dir().join("dump-hook.sock")
}

#[cfg(windows)]
async fn connect_client() -> Option<tokio::net::windows::named_pipe::NamedPipeClient> {
    use tokio::net::windows::named_pipe::ClientOptions;
    ClientOptions::new().open(PIPE_NAME).ok()
}

#[cfg(unix)]
async fn connect_client() -> Option<tokio::net::UnixStream> {
    tokio::net::UnixStream::connect(socket_path()).await.ok()
}

#[tokio::main]
async fn main() {
    // Read the whole stdin payload.
    let mut input = String::new();
    if std::io::stdin().read_to_string(&mut input).is_err() {
        return;
    }
    let input = input.trim();
    if input.is_empty() {
        return;
    }

    // Connect with a short timeout; never block the agent.
    let connect = timeout(Duration::from_secs(2), connect_client()).await;
    let mut client = match connect {
        Ok(Some(c)) => c,
        _ => return, // Dump not running: exit 0, no output.
    };

    // Send payload + newline.
    let mut payload = input.to_string();
    if !payload.ends_with('\n') {
        payload.push('\n');
    }
    if client.write_all(payload.as_bytes()).await.is_err() {
        return;
    }
    let _ = client.flush().await;

    // Wait for a response (permission/question) or EOF. The Dump panel holds
    // the request for up to 115 s while the user decides (server.rs
    // HOLD_TIMEOUT); wait a little longer than that so a late click still
    // reaches the agent instead of the relay giving up first.
    const READ_TIMEOUT: Duration = Duration::from_secs(120);
    let mut buf = Vec::with_capacity(1024);
    let mut tmp = [0u8; 1024];
    let read_res = timeout(READ_TIMEOUT, async {
        loop {
            match client.read(&mut tmp).await {
                Ok(0) => break,
                Ok(n) => {
                    buf.extend_from_slice(&tmp[..n]);
                    if buf.contains(&b'\n') {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    })
    .await;

    if read_res.is_ok() && !buf.is_empty() {
        let _ = std::io::stdout().write_all(&buf);
        let _ = std::io::stdout().flush();
    }
}
