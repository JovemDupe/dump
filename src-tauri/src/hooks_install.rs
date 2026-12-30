//! Install / preview / uninstall Coucou's hooks in Claude Code's settings.json.
//!
//! Rules (mirroring Coucou's ClaudeSettingsFile):
//!   - never overwrite without a dated backup
//!   - merge, never clobber other tools' hooks
//!   - show a diff before writing
//!   - write only after the caller confirms (stale check on the previewed bytes)
//!   - preserve the file's permissions

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};
use uuid::Uuid;

const NO_MATCHER_EVENTS: &[&str] = &[
    "SessionStart",
    "UserPromptSubmit",
    "Notification",
    "Stop",
    "StopFailure",
    "SessionEnd",
    "SubagentStart",
    "SubagentStop",
    "Interrupt",
];
const DOTSTAR_EVENTS: &[&str] = &["PostToolUse", "PostToolUseFailure", "PermissionRequest"];

pub fn settings_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".claude").join("settings.json"))
}

pub fn hook_binary_path() -> PathBuf {
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("dump.exe"));
    let dir = exe.parent().unwrap_or(Path::new("."));
    let name = if cfg!(windows) {
        "dump-hook.exe"
    } else {
        "dump-hook"
    };
    dir.join(name)
}

pub fn is_ours(cmd: &str) -> bool {
    cmd.contains("dump-hook")
}

fn cmd_string(bin: &str) -> String {
    format!("\"{}\"", bin)
}

pub fn read_settings(path: &Path) -> Result<(Option<Vec<u8>>, Map<String, Value>), String> {
    if !path.exists() {
        return Ok((None, Map::new()));
    }
    let bytes = fs::read(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    if bytes.iter().all(|b| b.is_ascii_whitespace()) {
        return Ok((Some(bytes), Map::new()));
    }
    let v: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("invalid JSON in {}: {e}", path.display()))?;
    match v {
        Value::Object(m) => Ok((Some(bytes), m)),
        _ => Err(format!("unexpected top-level JSON in {}", path.display())),
    }
}

pub fn validate_hooks(root: &Map<String, Value>) -> Result<(), String> {
    if let Some(h) = root.get("hooks") {
        if !h.is_object() {
            return Err("unexpected \"hooks\" shape".into());
        }
        let obj = h.as_object().unwrap();
        for (ev, val) in obj {
            if !val.is_array() {
                return Err(format!("unexpected shape for event {ev}"));
            }
            for g in val.as_array().unwrap() {
                if !g.is_object() {
                    return Err(format!("unexpected group in {ev}"));
                }
                let g = g.as_object().unwrap();
                match g.get("hooks") {
                    Some(Value::Array(_)) => {}
                    _ => return Err(format!("unexpected hooks in {ev}")),
                }
            }
        }
    }
    Ok(())
}

