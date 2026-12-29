// Demo mode: synthetic tasks on the island and the pollers pause flag.

use crate::*;
#[tauri::command]
pub fn demo_add_task(app: AppHandle, name: String) {
    let _ = app.emit("demo-add", name);
}

#[tauri::command]
pub fn demo_clear_tasks(app: AppHandle) {
    let _ = app.emit("demo-clear", ());
}

// ── Demo mode pause flag ────────────────────────────────────────────────────

#[tauri::command]
pub fn set_demo_paused(shared: State<'_, Arc<Shared>>, paused: bool) {
    shared.demo_paused.store(paused, Ordering::SeqCst);
}

#[tauri::command]
pub fn get_demo_paused(shared: State<'_, Arc<Shared>>) -> bool {
    shared.demo_paused.load(Ordering::SeqCst)
}
