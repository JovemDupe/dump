// Desktop Mochi: a small transparent window that flies out of the island.
// Minimal port: show/hide + flight animation on Windows, click-through over the
// body, cursor events for the eyes. Full drag-out physics are a follow-up.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "mochi";
pub const SIZE: f64 = 120.0;
const FLIGHT_MS: u64 = 450;
const TICK_MS: u64 = 16;
const PARKED: (f64, f64) = (-32000.0, -32000.0);

#[derive(Default)]
struct Inner {
    shown: bool,
    landed: bool,
    carry: Option<(f64, f64)>, // grab offset
    pos: (f64, f64),
    ignoring: Option<bool>,
}

pub struct Desktop {
    inner: Mutex<Inner>,
    flight: AtomicU64,
    active: AtomicBool,
}

impl Desktop {
    fn new() -> Self {
        Self {
            inner: Mutex::new(Inner::default()),
            flight: AtomicU64::new(0),
            active: AtomicBool::new(false),
        }
    }
}

#[derive(Serialize, Clone)]
struct Cursor {
    x: f64,
    y: f64,
}

/// Mirrors the payload the island already listens for on `desktop-mochi-dropped`.
#[derive(Serialize, Clone)]
struct Dropped {
    from: &'static str,
    home: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInfo {
    mode: &'static str,
    on_desktop: bool,
}

pub fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

// ── Setup ─────────────────────────────────────────────────────────────────────

pub fn new_desktop() -> Arc<Desktop> {
    Arc::new(Desktop::new())
}

pub fn setup(app: &AppHandle) {
    let mut mode_ok = true;
    match create_window(app) {
        Some(win) => {
            let _ = win;
        }
        None => mode_ok = false,
    }
    // Registered on the builder (lib.rs) so it exists before any window loads.
    let desktop = app.state::<Arc<Desktop>>().inner().clone();
    if mode_ok {
        // Parked off-screen until flown out.
        if let Some(win) = window(app) {
            let _ = win.set_position(PhysicalPosition::new(PARKED.0 as i32, PARKED.1 as i32));
        }
    }
    spawn_poll(app.clone(), desktop);
}

fn page_url(app: &AppHandle) -> WebviewUrl {
    #[cfg(debug_assertions)]
    if let Some(mut base) = app.config().build.dev_url.clone() {
        base.set_path("/mochi.html");
        return WebviewUrl::External(base);
    }
    let _ = app;
    WebviewUrl::App("mochi.html".into())
}

fn create_window(app: &AppHandle) -> Option<WebviewWindow> {
    // The window is declared in tauri.conf.json (label "mochi"), so it already
    // exists by the time setup runs. Reuse it instead of building a duplicate.
    if let Some(win) = app.get_webview_window(LABEL) {
        return Some(win);
    }
    let builder = WebviewWindowBuilder::new(app, LABEL, page_url(app))
        .title("Mochi")
        .inner_size(SIZE, SIZE)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .visible(false);
    match builder.build() {
        Ok(win) => Some(win),
        Err(err) => {
            eprintln!("[dump] desktop Mochi window failed: {err}");
            None
        }
    }
}

// ── Geometry helpers ──────────────────────────────────────────────────────────

fn island_anchor(app: &AppHandle) -> Option<(f64, f64, f64)> {
    let win = crate::island_window_handle(app)?;
    let pos = win.outer_position().ok()?;
    let size = win.outer_size().ok()?;
    let scale = win.scale_factor().unwrap_or(1.0);
    Some((pos.x as f64 + size.width as f64 / 2.0, pos.y as f64, scale))
}

fn side(scale: f64) -> f64 {
    SIZE * scale
}

fn ease_in_out(t: f64) -> f64 {
    if t < 0.5 {
        4.0 * t * t * t
    } else {
        1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
    }
}

fn lerp(a: (f64, f64), b: (f64, f64), t: f64) -> (f64, f64) {
    (a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t)
}

fn place(app: &AppHandle, pos: (f64, f64)) {
    if let Some(win) = window(app) {
        let _ = win.set_position(PhysicalPosition::new(pos.0.round() as i32, pos.1.round() as i32));
    }
}

fn show(app: &AppHandle, d: &Desktop, at: (f64, f64)) {
    place(app, at);
    {
        let mut i = d.inner.lock().unwrap();
        i.shown = true;
        i.pos = at;
    }
    if let Some(win) = window(app) {
        let _ = win.show();
        let _ = win.set_always_on_top(true);
    }
    d.active.store(true, Ordering::SeqCst);
    let _ = app.emit_to(LABEL, "desktop-visible", true);
}

fn hide(app: &AppHandle, d: &Desktop) {
    {
        let mut i = d.inner.lock().unwrap();
        i.shown = false;
        i.landed = false;
        i.carry = None;
    }
    d.active.store(false, Ordering::SeqCst);
    if let Some(win) = window(app) {
        let _ = win.hide();
    }
    place(app, PARKED);
    let _ = app.emit_to(LABEL, "desktop-visible", false);
}

// ── Poll thread (Windows) ─────────────────────────────────────────────────────

fn spawn_poll(app: AppHandle, d: Arc<Desktop>) {
    let d2 = d.clone();
    std::thread::spawn(move || {
        loop {
            if !d2.active.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            std::thread::sleep(Duration::from_millis(TICK_MS));
            let carry = d2.inner.lock().unwrap().carry;
            if let Some(grab) = carry {
                // Follow the cursor while dragging.
                if let Some((cx, cy)) = crate::cursor_position() {
                    let pos = (cx - grab.0, cy - grab.1);
                    place(&app, pos);
                    d2.inner.lock().unwrap().pos = pos;
                }
                // The island page only sees the mouseup while the cursor is
                // still over it, and dragging Mochi out of the window is exactly
                // when that stops. Watch the physical button instead, the same
                // way the island drag does, so he can never stay glued to the
                // cursor after the user lets go.
                if cfg!(windows) && !crate::drag::lbutton_down() {
                    {
                        let mut i = d2.inner.lock().unwrap();
                        i.carry = None;
                        i.landed = true;
                    }
                    let _ = app.emit("desktop-mochi-dropped", Dropped { from: "island", home: false });
                }
                continue;
            }
            // Click-through over the body.
            if let Some(win) = window(&app) {
                if let Ok(origin) = win.outer_position() {
                    if let Some((cx, cy)) = crate::cursor_position() {
                        let scale = win.scale_factor().unwrap_or(1.0);
                        let local = ((cx - origin.x as f64) / scale, (cy - origin.y as f64) / scale);
                        let c = SIZE / 2.0;
                        let r = SIZE * 0.24;
                        let dx = local.0 - c;
                        let dy = local.1 - c;
                        let over = dx * dx + dy * dy <= r * r;
                        let want_ignore = !over;
                        let mut i = d2.inner.lock().unwrap();
                        if i.ignoring != Some(want_ignore) {
                            i.ignoring = Some(want_ignore);
                            let _ = win.set_ignore_cursor_events(want_ignore);
                        }
                        if (local.0 - 0.0).abs() >= 0.0 {
                            let _ = win.emit("desktop-cursor", Cursor { x: local.0, y: local.1 });
                        }
                    }
                }
            }
        }
    });
}

// Need cursor_position accessible; reuse windows-sys via crate helper.
// We'll add a pub fn cursor_position to lib.rs.

// ── Commands ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn desktop_mochi_info(app: AppHandle) -> DesktopInfo {
    let d = app.state::<Arc<Desktop>>().inner().clone();
    let on_desktop = d.inner.lock().unwrap().shown;
    DesktopInfo {
        mode: "poll",
        on_desktop,
    }
}