pub fn is_installed(path: &Path, bin: &str) -> Result<bool, String> {
    let (_bytes, root) = read_settings(path)?;
    if let Some(Value::Object(hooks)) = root.get("hooks") {
        for (_ev, val) in hooks {
            if let Some(groups) = val.as_array() {
                for g in groups {
                    if let Some(hs) = g.get("hooks").and_then(|v| v.as_array()) {
                        for h in hs {
                            if let Some(cmd) = h.get("command").and_then(|v| v.as_str()) {
                                if is_ours(cmd) {
                                    return Ok(true);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    let _ = bin;
    Ok(false)
}

pub fn merge_into(root: &mut Map<String, Value>, bin: &str) {
    let hooks = root
        .entry("hooks")
        .or_insert_with(|| Value::Object(Map::new()));
    if !hooks.is_object() {
        *hooks = Value::Object(Map::new());
    }
    let hooks_obj = hooks.as_object_mut().unwrap();
    let cmd = cmd_string(bin);

    for ev in NO_MATCHER_EVENTS {
        ensure_group(hooks_obj, ev, "", &cmd);
    }
    for ev in DOTSTAR_EVENTS {
        ensure_group(hooks_obj, ev, ".*", &cmd);
    }
    merge_bash(hooks_obj, &cmd);
    ensure_group(hooks_obj, "PreToolUse", ".*", &cmd);
}

fn ensure_group(hooks_obj: &mut Map<String, Value>, event: &str, matcher: &str, cmd: &str) {
    let arr = hooks_obj
        .entry(event.to_string())
        .or_insert_with(|| Value::Array(vec![]));
    if !arr.is_array() {
        *arr = Value::Array(vec![]);
    }
    let groups = arr.as_array_mut().unwrap();

    // Drop groups that are entirely ours with the same matcher.
    groups.retain(|g| {
        let Some(obj) = g.as_object() else { return true };
        let m = obj.get("matcher").and_then(|v| v.as_str()).unwrap_or("");
        if m != matcher {
            return true;
        }
        let hooks = obj
            .get("hooks")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let has_other = hooks.iter().any(|h| {
            h.get("command")
                .and_then(|v| v.as_str())
                .map(|c| !is_ours(c))
                .unwrap_or(true)
        });
        has_other
    });

    // Strip our command from mixed groups with the same matcher.
    for g in groups.iter_mut() {
        if let Some(obj) = g.as_object_mut() {
            let m = obj.get("matcher").and_then(|v| v.as_str()).unwrap_or("");
            if m == matcher {
                if let Some(Value::Array(hs)) = obj.get_mut("hooks") {
                    hs.retain(|h| {
                        h.get("command")
                            .and_then(|v| v.as_str())
                            .map(|c| !is_ours(c))
                            .unwrap_or(true)
                    });
                }
            }
        }
    }
    // Drop groups that became empty.
    groups.retain(|g| {
        g.as_object()
            .and_then(|o| o.get("hooks"))
            .and_then(|v| v.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(true)
    });

    // Append our group.
    let mut hook_obj = Map::new();
    hook_obj.insert("type".into(), Value::String("command".into()));
    hook_obj.insert("command".into(), Value::String(cmd.to_string()));
    let mut group = Map::new();
    if !matcher.is_empty() {
        group.insert("matcher".into(), Value::String(matcher.to_string()));
    }
    group.insert("hooks".into(), Value::Array(vec![Value::Object(hook_obj)]));
    groups.push(Value::Object(group));
}

fn merge_bash(hooks_obj: &mut Map<String, Value>, cmd: &str) {
    let arr = hooks_obj
        .entry("PreToolUse".to_string())
        .or_insert_with(|| Value::Array(vec![]));
    if !arr.is_array() {
        *arr = Value::Array(vec![]);
    }
    let groups = arr.as_array_mut().unwrap();

    let mut found = false;
    for g in groups.iter_mut() {
        if let Some(obj) = g.as_object_mut() {
            let m = obj.get("matcher").and_then(|v| v.as_str()).unwrap_or("");
            if m == "Bash" {
                found = true;
                if let Some(Value::Array(hs)) = obj.get_mut("hooks") {
                    hs.retain(|h| {
                        h.get("command")
                            .and_then(|v| v.as_str())
                            .map(|c| !is_ours(c))
                            .unwrap_or(true)
                    });
                    let mut hook_obj = Map::new();
                    hook_obj.insert("type".into(), Value::String("command".into()));
                    hook_obj.insert("command".into(), Value::String(cmd.to_string()));
                    hs.push(Value::Object(hook_obj));
                }
            }
        }
    }
    if !found {
        let mut hook_obj = Map::new();
        hook_obj.insert("type".into(), Value::String("command".into()));
        hook_obj.insert("command".into(), Value::String(cmd.to_string()));
        let mut group = Map::new();
        group.insert("matcher".into(), Value::String("Bash".into()));
        group.insert("hooks".into(), Value::Array(vec![Value::Object(hook_obj)]));
        groups.push(Value::Object(group));
    }
}

pub fn uninstall_from(root: &mut Map<String, Value>) {
    if let Some(Value::Object(hooks_obj)) = root.get_mut("hooks") {
        let mut empty_events = vec![];
        for (ev, val) in hooks_obj.iter_mut() {
            if let Some(groups) = val.as_array_mut() {
                for g in groups.iter_mut() {
                    if let Some(obj) = g.as_object_mut() {
                        if let Some(Value::Array(hs)) = obj.get_mut("hooks") {
                            hs.retain(|h| {
                                h.get("command")
                                    .and_then(|v| v.as_str())
                                    .map(|c| !is_ours(c))
                                    .unwrap_or(true)
                            });
                        }
                    }
                }
                groups.retain(|g| {
                    g.as_object()
                        .and_then(|o| o.get("hooks"))
                        .and_then(|v| v.as_array())
                        .map(|a| !a.is_empty())
                        .unwrap_or(true)
                });
                if groups.is_empty() {
                    empty_events.push(ev.clone());
                }
            }
        }
        for ev in empty_events {
            hooks_obj.remove(&ev);
        }
        if hooks_obj.is_empty() {
            root.remove("hooks");
        }
    }
}

pub fn preview(path: &Path, bin: &str) -> Result<(String, String, String), String> {
    let (_bytes, mut root) = read_settings(path)?;
    validate_hooks(&root)?;
    let before = if path.exists() {
        let b = std::fs::read(path).map_err(|e| e.to_string())?;
        String::from_utf8_lossy(&b).to_string()
    } else {
        String::new()
    };
    merge_into(&mut root, bin);
    let after = serde_json::to_string_pretty(&Value::Object(root)).unwrap_or_default();
    let diff = simple_diff(&before, &after);
    Ok((before, after, diff))
}

fn simple_diff(before: &str, after: &str) -> String {
    let mut out = String::new();
    out.push_str("--- before\n");
    out.push_str("+++ after\n");
    for line in before.lines() {
        out.push_str(&format!("- {line}\n"));
    }
    for line in after.lines() {
        out.push_str(&format!("+ {line}\n"));
    }
    out
}

pub fn write_settings(
    path: &Path,
    new_content: &str,
    expected: Option<&[u8]>,
) -> Result<Option<PathBuf>, String> {
    let current_bytes = if path.exists() {
        Some(fs::read(path).map_err(|e| e.to_string())?)
    } else {
        None
    };

    // Stale check: the file must still be exactly what was previewed.
    match (expected, &current_bytes) {
        (Some(exp), Some(cur)) => {
            if exp != cur.as_slice() {
                return Err("changed".into());
            }
        }
        (Some(_), None) => return Err("changed".into()),
        (None, Some(_)) => return Err("changed".into()),
        (None, None) => {}
    }

    let dir = path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;

    // Dated backup (only when there was an existing file).
    let backup = if let Some(cur) = &current_bytes {
        let bp = unique_backup_path(path);
        fs::write(&bp, cur).map_err(|e| e.to_string())?;
        Some(bp)
    } else {
        None
    };

    // Atomic write via temp file in the same directory.
    let tmp = dir.join(format!(".dump-{}", Uuid::new_v4()));
    fs::write(&tmp, new_content.as_bytes()).map_err(|e| e.to_string())?;

    #[cfg(unix)]
    {
        if let Some(cur) = &current_bytes {
            if let Ok(meta) = fs::metadata(path) {
                let _ = fs::set_permissions(&tmp, meta.permissions());
            }
        } else {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        }
    }

    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok(backup)
}

fn unique_backup_path(path: &Path) -> PathBuf {
    let dir = path.parent().unwrap_or(Path::new("."));
    let ts = format_utc(SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs());
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let base = format!("{name}.bak-{ts}");
    let mut candidate = dir.join(&base);
    let mut i = 1;
    while candidate.exists() {
        candidate = dir.join(format!("{name}.bak-{ts}-{i}"));
        i += 1;
    }
    candidate
}

fn format_utc(ts: u64) -> String {
    let days = (ts / 86400) as i64;
    let rem = (ts % 86400) as u64;
    let h = rem / 3600;
    let m = (rem % 3600) / 60;
    let s = rem % 60;
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mon = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mon <= 2 { y + 1 } else { y };
    format!("{:04}{:02}{:02}-{:02}{:02}{:02}", y, mon, d, h, m, s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    // tempfile may not be a dep; avoid it. Use std::env::temp_dir.
    fn tmpdir() -> PathBuf {
        let p = std::env::temp_dir().join(format!("dump-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn merge_adds_ours_and_keeps_other() {
        let mut root: Map<String, Value> = serde_json::from_str(
            r#"{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"rtk hook claude"}]}]}}"#,
        )
        .unwrap();
        merge_into(&mut root, r"C:\x\dump-hook.exe");
        let hooks = root.get("hooks").unwrap().as_object().unwrap();
        // rtk preserved in Bash group
        let pre = hooks.get("PreToolUse").unwrap().as_array().unwrap();
        let bash = pre.iter().find(|g| g.get("matcher").and_then(|v|v.as_str())==Some("Bash")).unwrap();
        let cmds: Vec<&str> = bash.get("hooks").unwrap().as_array().unwrap().iter()
            .filter_map(|h| h.get("command").and_then(|v| v.as_str())).collect();
        assert!(cmds.iter().any(|c| c.contains("rtk")));
        assert!(cmds.iter().any(|c| c.contains("dump-hook")));
        // .* group added
        assert!(pre.iter().any(|g| g.get("matcher").and_then(|v|v.as_str())==Some(".*")));
        // a no-matcher event added
        assert!(hooks.contains_key("SessionStart"));
    }

    #[test]
    fn uninstall_removes_ours_keeps_other() {
        let mut root: Map<String, Value> = serde_json::from_str(
            r#"{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"rtk hook claude"},{"type":"command","command":"\"C:\\x\\dump-hook.exe\""}]}]}}"#,
        )
        .unwrap();
        uninstall_from(&mut root);
        let hooks = root.get("hooks").unwrap().as_object().unwrap();
        let pre = hooks.get("PreToolUse").unwrap().as_array().unwrap();
        let bash = pre.iter().find(|g| g.get("matcher").and_then(|v|v.as_str())==Some("Bash")).unwrap();
        let cmds: Vec<&str> = bash.get("hooks").unwrap().as_array().unwrap().iter()
            .filter_map(|h| h.get("command").and_then(|v| v.as_str())).collect();
        assert!(cmds.iter().any(|c| c.contains("rtk")));
        assert!(!cmds.iter().any(|c| c.contains("dump-hook")));
    }

    #[test]
    fn idempotent_merge() {
        let mut root: Map<String, Value> = Map::new();
        merge_into(&mut root, r"C:\x\dump-hook.exe");
        merge_into(&mut root, r"C:\x\dump-hook.exe");
        let hooks = root.get("hooks").unwrap().as_object().unwrap();
        let ss = hooks.get("SessionStart").unwrap().as_array().unwrap();
        // exactly one group
        assert_eq!(ss.len(), 1);
        let hs = ss[0].get("hooks").unwrap().as_array().unwrap();
        let ours: Vec<_> = hs.iter().filter(|h| h.get("command").and_then(|v|v.as_str()).map(is_ours).unwrap_or(false)).collect();
        assert_eq!(ours.len(), 1);
    }

    #[test]
    fn write_stale_refused() {
        let dir = tmpdir();
        let path = dir.join("settings.json");
        fs::write(&path, b"{\"model\":\"opus\"}").unwrap();
        let expected = b"{\"model\":\"someone-else\"}".to_vec();
        let r = write_settings(&path, "{\"model\":\"new\"}", Some(&expected));
        assert!(r.is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{\"model\":\"opus\"}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_backup_and_replace() {
        let dir = tmpdir();
        let path = dir.join("settings.json");
        fs::write(&path, b"{\"model\":\"opus\"}").unwrap();
        let cur = fs::read(&path).unwrap();
        let r = write_settings(&path, "{\"model\":\"new\"}", Some(&cur)).unwrap();
        assert!(r.is_some());
        assert_eq!(fs::read(r.unwrap()).unwrap(), cur);
        assert_eq!(fs::read(&path).unwrap(), b"{\"model\":\"new\"}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_rejects_bad() {
        let root: Map<String, Value> = serde_json::from_str(r#"{"hooks":[1,2]}"#).unwrap();
        assert!(validate_hooks(&root).is_err());
        let root: Map<String, Value> = serde_json::from_str(r#"{"hooks":{"PreToolUse":"x"}}"#).unwrap();
        assert!(validate_hooks(&root).is_err());
    }

    #[test]
    fn full_round_trip() {
        let dir = tmpdir();
        let path = dir.join("settings.json");
        fs::write(&path, b"{\"model\":\"opus\",\"hooks\":{\"PreToolUse\":[{\"matcher\":\"Bash\",\"hooks\":[{\"type\":\"command\",\"command\":\"rtk hook claude\"}]}]}}").unwrap();
        let bin = r"C:\x\dump-hook.exe";
        let (before, after, _diff) = preview(&path, bin).unwrap();
        assert!(before.contains("rtk"));
        assert!(after.contains("dump-hook"));
        // write
        let backup = write_settings(&path, &after, Some(before.as_bytes())).unwrap();
        assert!(backup.is_some());
        assert!(is_installed(&path, bin).unwrap());
        // uninstall
        let (before2, _, _) = preview(&path, bin).unwrap();
        let (_b, mut root) = read_settings(&path).unwrap();
        uninstall_from(&mut root);
        let after2 = serde_json::to_string_pretty(&Value::Object(root)).unwrap();
        let backup2 = write_settings(&path, &after2, Some(before2.as_bytes())).unwrap();
        assert!(backup2.is_some());
        assert!(!is_installed(&path, bin).unwrap());
        // rtk preserved
        let content = fs::read_to_string(&path).unwrap();
        assert!(content.contains("rtk"));
        let _ = fs::remove_dir_all(&dir);
    }
}
