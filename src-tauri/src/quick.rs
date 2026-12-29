// Quick actions: open folders/sites/apps and read the clipboard.

use serde::Serialize;

use crate::hidden_command;
#[derive(Clone, Serialize)]
pub struct QuickDirs {
    pub home: String,
    pub desktop: String,
    pub downloads: String,
    pub documents: String,
}

fn fallback_dir(dir: Option<std::path::PathBuf>, home: &std::path::Path, sub: &str) -> String {
    match dir {
        Some(p) => p.to_string_lossy().to_string(),
        None if !home.as_os_str().is_empty() => home.join(sub).to_string_lossy().to_string(),
        None => String::new(),
    }
}

#[tauri::command]
pub fn quick_dirs() -> QuickDirs {
    let home = dirs::home_dir().unwrap_or_default();
    QuickDirs {
        home: home.to_string_lossy().to_string(),
        desktop: fallback_dir(dirs::desktop_dir(), &home, "Desktop"),
        downloads: fallback_dir(dirs::download_dir(), &home, "Downloads"),
        documents: fallback_dir(dirs::document_dir(), &home, "Documents"),
    }
}

fn has_scheme(target: &str) -> bool {
    match target.find(':') {
        Some(idx) if idx > 1 => {
            let scheme = &target[..idx];
            scheme.starts_with(|c: char| c.is_ascii_alphabetic())
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
        }
        _ => false,
    }
}

fn has_allowed_scheme(target: &str) -> bool {
    let lower = target.to_ascii_lowercase();
    lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:")
        || lower.starts_with("tel:")
        || lower.starts_with("whatsapp:")
}

#[cfg(target_os = "windows")]
pub(crate) fn open_with_os(target: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let verb = wide("open");
    let path = wide(target);
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            path.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if result as isize > 32 {
        Ok(())
    } else {
        Err(format!("não foi possível abrir \"{target}\""))
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn open_with_os(target: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(target).status();
    #[cfg(not(target_os = "macos"))]
    let status = std::process::Command::new("xdg-open").arg(target).status();
    match status {
        Ok(s) if s.success() => Ok(()),
        _ => Err(format!("não foi possível abrir \"{target}\"")),
    }
}

#[tauri::command]
pub fn quick_open(target: String) -> Result<(), String> {
    let raw = target.trim().to_string();
    if raw.is_empty() {
        return Err("informe um caminho, site ou app".to_string());
    }
    let mut expanded = raw.clone();
    if raw == "~" {
        if let Some(home) = dirs::home_dir() {
            expanded = home.to_string_lossy().to_string();
        }
    } else if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        if let Some(home) = dirs::home_dir() {
            expanded = home.join(rest).to_string_lossy().to_string();
        }
    }
    let path = std::path::Path::new(&expanded);
    if !path.exists() && has_scheme(&expanded) {
        if !has_allowed_scheme(&expanded) {
            return Err("protocolo não permitido".to_string());
        }
        if expanded.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("endereço inválido".to_string());
        }
    }
    open_with_os(&expanded)
}

#[tauri::command]
pub fn quick_clipboard() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let out = hidden_command("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err("não foi possível ler a área de transferência".to_string());
        }
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if text.is_empty() {
            return Err("área de transferência vazia".to_string());
        }
        Ok(text)
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("área de transferência disponível só no Windows".to_string())
    }
}

fn pct_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// Open WhatsApp: try the native app (`whatsapp://send`) first, fall back to
/// the browser (`https://wa.me/`). Returns "app" or "browser" for the status line.
#[tauri::command]
pub fn quick_whatsapp(text: String, phone: Option<String>) -> Result<String, String> {
    let text = text.trim().to_string();
    // Digits only; empty means "open WhatsApp without a specific chat".
    let digits: String = phone
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect();
    let app_url = match (digits.is_empty(), text.is_empty()) {
        (true, true) => "whatsapp://send".to_string(),
        (true, false) => format!("whatsapp://send?text={}", pct_encode(&text)),
        (false, true) => format!("whatsapp://send?phone={digits}"),
        (false, false) => format!("whatsapp://send?phone={digits}&text={}", pct_encode(&text)),
    };
    if open_with_os(&app_url).is_ok() {
        return Ok("app".to_string());
    }
    let web_url = match (digits.is_empty(), text.is_empty()) {
        (true, true) => "https://wa.me/".to_string(),
        (true, false) => format!("https://wa.me/?text={}", pct_encode(&text)),
        (false, true) => format!("https://wa.me/{digits}"),
        (false, false) => format!("https://wa.me/{digits}?text={}", pct_encode(&text)),
    };
    open_with_os(&web_url).map(|_| "browser".to_string())
}