#[tauri::command]
pub async fn desktop_mochi_fly_out(app: AppHandle, anywhere: Option<bool>) -> bool {
    let d = app.state::<Arc<Desktop>>().inner().clone();
    let _ = anywhere;
    let Some((cx, top, scale)) = island_anchor(&app) else {
        return false;
    };
    let size = side(scale);
    let start = (cx - size / 2.0, top);
    let target = (cx + 200.0, top + 400.0);
    {
        let mut i = d.inner.lock().unwrap();
        i.landed = false;
        i.carry = None;
    }
    show(&app, &d, start);
    let _ = app.emit_to(LABEL, "desktop-flight", "out");
    // Flight animation on a thread.
    let app2 = app.clone();
    let d2 = d.clone();
    let token = d.flight.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        let from = start;
        let to = target;
        let steps = (FLIGHT_MS / TICK_MS).max(1);
        for k in 1..=steps {
            if d2.flight.load(Ordering::SeqCst) != token {
                return;
            }
            let t = k as f64 / steps as f64;
            let u = ease_in_out(t);
            let pos = lerp(from, to, u);
            place(&app2, pos);
            d2.inner.lock().unwrap().pos = pos;
            std::thread::sleep(Duration::from_millis(TICK_MS));
        }
        if d2.flight.load(Ordering::SeqCst) == token {
            let mut i = d2.inner.lock().unwrap();
            i.landed = true;
            i.pos = to;
        }
        let _ = app2.emit_to(LABEL, "desktop-flight", "landed");
    });
    true
}

