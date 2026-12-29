// Start with the system: keep the island ready after a login without the user
// having to open the app by hand.
//
// One implementation per platform, all writing the same thing: the path of the
// current executable. Nothing here needs admin rights (HKCU on Windows, the
// user's own autostart folder on Linux, a per-user LaunchAgent on macOS).

use std::path::PathBuf;

/// Where the system stores "open this at login" for the current user.
#[cfg(target_os = "windows")]
const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
#[cfg(target_os = "windows")]
const VALUE_NAME: &str = "Dump";

fn executable() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|e| format!("nao consegui achar o dump.exe: {e}"))
}

#[cfg(target_os = "windows")]
pub fn enabled() -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok(run) = hkcu.open_subkey(RUN_KEY) else {
        return false;
    };
    match run.get_value::<String, _>(VALUE_NAME) {
        Ok(value) => {
            let exe = executable().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
            // A stale path (app moved or reinstalled elsewhere) counts as off.
            !exe.is_empty() && value.trim_matches('"').starts_with(exe.trim_matches('"'))
        }
        Err(_) => false,
    }
}

#[cfg(target_os = "windows")]
pub fn set(on: bool) -> Result<(), String> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let run = hkcu
        .open_subkey_with_flags(RUN_KEY, KEY_READ | KEY_WRITE)
        .map_err(|e| format!("nao consegui abrir a chave Run: {e}"))?;

    if on {
        let exe = executable()?;
        let command = format!("\"{}\"", exe.display());
        run.set_value(VALUE_NAME, &command)
            .map_err(|e| format!("nao consegui gravar a entrada de inicializacao: {e}"))?;
    } else if run.get_value::<String, _>(VALUE_NAME).is_ok() {
        run.delete_value(VALUE_NAME)
            .map_err(|e| format!("nao consegui remover a entrada de inicializacao: {e}"))?;
    }
    Ok(())
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn autostart_dir() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    {
        dirs::config_dir().map(|dir| dir.join("autostart"))
    }
    #[cfg(target_os = "macos")]
    {
        dirs::home_dir().map(|dir| dir.join("Library").join("LaunchAgents"))
    }
}

/// The file that marks autostart as on. On macOS and Linux it is the whole
/// entry; removing it is the same as turning the option off.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn entry_path() -> Option<PathBuf> {
    let dir = autostart_dir()?;
    #[cfg(target_os = "linux")]
    let name = "dump.desktop";
    #[cfg(target_os = "macos")]
    let name = "dev.dump.app.plist";
    Some(dir.join(name))
}

#[cfg(target_os = "linux")]
fn entry_body(exe: &std::path::Path) -> String {
    format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name=Dump\n\
         Comment=Seus agentes de IA num cantinho no topo da tela\n\
         Exec=\"{}\"\n\
         Terminal=false\n\
         X-GNOME-Autostart-enabled=true\n",
        exe.display()
    )
}

#[cfg(target_os = "macos")]
fn entry_body(exe: &std::path::Path) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
         <plist version=\"1.0\">\n\
         <dict>\n\
           <key>Label</key><string>dev.dump.app</string>\n\
           <key>ProgramArguments</key>\n\
           <array><string>{}</string></array>\n\
           <key>RunAtLoad</key><true/>\n\
           <key>ProcessType</key><string>Interactive</string>\n\
         </dict>\n\
         </plist>\n",
        exe.display()
    )
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub fn enabled() -> bool {
    entry_path().map(|path| path.exists()).unwrap_or(false)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub fn set(on: bool) -> Result<(), String> {
    let path = entry_path().ok_or_else(|| "sem pasta de configuracao do usuario".to_string())?;
    if on {
        let exe = executable()?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("nao consegui criar {}: {e}", dir.display()))?;
        }
        std::fs::write(&path, entry_body(&exe))
            .map_err(|e| format!("nao consegui gravar {}: {e}", path.display()))?;
    } else if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("nao consegui remover {}: {e}", path.display()))?;
    }
    Ok(())
}

#[tauri::command]
pub fn autostart_status() -> bool {
    enabled()
}

#[tauri::command]
pub fn set_autostart(on: bool) -> Result<bool, String> {
    set(on)?;
    Ok(enabled())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executable_points_to_a_file() {
        let exe = executable().expect("current_exe sempre resolve nos testes");
        assert!(exe.is_file(), "esperava um arquivo, veio {}", exe.display());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn desktop_entry_quotes_the_path() {
        let body = entry_body(std::path::Path::new("/opt/Dump/dump"));
        assert!(body.contains("Exec=\"/opt/Dump/dump\""));
        assert!(body.starts_with("[Desktop Entry]"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launch_agent_has_the_label() {
        let body = entry_body(std::path::Path::new("/Applications/Dump.app"));
        assert!(body.contains("<string>dev.dump.app</string>"));
        assert!(body.contains("RunAtLoad"));
    }
}
