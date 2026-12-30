//! Confirm a Google Calendar event in the already-open browser tab.
//!
//! The event is opened in the default browser (Chrome/Edge) with every field
//! pre-filled by the official Google Calendar template URL. To finish it the
//! way WhatsApp sends directly, a tiny UI Automation helper (PowerShell) waits
//! for the event edit page, checks the title field and invokes the "Salvar"
//! button. If the browser cannot be driven, the page simply stays open for the
//! user to click Salvar manually.

use base64::Engine as _;
use serde::Serialize;

const UIA_SCRIPT: &str = include_str!("calendar_uia.ps1");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarCreateResult {
    pub saved: bool,
    pub detail: String,
}

#[tauri::command]
pub async fn calendar_create(title: String, url: String) -> Result<CalendarCreateResult, String> {
    let url = url.trim().to_string();
    if !url.starts_with("https://calendar.google.com/") {
        return Err("Endereço do Google Calendar inválido.".to_string());
    }
    let clean_title: String = title.trim().chars().take(120).collect();
    let clean_title = if clean_title.is_empty() {
        "Evento".to_string()
    } else {
        clean_title
    };

    // Open the prefilled event in the default browser (new tab in the running Chrome).
    crate::open_with_os(&url).map_err(|_| "Não consegui abrir o navegador.".to_string())?;

    tauri::async_runtime::spawn_blocking(move || -> Result<CalendarCreateResult, String> {
        let root = dirs::data_local_dir()
            .ok_or_else(|| "Sem pasta de dados do aplicativo.".to_string())?
            .join("dev.dump.app");
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        let script = root.join("calendar_uia.ps1");
        if std::fs::read_to_string(&script).ok().as_deref() != Some(UIA_SCRIPT) {
            std::fs::write(&script, UIA_SCRIPT).map_err(|e| e.to_string())?;
        }
        let title_b64 = base64::engine::general_purpose::STANDARD.encode(clean_title.as_bytes());
        let out = crate::hidden_command("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(&script)
            .args(["-TitleB64", &title_b64, "-StartTimeoutSec", "12", "-SaveTimeoutSec", "10"])
            .output()
            .map_err(|e| format!("Não consegui preparar a confirmação no navegador: {e}"))?;
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let code = out.status.code().unwrap_or(-1);
        let clicked = stdout.contains("CLICKED");
        let saved = code == 0 && stdout.contains("SAVED");
        let detail = if saved {
            "Evento salvo no Google Calendar.".to_string()
        } else if stdout.contains("TIMEOUT_NOT_SAVED") {
            "Cliquei em Salvar, mas o Google Calendar não confirmou o salvamento a tempo — confira no navegador.".to_string()
        } else if stdout.contains("TIMEOUT_NO_PAGE") {
            "O Google Calendar não abriu a página do evento no navegador a tempo.".to_string()
        } else if stdout.contains("TIMEOUT_NO_BUTTON") || stdout.contains("TIMEOUT_NO_TITLE") {
            "Abri o evento no navegador, mas não encontrei o botão Salvar daquele evento.".to_string()
        } else if stdout.contains("ERR_INVOKE") {
            "Não consegui clicar em Salvar no navegador.".to_string()
        } else if stdout.contains("ERR_UIA") || stdout.contains("ERR_TITLE") {
            "Não consegui usar a automação do navegador neste PC.".to_string()
        } else if clicked {
            "Cliquei em Salvar, mas não confirmei o salvamento — confira no navegador.".to_string()
        } else {
            format!("Não consegui confirmar o evento automaticamente (código {code}).")
        };
        Ok(CalendarCreateResult { saved, detail })
    })
    .await
    .map_err(|e| e.to_string())?
}
