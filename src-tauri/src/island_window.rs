// Island window commands: geometry, display, collapse, drag offsets, file
// ingest and quit.

use crate::*;
#[tauri::command]
pub fn set_island_rect(shared: State<'_, Arc<Shared>>, x: f64, y: f64, w: f64, h: f64) {
    if let Ok(mut hit) = shared.hit.lock() {
        *hit = Rect { x, y, w, h };
    }
}

/// Move the island to the monitor picked in Configurações ("primary" or
/// "monitor-N", the same order the page gets from availableMonitors()).
#[tauri::command]
pub fn set_island_display(app: AppHandle, shared: State<'_, Arc<Shared>>, display: String) -> bool {
    let Some(window) = app.get_webview_window(WIN_LABEL) else {
        return false;
    };
    let monitor = if display == "primary" {
        window.primary_monitor().ok().flatten()
    } else {
        display
            .strip_prefix("monitor-")
            .and_then(|n| n.parse::<usize>().ok())
            .and_then(|i| window.available_monitors().ok().and_then(|ms| ms.get(i).cloned()))
    };
    let Some(m) = monitor else {
        return false;
    };
    let pos = m.position();
    let size = m.size();
    let scale = m.scale_factor();
    if let Ok(mut v) = shared.center_x.lock() {
        *v = (pos.x as f64 + size.width as f64 / 2.0) / scale;
    }
    if let Ok(mut v) = shared.top_y.lock() {
        *v = pos.y as f64 / scale;
    }
    if let Ok(mut v) = shared.scale.lock() {
        *v = scale;
    }
    if let Ok(mut v) = shared.monitor_w.lock() {
        *v = size.width as f64 / scale;
    }
    // The saved drag offset may not fit the new monitor: keep it in range.
    let max_off = drag::max_offset(&shared);
    let saved = offset_of(&shared).clamp(-max_off, max_off);
    set_offset(&shared, saved);
    let w = shared.win_w.lock().map(|v| *v).unwrap_or(PANEL_W);
    let h = shared.win_h.lock().map(|v| *v).unwrap_or(PANEL_H);
    apply_window(&app, &shared, w, h);
    true
}

#[tauri::command]
pub fn set_collapsed(
    app: AppHandle,
    shared: State<'_, Arc<Shared>>,
    collapsed: bool,
    width: Option<f64>,
    height: Option<f64>,
) {
    if collapsed {
        // Folded: wake strip by default, or whatever size the page asks for.
        let w = width.unwrap_or(WAKE_W).max(1.0);
        let h = height.unwrap_or(WAKE_H).max(1.0);
        shared.collapsed.store(true, Ordering::SeqCst);
        apply_window(&app, &shared, w, h);
    } else {
        // Unfolded: the full panel, so the island has room to animate inside it.
        shared.collapsed.store(false, Ordering::SeqCst);
        apply_window(&app, &shared, PANEL_W, PANEL_H);
    }
}

#[tauri::command]
pub fn island_drag_begin(shared: State<'_, Arc<Shared>>) -> Result<drag::DragInfo, String> {
    drag::begin(&shared)
}

#[tauri::command]
pub fn island_center(shared: State<'_, Arc<Shared>>) -> drag::DragInfo {
    drag::center(&shared)
}

#[tauri::command]
pub fn island_offset_info(shared: State<'_, Arc<Shared>>) -> drag::DragInfo {
    drag::info(&shared)
}

#[tauri::command]
pub fn ingest_file(app: AppHandle, path: String) -> Result<IngestResult, String> {
    use std::path::Path;
    let src = Path::new(&path);
    let name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());

    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let inbox = data_dir.join("inbox");
    std::fs::create_dir_all(&inbox).map_err(|e| e.to_string())?;

    let mut dest = inbox.join(&name);
    let mut i = 1u32;
    while dest.exists() {
        let stem = src
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let ext = src
            .extension()
            .map(|s| format!(".{}", s.to_string_lossy()))
            .unwrap_or_default();
        dest = inbox.join(format!("{}_{}{}", stem, i, ext));
        i += 1;
    }

    std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
    let final_name = dest
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or(name);

    Ok(IngestResult {
        name: final_name,
        path: dest.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}
