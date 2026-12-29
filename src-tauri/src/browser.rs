// Own visible Chrome for Dump, controlled through Playwright MCP.
// - A private Playwright MCP HTTP server runs on loopback.
// - A tiny keeper client holds the shared browser context, so the window stays
//   open after an OpenCode turn ends (Playwright MCP closes it with zero clients).
// - The browser is only opened when the Dump agent first uses a playwright tool.
// - Uses a separate Chrome profile and synthetic mouse/keyboard (no OpenCode
//   Browser extension, no debug infobar, does not touch the user's own Chrome).

use std::io::Write;
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Manager};

pub const MCP_PORT: u16 = 8931;
pub const MCP_URL: &str = "http://127.0.0.1:8931/mcp";
const KEEPER_SOURCE: &str = include_str!("browser_keeper.mjs");

#[derive(Default)]
struct BrowserChildren {
    server: Option<Child>,
    keeper: Option<Child>,
    keeper_stdin: Option<std::process::ChildStdin>,
}

#[derive(Clone, Default)]
pub struct BrowserHost {
    inner: Arc<Mutex<BrowserChildren>>,
}

fn find_node() -> Option<std::path::PathBuf> {
    if let Some(path) = std::env::var_os("DUMP_NODE") {
        let p = std::path::PathBuf::from(path);
        if p.is_file() {
            return Some(p);
        }
    }
    if crate::command_works("node") {
        return Some(std::path::PathBuf::from("node"));
    }
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Some(pf) = std::env::var_os("ProgramFiles") {
        candidates.push(std::path::PathBuf::from(pf).join("nodejs").join("node.exe"));
    }
    if let Some(pf) = std::env::var_os("ProgramFiles(x86)") {
        candidates.push(std::path::PathBuf::from(pf).join("nodejs").join("node.exe"));
    }
    if let Some(local) = dirs::data_local_dir() {
        candidates.push(local.join("Programs").join("nodejs").join("node.exe"));
    }
    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join(".bun").join("bin").join("node.exe"));
    }
    for c in candidates {
        if c.is_file() && crate::command_works(c.to_string_lossy().as_ref()) {
            return Some(c);
        }
    }
    None
}

fn app_root() -> Option<std::path::PathBuf> {
    dirs::data_local_dir().map(|d| d.join("dev.dump.app"))
}

const PLAYWRIGHT_AUTOMATION_FLAG: &str =
    "    if (!browser.launchOptions.args.some((a) => a.includes(\"--disable-blink-features\")))\n      browser.launchOptions.args.push(`--disable-blink-features=AutomationControlled`);";

fn walk_js_files(dir: &std::path::Path, callback: &mut dyn FnMut(&std::path::Path)) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk_js_files(&path, callback);
        } else {
            callback(&path);
        }
    }
}

/// Playwright injects `--disable-blink-features=AutomationControlled`, which recent
/// Chrome versions warn about as an unsupported command-line flag. Remove that
/// injection from the bundled source so the visible browser has no warning bar.
fn patch_playwright_bundle(root: &std::path::Path) {
    let base = root.join("browser-mcp").join("node_modules");
    if !base.is_dir() {
        return;
    }
    walk_js_files(&base, &mut |path| {
        if path.extension().and_then(|e| e.to_str()) != Some("js") {
            return;
        }
        let Ok(content) = std::fs::read_to_string(path) else {
            return;
        };
        if !content.contains(PLAYWRIGHT_AUTOMATION_FLAG) {
            return;
        }
        let patched = content.replace(
            PLAYWRIGHT_AUTOMATION_FLAG,
            "    // Dump: never inject --disable-blink-features=AutomationControlled; recent Chrome builds warn about that unsupported flag.",
        );
        let _ = std::fs::write(path, patched);
    });
}

fn cleanup_stale_browser_host() {
    let me = std::process::id();
    let script = format!(r#"$me = {me}; Get-CimInstance Win32_Process | Where-Object {{ ($_.Name -eq 'node.exe' -and ($_.CommandLine -match 'browser-mcp\\node_modules\\@playwright\\mcp\\cli\.js' -or $_.CommandLine -match 'browser-keeper\.mjs')) -or ($_.Name -eq 'chrome.exe' -and $_.CommandLine -match 'browser-profile' -and $_.CommandLine -notmatch '--type=') }} | ForEach-Object {{ $parent = Get-Process -Id $_.ParentProcessId -ErrorAction SilentlyContinue; if (-not $parent -or $parent.ProcessName -ne 'dump') {{ try {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop }} catch {{}} }} }}"#, me = me);
    let _ = crate::hidden_command("powershell")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script])
        .status();
}

fn write_keeper_script(root: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
    let script = root.join("browser-keeper.mjs");
    if std::fs::read_to_string(&script).ok().as_deref() != Some(KEEPER_SOURCE) {
        std::fs::write(&script, KEEPER_SOURCE)?;
    }
    Ok(script)
}

