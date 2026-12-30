mod autostart;
mod browser;
mod calendar;
mod chat;
mod cursor;
mod desktop;
mod demo;
mod drag;
mod github;
mod hooks_install;
mod hooks_api;
mod island_window;
mod kokoro;
mod media;
mod opencode_go;
mod pilot;
use pilot::PilotOverlay;
mod quick;
// calendar.rs opens links through the crate root; keep that path working.
pub(crate) use quick::open_with_os;
// quick.rs and browser.rs use these process helpers; they now live in chat.rs.
pub(crate) use chat::{command_works, hidden_command};
mod secrets;
mod server;
mod speech;
mod weather;
mod whatsapp;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State};
use tokio::sync::oneshot;

pub const WIN_LABEL: &str = "island";
/// Logical size of the fully unfolded panel (CSS px, matches src/core/layout.ts).
/// Extra height below the tallest view keeps the drag handle pill (which hangs
/// under the island box) inside the window.
pub const PANEL_W: f64 = 720.0;
pub const PANEL_H: f64 = 352.0;
/// Folded window: the invisible strip that wakes the island.
pub const WAKE_W: f64 = 240.0;
pub const WAKE_H: f64 = 6.0;
/// Wake strip inside panel coordinates.
pub const WAKE_X: f64 = (PANEL_W - WAKE_W) / 2.0;
/// Pointer slop around the island's reported hit rect (CSS px).
pub const HIT_MARGIN: f64 = 14.0;
/// Widest island (expanded view), logical px.
pub const EXPANDED_W: f64 = 640.0;
/// Keep at least this much air between the panel window and the monitor side
/// edges while dragging. The window is wider than the island because the side
/// arrows sit in its gutters, so the whole panel is what has to stay on screen.
pub const DRAG_MARGIN: f64 = 12.0;

/// Shared drag-session handshake between the page commands and the drag thread.
pub struct DragCtl {
    pub begin_seq: u64,
    pub center_seq: u64,
    pub start_px: f64,
    pub start_offset: f64,
    pub phase: String,
    pub dragging: bool,
    pub offset: f64,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Serialize)]
pub struct CursorPayload {
    pub x: f64,
    pub y: f64,
    pub inside: bool,
}

#[derive(Clone, Serialize)]
pub struct IngestResult {
    pub name: String,
    pub path: String,
}

pub struct Shared {
    /// Clickable region of the island in panel coordinates, as reported by the page.
    pub hit: Mutex<Rect>,
    /// The native window is currently folded (wake strip or JS-provided closed size).
    pub collapsed: AtomicBool,
    /// Last click-through value handed to the window.
    pub ignoring: AtomicBool,
    /// Last "inside" value sent to the page.
    pub last_inside: AtomicBool,
    /// When true, all background pollers pause (demo recording mode).
    pub demo_paused: AtomicBool,
    /// Logical screen geometry of the monitor that hosts the island.
    pub center_x: Mutex<f64>,
    pub top_y: Mutex<f64>,
    pub scale: Mutex<f64>,
    /// Logical width of the monitor, and horizontal offset of the island from
    /// the monitor centre (logical px, positive = right). Top edge never moves.
    pub monitor_w: Mutex<f64>,
    pub offset_x: Mutex<f64>,
    /// Logical size of the native window as last applied by `apply_window`.
    pub win_w: Mutex<f64>,
    pub win_h: Mutex<f64>,
    /// Drag session handshake (see `drag.rs`).
    pub drag: Mutex<DragCtl>,
    /// Pending approval/question requests waiting for a decision from the page.
    /// Maps request id → oneshot sender for the response JSON.
    pub pending: Mutex<HashMap<String, oneshot::Sender<String>>>,
}

impl Shared {
    fn new() -> Self {
        Self {
            hit: Mutex::new(Rect {
                x: 268.0,
                y: 0.0,
                w: 184.0,
                h: 0.0,
            }),
            collapsed: AtomicBool::new(true),
            ignoring: AtomicBool::new(false),
            last_inside: AtomicBool::new(false),
            demo_paused: AtomicBool::new(false),
            center_x: Mutex::new(0.0),
            top_y: Mutex::new(0.0),
            scale: Mutex::new(1.0),
            monitor_w: Mutex::new(1920.0),
            offset_x: Mutex::new(0.0),
            win_w: Mutex::new(PANEL_W),
            win_h: Mutex::new(PANEL_H),
            drag: Mutex::new(DragCtl {
                begin_seq: 0,
                center_seq: 0,
                start_px: 0.0,
                start_offset: 0.0,
                phase: "idle".to_string(),
                dragging: false,
                offset: 0.0,
            }),
            pending: Mutex::new(HashMap::new()),
        }
    }
}