#[tauri::command]
pub async fn desktop_mochi_fly_home(app: AppHandle, forget: Option<bool>) -> bool {
    let d = app.state::<Arc<Desktop>>().inner().clone();
    let _ = forget;
    let shown = d.inner.lock().unwrap().shown;
    if !shown {
        return true;
    }
    let Some((cx, top, scale)) = island_anchor(&app) else {
        hide(&app, &d);
        return true;
    };
    let size = side(scale);
    let to = (cx - size / 2.0, top);
    let from = d.inner.lock().unwrap().pos;
    {
        let mut i = d.inner.lock().unwrap();
        i.landed = false;
        i.carry = None;
    }
    let _ = app.emit_to(LABEL, "desktop-flight", "home");
    let app2 = app.clone();
    let d2 = d.clone();
    let token = d.flight.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        let steps = (FLIGHT_MS / TICK_MS).max(1);
        for k in 1..=steps {
            if d2.flight.load(Ordering::SeqCst) != token {
                return;
            }
            let t = k as f64 / steps as f64;
            let u = ease_in_out(t);
            let pos = lerp(from, to, u);
            place(&app2, pos);
            d2.inner.lock().unwrap().pos = pos;
            std::thread::sleep(Duration::from_millis(TICK_MS));
        }
        if d2.flight.load(Ordering::SeqCst) == token {
            hide(&app2, &d2);
        }
    });
    true
}

#[tauri::command]
pub async fn desktop_mochi_pick_up(app: AppHandle, x: f64, y: f64) -> bool {
    let d = app.state::<Arc<Desktop>>().inner().clone();
    // The island page sends its own cursor coordinates; the window lives in
    // screen space, so the real cursor is the anchor.
    let _ = (x, y);
    let Some((cx, cy)) = crate::cursor_position() else {
        return false;
    };
    let scale = island_anchor(&app).map(|(_, _, s)| s).unwrap_or(1.0);
    let size = side(scale);
    let pos = (cx - size / 2.0, cy - size / 2.0);
    show(&app, &d, pos);
    {
        let mut i = d.inner.lock().unwrap();
        i.landed = false;
        i.pos = pos;
        // Keep the cursor at the center of the mascot while carrying.
        i.carry = Some((size / 2.0, size / 2.0));
    }
    let _ = app.emit_to(LABEL, "desktop-flight", "out");
    true
}

#[tauri::command]
pub async fn desktop_mochi_carry(app: AppHandle, x: f64, y: f64) {
    let d = app.state::<Arc<Desktop>>().inner().clone();
    let _ = (x, y);
    let Some(grab) = d.inner.lock().unwrap().carry else {
        return;
    };
    let Some((cx, cy)) = crate::cursor_position() else {
        return;
    };
    let pos = (cx - grab.0, cy - grab.1);
    place(&app, pos);
    d.inner.lock().unwrap().pos = pos;
}

#[tauri::command]
pub async fn desktop_mochi_carry_end(app: AppHandle, x: f64, y: f64) {
    let d = app.state::<Arc<Desktop>>().inner().clone();
    let _ = (x, y);
    let pos = {
        let mut i = d.inner.lock().unwrap();
        i.carry = None;
        i.landed = true;
        i.pos
    };
    place(&app, pos);
}

#[tauri::command]
pub fn desktop_mochi_set_asleep(app: AppHandle, desktop: State<Arc<Desktop>>, asleep: bool) {
    let _ = (app, desktop, asleep);
}
