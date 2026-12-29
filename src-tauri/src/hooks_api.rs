// Commands behind the hooks UI: approval/question answers and the Claude Code
// hook installer (preview / write / uninstall / status line).

use crate::*;
#[tauri::command]
pub fn send_approval_decision(shared: State<'_, Arc<Shared>>, id: String, decision: String) {
    let tx = {
        let mut map = shared.pending.lock().unwrap();
        map.remove(&id)
    };
    if let Some(tx) = tx {
        let resp = match decision.as_str() {
            "deny" => serde_json::json!({"permissionDecision": "deny"}),
            "always" => serde_json::json!({"permissionDecision": "allow", "updatedPermissions": []}),
            _ => serde_json::json!({"permissionDecision": "allow"}),
        };
        let _ = tx.send(resp.to_string());
    }
}

#[tauri::command]
pub fn send_question_answers(shared: State<'_, Arc<Shared>>, id: String, answers: Option<serde_json::Value>) {
    let tx = {
        let mut map = shared.pending.lock().unwrap();
        map.remove(&id)
    };
    if let Some(tx) = tx {
        let resp = match answers {
            Some(a) => serde_json::json!({"permissionDecision": "allow", "updatedInput": {"answers": a}}),
            None => serde_json::json!({"permissionDecision": "ask"}),
        };
        let _ = tx.send(resp.to_string());
    }
}

#[tauri::command]
pub fn preview_claude_hooks() -> Result<serde_json::Value, String> {
    let path = hooks_install::settings_path().ok_or_else(|| "no home dir".to_string())?;
    let bin = hooks_install::hook_binary_path();
    let bin_str = bin.to_string_lossy().to_string();
    let (before, after, diff) = hooks_install::preview(&path, &bin_str)?;
    let installed = hooks_install::is_installed(&path, &bin_str).unwrap_or(false);
    Ok(serde_json::json!({
        "path": path.to_string_lossy(),
        "hook_binary": bin_str,
        "installed": installed,
        "before": before,
        "after": after,
        "diff": diff,
    }))
}

#[tauri::command]
pub fn write_claude_hooks(expected_before: Option<String>) -> Result<serde_json::Value, String> {
    let path = hooks_install::settings_path().ok_or_else(|| "no home dir".to_string())?;
    let bin = hooks_install::hook_binary_path();
    let bin_str = bin.to_string_lossy().to_string();
    let (before, after, _) = hooks_install::preview(&path, &bin_str)?;
    let expected = expected_before
        .as_deref()
        .map(|s| s.as_bytes().to_vec())
        .or_else(|| Some(before.as_bytes().to_vec()));
    let backup = hooks_install::write_settings(&path, &after, expected.as_deref())?;
    Ok(serde_json::json!({
        "path": path.to_string_lossy(),
        "backup": backup.map(|p| p.to_string_lossy().to_string()),
        "written": true,
    }))
}

#[tauri::command]
pub fn uninstall_claude_hooks(expected_before: Option<String>) -> Result<serde_json::Value, String> {
    let path = hooks_install::settings_path().ok_or_else(|| "no home dir".to_string())?;
    let bin = hooks_install::hook_binary_path();
    let bin_str = bin.to_string_lossy().to_string();
    let (before, _, _) = hooks_install::preview(&path, &bin_str)?;
    let (_bytes, mut root) = hooks_install::read_settings(&path)?;
    hooks_install::validate_hooks(&root)?;
    hooks_install::uninstall_from(&mut root);
    let after = serde_json::to_string_pretty(&serde_json::Value::Object(root)).unwrap_or_default();
    let expected = expected_before
        .as_deref()
        .map(|s| s.as_bytes().to_vec())
        .or_else(|| Some(before.as_bytes().to_vec()));
    let backup = hooks_install::write_settings(&path, &after, expected.as_deref())?;
    Ok(serde_json::json!({
        "path": path.to_string_lossy(),
        "backup": backup.map(|p| p.to_string_lossy().to_string()),
        "removed": true,
    }))
}

#[tauri::command]
pub fn status_line_installed() -> bool {
    false
}