pub fn start(app: &AppHandle) {
    cleanup_stale_browser_host();
    let Some(root) = app_root() else {
        return;
    };
    let cli = root
        .join("browser-mcp")
        .join("node_modules")
        .join("@playwright")
        .join("mcp")
        .join("cli.js");
    let Some(node) = find_node() else {
        eprintln!("[dump] browser host: node.exe não encontrado");
        return;
    };
    if !cli.is_file() {
        eprintln!("[dump] browser host: Playwright MCP não instalado em {}", cli.to_string_lossy());
        return;
    }
    if let Err(err) = std::fs::create_dir_all(&root) {
        eprintln!("[dump] browser host: não consegui preparar a pasta ({err})");
        return;
    }
    patch_playwright_bundle(&root);
    let script = match write_keeper_script(&root) {
        Ok(p) => p,
        Err(err) => {
            eprintln!("[dump] browser host: não consegui escrever o keeper ({err})");
            return;
        }
    };

    let Some(state) = app.try_state::<BrowserHost>() else {
        return;
    };
    let Ok(mut guard) = state.inner.lock() else {
        return;
    };
    if guard.server.is_some() {
        return;
    }

    let profile = root.join("browser-profile");
    let log_dir = root.join("browser-mcp");
    let _ = std::fs::create_dir_all(&log_dir);
    let server_log = std::fs::File::create(log_dir.join("server.log")).ok();
    let server_err = std::fs::File::create(log_dir.join("server.err")).ok();

    let mut server_cmd = crate::hidden_command(node.to_string_lossy().as_ref());
    server_cmd
        .arg(&cli)
        .args(["--port", &MCP_PORT.to_string(), "--host", "127.0.0.1", "--browser", "chrome", "--user-data-dir"])
        .arg(&profile)
        .arg("--shared-browser-context")
        .stdin(Stdio::null());
    match (server_log, server_err) {
        (Some(out), Some(err)) => {
            server_cmd.stdout(Stdio::from(out)).stderr(Stdio::from(err));
        }
        _ => {
            server_cmd.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }
    match server_cmd.spawn() {
        Ok(child) => guard.server = Some(child),
        Err(err) => {
            eprintln!("[dump] browser host: falha ao iniciar Playwright MCP ({err})");
            return;
        }
    }

    let keeper_log = log_dir.join("keeper.log");
    let mut keeper_cmd = crate::hidden_command(node.to_string_lossy().as_ref());
    keeper_cmd
        .arg(&script)
        .arg(MCP_PORT.to_string())
        .arg(&keeper_log)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    match keeper_cmd.spawn() {
        Ok(mut child) => {
            guard.keeper_stdin = child.stdin.take();
            guard.keeper = Some(child);
        }
        Err(err) => eprintln!("[dump] browser host: falha ao iniciar keeper ({err})"),
    }
    eprintln!(
        "[dump] browser host started: mcp={} keeper={}",
        guard.server.is_some(),
        guard.keeper.is_some()
    );
}

/// True while the child is running. `try_wait` reaps an exited process, so a
/// dead keeper/server is detected instead of being trusted forever.
fn alive(child: &mut Option<Child>) -> bool {
    match child.as_mut() {
        Some(c) => matches!(c.try_wait(), Ok(None)),
        None => false,
    }
}

fn stop_locked(guard: &mut BrowserChildren) {
    // Keeper first so its shared browser client is released, then the server.
    if let Some(mut child) = guard.keeper.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    guard.keeper_stdin = None;
    if let Some(mut child) = guard.server.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Ask the keeper to hold the shared Playwright browser (called when the agent
/// actually uses a playwright browser tool, so no blank window opens at launch).
pub fn ensure_held(app: &AppHandle) {
    let Some(state) = app.try_state::<BrowserHost>() else {
        return;
    };
    let Ok(mut guard) = state.inner.lock() else {
        return;
    };
    // Recovery: the keeper (or the MCP server) can crash or be killed while the
    // app runs. Detect it and relaunch the pair instead of writing to a dead pipe.
    if !alive(&mut guard.server) || !alive(&mut guard.keeper) {
        stop_locked(&mut guard);
        drop(guard);
        start(app);
        let Ok(guard2) = state.inner.lock() else {
            return;
        };
        guard = guard2;
    }
    if let Some(stdin) = guard.keeper_stdin.as_mut() {
        if stdin.write_all(b"acquire\n").is_err() || stdin.flush().is_err() {
            // Pipe closed between the liveness check and the write: drop it so
            // the next call restarts cleanly.
            guard.keeper_stdin = None;
        }
    }
}

pub fn stop(app: &AppHandle) {
    let Some(state) = app.try_state::<BrowserHost>() else {
        return;
    };
    let Ok(mut guard) = state.inner.lock() else {
        return;
    };
    stop_locked(&mut guard);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alive_detects_a_finished_child() {
        let mut cmd = if cfg!(windows) {
            let mut c = std::process::Command::new("cmd");
            c.args(["/C", "exit 0"]);
            c
        } else {
            let mut c = std::process::Command::new("sh");
            c.args(["-c", "exit 0"]);
            c
        };
        let child = cmd.spawn().expect("spawn helper process");
        let mut slot = Some(child);
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!alive(&mut slot), "finished child must not look alive");
        stop_locked(&mut BrowserChildren { server: None, keeper: slot, keeper_stdin: None });
    }
}