/// Current horizontal offset of the island from the monitor centre (logical px).
pub fn offset_of(shared: &Shared) -> f64 {
    shared.offset_x.lock().map(|v| *v).unwrap_or(0.0)
}

pub fn set_offset(shared: &Shared, v: f64) {
    if let Ok(mut o) = shared.offset_x.lock() {
        *o = v;
    }
}

/// Resize and reposition the native window at the top of its monitor, honouring
/// the island's horizontal drag offset (the top edge never changes).
pub fn apply_window(app: &AppHandle, shared: &Shared, w: f64, h: f64) {
    let Some(window) = app.get_webview_window(WIN_LABEL) else {
        return;
    };
    let cx = shared.center_x.lock().map(|v| *v).unwrap_or(0.0);
    let top = shared.top_y.lock().map(|v| *v).unwrap_or(0.0);
    let off = offset_of(shared);
    if let Ok(mut v) = shared.win_w.lock() {
        *v = w;
    }
    if let Ok(mut v) = shared.win_h.lock() {
        *v = h;
    }
    if let Err(err) = window.set_size(LogicalSize::new(w, h)) {
        eprintln!("[dump] set_size({w}x{h}) failed: {err}");
    }
    if let Err(err) = window.set_position(LogicalPosition::new(cx + off - w / 2.0, top)) {
        eprintln!("[dump] set_position failed: {err}");
    }
}

/// Toggle click-through only when the wanted value differs from what the window has.
pub fn set_ignore(window: &tauri::WebviewWindow, shared: &Shared, ignore: bool) {
    let prev = shared.ignoring.swap(ignore, Ordering::SeqCst);
    if prev != ignore {
        if let Err(err) = window.set_ignore_cursor_events(ignore) {
            eprintln!("[dump] set_ignore_cursor_events({ignore}) failed: {err}");
        }
    }
}




