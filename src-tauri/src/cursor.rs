//! Global cursor poll: click-through hit-testing, wake-strip detection and
//! pointer events for the page.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use crate::{
    apply_window, offset_of, set_ignore, CursorPayload, Shared, HIT_MARGIN, PANEL_H, PANEL_W, WAKE_H,
    WAKE_W, WAKE_X, WIN_LABEL,
};

#[cfg(windows)]
fn cursor_position() -> Option<(f64, f64)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut p = POINT { x: 0, y: 0 };
    // SAFETY: GetCursorPos only writes to the POINT we hand it.
    let ok = unsafe { GetCursorPos(&mut p) };
    if ok != 0 {
        Some((p.x as f64, p.y as f64))
    } else {
        None
    }
}

#[cfg(not(windows))]
fn cursor_position() -> Option<(f64, f64)> {
    None
}

pub fn spawn(app: &AppHandle, shared: Arc<Shared>) {
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("dump-cursor".into())
        .spawn(move || run_loop(app, shared));
    if let Err(err) = spawned {
        eprintln!("[dump] could not start cursor thread: {err}");
    }
}

fn run_loop(app: AppHandle, shared: Arc<Shared>) {
    let mut tick: u64 = 0;
    loop {
        // Poll faster while the island is open so hover and click-through feel instant.
        let folded = shared.collapsed.load(Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(if folded { 30 } else { 16 }));

        let Some(window) = app.get_webview_window(WIN_LABEL) else {
            continue;
        };
        let Some((px, py)) = cursor_position() else {
            continue;
        };
        let scale = shared.scale.lock().map(|v| *v).unwrap_or(1.0);
        let cx = shared.center_x.lock().map(|v| *v).unwrap_or(0.0);
        let top = shared.top_y.lock().map(|v| *v).unwrap_or(0.0);
        let off = offset_of(&shared);
        // Cursor in panel coordinates (0..720, 0..352), CSS px, relative to the
        // island frame (which slides horizontally with the drag offset).
        let x = px / scale - (cx + off - PANEL_W / 2.0);
        let y = py / scale - top;

        if shared.collapsed.load(Ordering::SeqCst) {
            let on_wake = x >= WAKE_X && x <= WAKE_X + WAKE_W && y >= 0.0 && y <= WAKE_H;
            if on_wake {
                // The pointer found the folded strip: unfold, stop being click-through,
                // and wake the page. From here on the page drives the FSM.
                shared.collapsed.store(false, Ordering::SeqCst);
                apply_window(&app, &shared, PANEL_W, PANEL_H);
                set_ignore(&window, &shared, false);
                shared.last_inside.store(true, Ordering::SeqCst);
                let _ = app.emit("wake", ());
            }
            continue;
        }

        tick = tick.wrapping_add(1);
        let hit = shared.hit.lock().map(|r| *r).unwrap_or_default();
        let inside = x >= hit.x - HIT_MARGIN
            && x <= hit.x + hit.w + HIT_MARGIN
            && y >= hit.y - HIT_MARGIN
            && y <= hit.y + hit.h + HIT_MARGIN;

        set_ignore(&window, &shared, !inside);
        let was = shared.last_inside.swap(inside, Ordering::SeqCst);
        // Inside: feed the page ~30 Hz so the eyes can follow the pointer.
        // Outside: one event tells it the pointer left; nothing more until it returns.
        if inside {
            if tick % 2 == 0 {
                let _ = app.emit("cursor", CursorPayload { x, y, inside });
            }
        } else if was {
            let _ = app.emit("cursor", CursorPayload { x, y, inside });
        }
    }
}
