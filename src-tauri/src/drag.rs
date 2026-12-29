//! Horizontal drag & reposition for the island along the top of the monitor.
//!
//! The window always stays pinned to the top edge; only its horizontal offset
//! from the monitor centre changes. A dedicated thread polls the pointer at
//! ~120 Hz while a drag is active: rubber-band resistance past the edges,
//! a critically damped follow while dragging, then an inertial glide with a
//! soft spring settle (and a gentle magnetic pull to the centre).

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, LogicalPosition, Manager};

use crate::{offset_of, set_offset, Shared, DRAG_MARGIN, PANEL_W, WIN_LABEL};

#[cfg(windows)]
pub fn cursor_x() -> Option<f64> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut p = POINT { x: 0, y: 0 };
    // SAFETY: GetCursorPos only writes to the POINT we hand it.
    let ok = unsafe { GetCursorPos(&mut p) };
    if ok != 0 {
        Some(p.x as f64)
    } else {
        None
    }
}

#[cfg(not(windows))]
pub fn cursor_x() -> Option<f64> {
    None
}

#[cfg(windows)]
pub fn lbutton_down() -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    // SAFETY: pure query, no pointers.
    let state = unsafe { GetAsyncKeyState(VK_LBUTTON as i32) };
    (state as u16 & 0x8000) != 0
}

#[cfg(not(windows))]
pub fn lbutton_down() -> bool {
    false
}

/// Furthest the panel's centre may travel from the monitor centre (logical px).
/// Bounds the whole 720px window (not just the 640px island box): the side
/// arrows live in its outer gutters, so the window itself must stay on the
/// monitor at all times.
pub fn max_offset(shared: &Shared) -> f64 {
    let monitor_w = shared.monitor_w.lock().map(|v| *v).unwrap_or(1920.0);
    max_offset_for(monitor_w)
}

fn max_offset_for(monitor_w: f64) -> f64 {
    ((monitor_w - PANEL_W) / 2.0 - DRAG_MARGIN).max(0.0)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DragInfo {
    pub offset: f64,
    pub max_offset: f64,
    pub phase: String,
    pub dragging: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DragPayload {
    phase: String,
    offset: f64,
    max_offset: f64,
    velocity: f64,
    overscroll: f64,
    edge: String,
}

pub fn info(shared: &Shared) -> DragInfo {
    let d = shared.drag.lock().unwrap();
    DragInfo {
        offset: offset_of(shared),
        max_offset: max_offset(shared),
        phase: d.phase.clone(),
        dragging: d.dragging,
    }
}

/// Start a drag candidate at the current pointer position. The window only
/// starts moving once the pointer travels past a small threshold, so plain
/// clicks on the handle still behave like clicks.
pub fn begin(shared: &Shared) -> Result<DragInfo, String> {
    let px = cursor_x().ok_or_else(|| "cursor unavailable".to_string())?;
    let cur = offset_of(shared);
    {
        let mut d = shared.drag.lock().unwrap();
        d.begin_seq = d.begin_seq.wrapping_add(1);
        d.start_px = px;
        d.start_offset = cur;
        d.phase = "pressed".to_string();
        d.dragging = false;
    }
    Ok(info(shared))
}

/// Glide back to the exact centre of the monitor.
pub fn center(shared: &Shared) -> DragInfo {
    {
        let mut d = shared.drag.lock().unwrap();
        d.center_seq = d.center_seq.wrapping_add(1);
    }
    info(shared)
}

/// Move the native window so the island stays centred at `cx + pos` (logical px).
pub fn move_island(app: &AppHandle, shared: &Shared, pos: f64) {
    set_offset(shared, pos);
    let Some(win) = app.get_webview_window(WIN_LABEL) else {
        return;
    };
    let cx = shared.center_x.lock().map(|v| *v).unwrap_or(0.0);
    let top = shared.top_y.lock().map(|v| *v).unwrap_or(0.0);
    let w = shared.win_w.lock().map(|v| *v).unwrap_or(PANEL_W);
    if let Err(err) = win.set_position(LogicalPosition::new(cx + pos - w / 2.0, top)) {
        eprintln!("[dump] drag set_position failed: {err}");
    }
}

fn offset_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("island-offset.txt"))
}