fn setup_island(app: &AppHandle, shared: &Shared) -> tauri::Result<()> {
    let window = app
        .get_webview_window(WIN_LABEL)
        .expect("window `island` must exist in tauri.conf.json");

    // Top-centre of the primary monitor (fall back to the window's own monitor).
    let monitor = window.primary_monitor()?.or(window.current_monitor()?);
    let (cx, top, scale, monitor_w) = if let Some(m) = monitor {
        let pos = m.position();
        let size = m.size();
        let scale = m.scale_factor();
        (
            pos.x as f64 + size.width as f64 / 2.0,
            pos.y as f64,
            scale,
            size.width as f64 / scale,
        )
    } else {
        (960.0, 0.0, 1.0, 1920.0)
    };
    if let Ok(mut v) = shared.center_x.lock() {
        *v = cx / scale;
    }
    if let Ok(mut v) = shared.top_y.lock() {
        *v = top / scale;
    }
    if let Ok(mut v) = shared.scale.lock() {
        *v = scale;
    }
    if let Ok(mut v) = shared.monitor_w.lock() {
        *v = monitor_w;
    }
    // Restore the horizontal position where the island was last left.
    let max_off = drag::max_offset(shared);
    let saved = drag::load_saved_offset(app).clamp(-max_off, max_off);
    set_offset(shared, saved);

    // Start folded as the small wake strip, click-through until the pointer finds it.
    apply_window(app, shared, WAKE_W, WAKE_H);
    window.set_always_on_top(true)?;
    window.set_ignore_cursor_events(true)?;
    shared.ignoring.store(true, Ordering::SeqCst);
    Ok(())
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let quit = MenuItem::with_id(app, "quit", "Sair do Dump", true, None::<&str>)?;
    let flyout = MenuItem::with_id(app, "flyout", "Mostrar Mochi", true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Abrir ilha", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Configuracoes", true, None::<&str>)?;
    let whatsnew = MenuItem::with_id(app, "whatsnew", "Novidades", true, None::<&str>)?;
    let recap = MenuItem::with_id(app, "recap", "Resumo semanal", true, None::<&str>)?;
    let update = MenuItem::with_id(app, "update", "Verificar atualizações", true, None::<&str>)?;
    let quick = MenuItem::with_id(app, "quick", "Ações rápidas", true, None::<&str>)?;
    let media_prev = MenuItem::with_id(app, "media-prev", "Música: anterior", true, None::<&str>)?;
    let media_play = MenuItem::with_id(app, "media-play", "Música: tocar / pausar", true, None::<&str>)?;
    let media_next = MenuItem::with_id(app, "media-next", "Música: próxima", true, None::<&str>)?;
    let mute = MenuItem::with_id(app, "mute", "Silenciar / ativar som", true, None::<&str>)?;
    let menu = Menu::new(app)?;
    menu.append(&flyout)?;
    menu.append(&open)?;
    menu.append(&settings)?;
    menu.append(&whatsnew)?;
    menu.append(&recap)?;
    menu.append(&update)?;
    menu.append(&quick)?;
    menu.append(&media_prev)?;
    menu.append(&media_play)?;
    menu.append(&media_next)?;
    menu.append(&mute)?;
    menu.append(&quit)?;
    #[cfg(debug_assertions)]
    {
        let demo_add = MenuItem::with_id(app, "demo-add", "Demo: adicionar sessão", true, None::<&str>)?;
        let demo_clear = MenuItem::with_id(app, "demo-clear", "Demo: limpar", true, None::<&str>)?;
        menu.append(&demo_add)?;
        menu.append(&demo_clear)?;
    }
    let mut builder = TrayIconBuilder::with_id("dump-tray")
        .tooltip("Dump")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| {
            match event.id().as_ref() {
                "quit" => app.exit(0),
                "flyout" => {
                    let handle = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = desktop::desktop_mochi_fly_out(handle, Some(true)).await;
                    });
                }
                  "open" => {
                      let _ = app.emit("tray-open", ());
                  }
                  "settings" => {
                      let _ = app.emit("tray-settings", ());
                  }
                  "mute" => {
                      let _ = app.emit("tray-mute", ());
                  }
                  "whatsnew" => {
                      let _ = app.emit("tray-whats-new", ());
                  }
                  "recap" => {
                      let _ = app.emit("tray-recap", ());
                  }
                  "update" => {
                      let _ = app.emit("tray-update", ());
                  }
                  "quick" => {
                      let _ = app.emit("tray-quick", ());
                  }
                  "media-prev" => {
                      media::control(app, "previous", None);
                  }
                  "media-play" => {
                      media::control(app, "playPause", None);
                  }
                  "media-next" => {
                      media::control(app, "next", None);
                  }
                #[cfg(debug_assertions)]
                "demo-add" => {
                    let _ = app.emit("demo-add", "Claude");
                }
                #[cfg(debug_assertions)]
                "demo-clear" => {
                    let _ = app.emit("demo-clear", ());
                }
                _ => {}
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

pub fn island_window_handle(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window("island")
}

pub fn cursor_position() -> Option<(f64, f64)> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
        let mut p = POINT { x: 0, y: 0 };
        let ok = unsafe { GetCursorPos(&mut p) };
        if ok != 0 {
            Some((p.x as f64, p.y as f64))
        } else {
            None
        }
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shared = Arc::new(Shared::new());
    let setup_shared = shared.clone();

    tauri::Builder::default()
        // Voice commands: let the island's WebView2 use the microphone without
        // an extra native prompt. Read-only permissions keep the default answer.
        .on_permission_request(|_webview, kind| {
            use tauri::webview::{PermissionKind, PermissionResponse};
            match kind {
                PermissionKind::Microphone => PermissionResponse::Allow,
                _ => PermissionResponse::Default,
            }
        })
        .manage(shared.clone())
        .manage(Arc::new(PilotOverlay::new()))
        .manage(kokoro::KokoroState::default())
        .manage(browser::BrowserHost::default())
        // Managed before any window exists: the Mochi page asks for it while its
        // webview is still being created (the window is declared in tauri.conf).
        .manage(desktop::new_desktop())
        // First plugin: a second launch must not fight over the global hotkey
        // or the dev port. It reveals the running island and exits.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("island") {
                let _ = w.show();
            }
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    use tauri_plugin_global_shortcut::{Code, Modifiers, ShortcutState};
                    if event.state != ShortcutState::Pressed {
                        return;
                    }
                    let ctrl_shift = Modifiers::CONTROL | Modifiers::SHIFT;
                    let ctrl_alt = Modifiers::CONTROL | Modifiers::ALT;
                    // Island toggle keeps the original Ctrl+Shift+Space.
                    if shortcut.matches(ctrl_shift, Code::Space) {
                        let _ = app.emit("global-toggle", ());
                    } else if shortcut.matches(ctrl_alt, Code::Space) {
                        media::control(app, "playPause", None);
                    } else if shortcut.matches(ctrl_alt, Code::ArrowRight) {
                        media::control(app, "next", None);
                    } else if shortcut.matches(ctrl_alt, Code::ArrowLeft) {
                        media::control(app, "previous", None);
                    } else if shortcut.matches(ctrl_alt, Code::ArrowUp) {
                        media::volume(app, "up", None);
                    } else if shortcut.matches(ctrl_alt, Code::ArrowDown) {
                        media::volume(app, "down", None);
                    } else if shortcut.matches(ctrl_alt, Code::KeyM) {
                        media::volume(app, "mute", None);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            island_window::set_island_rect,
            island_window::set_island_display,
            island_window::set_collapsed,
            island_window::island_drag_begin,
            island_window::island_center,
            island_window::island_offset_info,
            island_window::ingest_file,
            island_window::quit_app,
            hooks_api::send_approval_decision,
            hooks_api::send_question_answers,
            demo::demo_add_task,
            demo::demo_clear_tasks,
            hooks_api::preview_claude_hooks,
            hooks_api::write_claude_hooks,
            hooks_api::uninstall_claude_hooks,
            hooks_api::status_line_installed,
            secrets::set_secret,
            secrets::get_secret,
            secrets::delete_secret,
            github::github_activity,
            github::check_update,
            github::open_release_url,
            weather::weather_locate,
            weather::weather_search,
            weather::weather_report,
            autostart::autostart_status,
            autostart::set_autostart,
            chat::opencode_info,
            chat::opencode_chat,
            chat::pilot_guide_direct,
            pilot::pilot_capture_screen,
            pilot::pilot_zoom_crop,
            pilot::pilot_overlay_show,
            pilot::pilot_overlay_marks,
            pilot::pilot_overlay_clear,
            quick::quick_dirs,
            quick::quick_open,
            quick::quick_clipboard,
            quick::quick_whatsapp,
            whatsapp::whatsapp_send_direct,
            whatsapp::whatsapp_search_contacts,
            demo::set_demo_paused,
            demo::get_demo_paused,
            desktop::desktop_mochi_info,
            desktop::desktop_mochi_fly_out,
            desktop::desktop_mochi_fly_home,
            desktop::desktop_mochi_pick_up,
            desktop::desktop_mochi_carry,
            desktop::desktop_mochi_carry_end,
            desktop::desktop_mochi_set_asleep,
            kokoro::kokoro_speak,
            kokoro::kokoro_warmup,
            kokoro::kokoro_status,
            calendar::calendar_create,
            media::media_state,
            media::media_control,
            media::media_volume,
            opencode_go::opencode_go_usage
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            setup_island(&handle, &setup_shared)?;
            // Voice recognition needs the Windows online-speech consent; turn
            // it on here so the app works right after install.
            speech::enable_online_speech_recognition();
            desktop::setup(&handle);
            setup_tray(app)?;
            browser::start(&handle);
            media::start(handle.clone());
            // Global shortcuts: Ctrl+Shift+Space toggles the island; the music
            // ones use Ctrl+Alt (safe with AltGr on international layouts).
            use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};
            let shortcuts = [
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space),
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::Space),
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::ArrowRight),
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::ArrowLeft),
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::ArrowUp),
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::ArrowDown),
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyM),
            ];
            for shortcut in shortcuts {
                if let Err(err) = app.global_shortcut().register(shortcut) {
                    eprintln!("[dump] global shortcut {shortcut:?} register failed: {err}");
                }
            }
            cursor::spawn(&handle, setup_shared.clone());
            drag::spawn(&handle, setup_shared.clone());
            // Hook socket server on a dedicated tokio runtime.
            let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
            let server_shared = setup_shared.clone();
            let server_handle = handle.clone();
            rt.spawn(async move {
                server::run(server_handle, server_shared).await;
            });
            app.manage(rt);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Dump")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                browser::stop(app_handle);
            }
        });
}