pub fn load_saved_offset(app: &AppHandle) -> f64 {
    offset_file(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .unwrap_or(0.0)
}

fn save_offset(app: &AppHandle, v: f64) {
    if let Some(p) = offset_file(app) {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(p, format!("{v:.2}"));
    }
}

/// Rubber-band resistance past a bound: follows 1:1 at first, then asymptotes
/// to (DRAG_MARGIN - 2) past the bound. Those 2px are the arrow's own inset in
/// the window, so even a hard pull past the edge never lifts an arrow off the
/// monitor.
fn rubber(over: f64) -> f64 {
    let span = (DRAG_MARGIN - 2.0).max(0.0);
    span * over / (over + 70.0)
}

fn set_state(shared: &Shared, phase: &str, dragging: bool, pos: f64) {
    let mut d = shared.drag.lock().unwrap();
    d.phase = phase.to_string();
    d.dragging = dragging;
    d.offset = pos;
}

fn emit(app: &AppHandle, phase: &str, pos: f64, vel: f64, max_off: f64) {
    let overscroll = (pos.abs() - max_off).max(0.0);
    let edge = if pos > max_off + 0.05 {
        "right"
    } else if pos < -max_off - 0.05 {
        "left"
    } else {
        ""
    };
    let payload = DragPayload {
        phase: phase.to_string(),
        offset: pos,
        max_offset: max_off,
        velocity: vel,
        overscroll,
        edge: edge.to_string(),
    };
    let _ = app.emit("island-drag", payload);
}

pub fn spawn(app: &AppHandle, shared: Arc<Shared>) {
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("dump-drag".into())
        .spawn(move || run(app, shared));
    if let Err(err) = spawned {
        eprintln!("[dump] could not start drag thread: {err}");
    }
}

fn run(app: AppHandle, shared: Arc<Shared>) {
    let mut seen_begin = 0u64;
    let mut seen_center = 0u64;
    let mut pressed = false;
    let mut dragging = false;
    let mut settling = false;
    let mut center_glide = false;
    let mut had_overscroll = false;
    let mut pos = offset_of(&shared);
    let mut vel = 0.0f64;
    let mut target = pos;
    let mut start_px = 0.0f64;
    let mut start_offset = 0.0f64;
    let mut last_t = Instant::now();
    let mut last_emit = Instant::now() - Duration::from_millis(500);

    loop {
        let (begin_seq, center_seq, cmd_px, cmd_offset) = {
            let d = shared.drag.lock().unwrap();
            (d.begin_seq, d.center_seq, d.start_px, d.start_offset)
        };

        if begin_seq != seen_begin {
            seen_begin = begin_seq;
            pressed = true;
            dragging = false;
            settling = false;
            center_glide = false;
            had_overscroll = false;
            start_px = cmd_px;
            start_offset = cmd_offset;
            // If the island was mid-glide when grabbed, catch it where it is now.
            pos = offset_of(&shared);
            vel = 0.0;
            target = pos;
            last_t = Instant::now();
            set_state(&shared, "pressed", false, pos);
            emit(&app, "pressed", pos, 0.0, max_offset(&shared));
        }

        if center_seq != seen_center {
            seen_center = center_seq;
            if !pressed {
                dragging = false;
                settling = true;
                center_glide = true;
                had_overscroll = false;
                pos = offset_of(&shared);
                vel = 0.0;
                target = 0.0;
                last_t = Instant::now();
                set_state(&shared, "settling", false, pos);
                emit(&app, "settling", pos, 0.0, max_offset(&shared));
            }
        }

        if !pressed && !settling {
            std::thread::sleep(Duration::from_millis(10));
            continue;
        }

        let now = Instant::now();
        let dt = now.duration_since(last_t).as_secs_f64().clamp(0.0005, 0.02);
        last_t = now;
        let max_off = max_offset(&shared);
        let scale = shared.scale.lock().map(|v| *v).unwrap_or(1.0).max(0.5);

        if pressed {
            let px = cursor_x().unwrap_or(start_px);
            let dx = (px - start_px) / scale;
            if !dragging && dx.abs() > 4.0 {
                dragging = true;
                set_state(&shared, "dragging", true, pos);
                emit(&app, "dragging", pos, 0.0, max_off);
                last_emit = now;
            }
            if dragging {
                let raw = start_offset + dx;
                target = if raw > max_off {
                    max_off + rubber(raw - max_off)
                } else if raw < -max_off {
                    -max_off - rubber(-max_off - raw)
                } else {
                    raw
                };
                // Critically damped follow: a touch of weight behind the pointer.
                let omega = 46.0f64;
                let k = omega * omega;
                let c = 2.0 * omega;
                let steps = 2;
                let h = dt / steps as f64;
                for _ in 0..steps {
                    vel += (k * (target - pos) - c * vel) * h;
                    pos += vel * h;
                }
                move_island(&app, &shared, pos);
            }
            if !lbutton_down() {
                if dragging {
                    pressed = false;
                    dragging = false;
                    settling = true;
                    center_glide = false;
                    had_overscroll = pos.abs() > max_off;
                    let release_vel = vel.clamp(-3200.0, 3200.0);
                    // Inertial projection: a flick carries, a slow drop stays put.
                    let mut dest = pos + release_vel * 0.20;
                    if had_overscroll {
                        dest = if pos >= 0.0 { max_off } else { -max_off };
                        vel *= 0.35;
                    } else {
                        if dest > max_off {
                            dest = max_off;
                        }
                        if dest < -max_off {
                            dest = -max_off;
                        }
                        // Gentle magnetic pull to dead centre.
                        if dest.abs() < 24.0 {
                            dest = 0.0;
                        }
                    }
                    target = dest;
                    set_state(&shared, "settling", false, pos);
                    emit(&app, "settling", pos, vel, max_off);
                    last_emit = now;
                } else {
                    pressed = false;
                    settling = false;
                    set_state(&shared, "cancelled", false, pos);
                    emit(&app, "cancelled", pos, 0.0, max_off);
                    continue;
                }
            }
        } else if settling {
            let (omega, zeta) = if center_glide {
                (13.0, 0.86)
            } else if had_overscroll {
                (18.0, 0.72)
            } else {
                (12.5, 0.80)
            };
            let k = omega * omega;
            let c = 2.0 * zeta * omega;
            let steps = 2;
            let h = dt / steps as f64;
            for _ in 0..steps {
                vel += (k * (target - pos) - c * vel) * h;
                pos += vel * h;
            }
            let done = (target - pos).abs() < 0.25 && vel.abs() < 2.0;
            if done {
                pos = target;
                vel = 0.0;
                settling = false;
                move_island(&app, &shared, pos);
                save_offset(&app, pos);
                set_state(&shared, "settled", false, pos);
                emit(&app, "settled", pos, 0.0, max_off);
            } else {
                move_island(&app, &shared, pos);
                if now.duration_since(last_emit).as_millis() >= 16 {
                    last_emit = now;
                    set_state(&shared, "settling", false, pos);
                    emit(&app, "settling", pos, vel, max_off);
                }
            }
        }

        if dragging && now.duration_since(last_emit).as_millis() >= 16 {
            last_emit = now;
            set_state(&shared, "dragging", true, pos);
            emit(&app, "dragging", pos, vel, max_off);
        }

        std::thread::sleep(Duration::from_millis(4));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Panel geometry mirrored from style.css: 640px island centred in the
    /// 720px window, 30px arrows 38px outside the island edges → arrows at
    /// window x 2..32 and 688..718.
    const ARROW_LEFT: f64 = 2.0;
    const ARROW_RIGHT: f64 = 718.0;

    #[test]
    fn panel_and_arrows_stay_on_monitor() {
        for monitor_w in [1366.0_f64, 1920.0, 2560.0, 3440.0] {
            let max_off = max_offset_for(monitor_w);
            let centre = monitor_w / 2.0;
            // Worst cases: settled at the bound, or pulled hard past the edge.
            for extra in [0.0, rubber(40.0), rubber(200.0), rubber(1e9)] {
                let panel_left = centre + max_off + extra - PANEL_W / 2.0;
                let panel_right = panel_left + PANEL_W;
                assert!(panel_left >= 0.0, "monitor {monitor_w}: panel left {panel_left}");
                assert!(panel_right <= monitor_w, "monitor {monitor_w}: panel right {panel_right}");
                assert!(panel_left + ARROW_LEFT >= 0.0, "monitor {monitor_w}: left arrow clipped");
                assert!(panel_left + ARROW_RIGHT <= monitor_w, "monitor {monitor_w}: right arrow clipped");
            }
            // Same check on the left side (symmetric bounds).
            let panel_left = centre - max_off - rubber(1e9) - PANEL_W / 2.0;
            assert!(panel_left + ARROW_LEFT >= 0.0, "monitor {monitor_w}: left arrow clipped (left)");
            assert!(panel_left + ARROW_RIGHT <= monitor_w);
        }
    }

    #[test]
    fn rubber_is_soft_and_bounded() {
        assert!(rubber(0.0) == 0.0);
        assert!(rubber(20.0) < 20.0);
        assert!(rubber(1000.0) <= DRAG_MARGIN - 2.0);
        // Still monotonic: more pull always gives a little more give.
        assert!(rubber(40.0) > rubber(20.0));
    }
}
