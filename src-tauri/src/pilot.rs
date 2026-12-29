// Pilot: screen capture, zoom crop and the guide overlay (never clicks).

use serde::Serialize;

use crate::*;
// ── Pilot Phase A: screen capture (see the screen; never clicks) ────────────

#[derive(Clone, Serialize)]
pub struct PilotCapture {
    pub data_url: String,
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub bytes: usize,
}

#[cfg(target_os = "windows")]
fn capture_screen_bgra() -> Result<(u32, u32, Vec<u8>), String> {
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS,
        SRCCOPY,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};
    unsafe {
        let w = GetSystemMetrics(SM_CXSCREEN);
        let h = GetSystemMetrics(SM_CYSCREEN);
        if w <= 0 || h <= 0 {
            return Err("não consegui medir a tela".to_string());
        }
        let screen = GetDC(std::ptr::null_mut());
        if screen.is_null() {
            return Err("não consegui acessar a tela".to_string());
        }
        let mem = CreateCompatibleDC(screen);
        if mem.is_null() {
            ReleaseDC(std::ptr::null_mut(), screen);
            return Err("não consegui preparar a captura".to_string());
        }
        let bmp = CreateCompatibleBitmap(screen, w, h);
        if bmp.is_null() {
            DeleteDC(mem);
            ReleaseDC(std::ptr::null_mut(), screen);
            return Err("não consegui criar o bitmap da tela".to_string());
        }
        let old = SelectObject(mem, bmp);
        let copied = BitBlt(mem, 0, 0, w, h, screen, 0, 0, SRCCOPY | CAPTUREBLT);
        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader.biSize = std::mem::size_of::<windows_sys::Win32::Graphics::Gdi::BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = w;
        bmi.bmiHeader.biHeight = -h; // top-down
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;
        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
        let lines = GetDIBits(
            mem,
            bmp,
            0,
            h as u32,
            buf.as_mut_ptr() as *mut _,
            &mut bmi,
            DIB_RGB_COLORS,
        );
        SelectObject(mem, old);
        DeleteObject(bmp);
        DeleteDC(mem);
        ReleaseDC(std::ptr::null_mut(), screen);
        if copied == 0 || lines == 0 {
            return Err("não consegui capturar a tela".to_string());
        }
        Ok((w as u32, h as u32, buf))
    }
}

/// Grab the primary screen, downscale to <=1280px wide, save a JPEG on disk
/// and return it both as a `data:` URL (API vision) and file path (CLI `--file`).
#[tauri::command]
pub fn pilot_capture_screen() -> Result<PilotCapture, String> {
    #[cfg(target_os = "windows")]
    {
        use base64::Engine as _;
        let (w, h, bgra) = capture_screen_bgra()?;
        let rgb = image::RgbImage::from_fn(w, h, |x, y| {
            let i = ((y * w + x) * 4) as usize;
            image::Rgb([bgra[i + 2], bgra[i + 1], bgra[i]])
        });
        let (sw, sh) = if w > 1280 {
            (1280u32, (((h as u64) * 1280) / (w as u64)).max(1) as u32)
        } else {
            (w, h)
        };
        let resized;
        let img: &image::RgbImage = if (sw, sh) != (w, h) {
            resized = image::imageops::resize(&rgb, sw, sh, image::imageops::FilterType::Triangle);
            &resized
        } else {
            &rgb
        };
        let mut jpeg: Vec<u8> = Vec::new();
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 72);
        enc.encode_image(img)
            .map_err(|e| format!("falha ao codificar a captura: {e}"))?;
        let dir = std::env::temp_dir().join("dump-pilot");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join("tela.jpg");
        std::fs::write(&path, &jpeg).map_err(|e| e.to_string())?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg);
        Ok(PilotCapture {
            data_url: format!("data:image/jpeg;base64,{b64}"),
            path: path.to_string_lossy().to_string(),
            width: sw,
            height: sh,
            bytes: jpeg.len(),
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("captura de tela disponível só no Windows por enquanto".to_string())
    }
}

#[derive(Clone, Serialize)]
pub struct PilotZoom {
    /// JPEG file with the upscaled crop (for CLI `--file`).
    pub path: String,
    /// Same image as a data URL (for API vision).
    pub data_url: String,
    /// Crop origin in the full capture (pixels).
    pub x: u32,
    pub y: u32,
    /// Crop size in the full capture (pixels).
    pub crop_w: u32,
    pub crop_h: u32,
    /// Zoomed image size (pixels).
    pub width: u32,
    pub height: u32,
}

/// Crop a region around (cx, cy) from the last capture, upscale it to 1024px
/// wide (high quality) and return it as file + data URL. Used by the guide's
/// zoom pass so the vision model can pinpoint small targets (taskbar icons…).
#[tauri::command]
pub fn pilot_zoom_crop(
    src_path: String,
    cx: f64,
    cy: f64,
    crop_w: f64,
    crop_h: f64,
) -> Result<PilotZoom, String> {
    use base64::Engine as _;
    let img = image::open(&src_path)
        .map_err(|e| format!("não consegui abrir a captura para o zoom: {e}"))?
        .to_rgb8();
    let (sw, sh) = img.dimensions();
    if sw == 0 || sh == 0 {
        return Err("captura vazia".to_string());
    }
    let cw = (crop_w.round() as i64).clamp(48, sw as i64) as u32;
    let ch = (crop_h.round() as i64).clamp(32, sh as i64) as u32;
    let max_x = (sw.saturating_sub(cw)) as f64;
    let max_y = (sh.saturating_sub(ch)) as f64;
    let x = (cx - cw as f64 / 2.0).round().clamp(0.0, max_x) as u32;
    let y = (cy - ch as f64 / 2.0).round().clamp(0.0, max_y) as u32;
    let crop = image::imageops::crop_imm(&img, x, y, cw, ch).to_image();
    let zw: u32 = 1024;
    let zh: u32 = (((zw as u64) * ch as u64) / cw as u64).max(16) as u32;
    let zoomed = image::imageops::resize(&crop, zw, zh, image::imageops::FilterType::Lanczos3);
    let mut jpeg: Vec<u8> = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90);
    enc.encode_image(&zoomed)
        .map_err(|e| format!("falha ao codificar o zoom: {e}"))?;
    let dir = std::env::temp_dir().join("dump-pilot");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    static ZOOM_SEQ: AtomicU64 = AtomicU64::new(0);
    let n = ZOOM_SEQ.fetch_add(1, Ordering::SeqCst);
    let path = dir.join(format!("zoom-{n}.jpg"));
    std::fs::write(&path, &jpeg).map_err(|e| e.to_string())?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg);
    Ok(PilotZoom {
        path: path.to_string_lossy().to_string(),
        data_url: format!("data:image/jpeg;base64,{b64}"),
        x,
        y,
        crop_w: cw,
        crop_h: ch,
        width: zw,
        height: zh,
    })
}

// ── Pilot Phase B: Guide overlay (click-through transparent markings) ───────

#[derive(Clone, Serialize, Deserialize)]
pub struct PilotMark {
    pub kind: String,
    #[serde(default)]
    pub nx: Option<f64>,
    #[serde(default)]
    pub ny: Option<f64>,
    #[serde(default)]
    pub nx2: Option<f64>,
    #[serde(default)]
    pub ny2: Option<f64>,
    #[serde(default)]
    pub nr: Option<f64>,
    #[serde(default)]
    pub text: Option<String>,
}

/// Current guide marks + a generation token, so the overlay page can pull the
/// marks when it finishes loading (the first show loads the webview lazily and
/// an event emitted right after `show()` would otherwise be lost).
pub struct PilotOverlay {
    marks: Mutex<Vec<PilotMark>>,
    generation: AtomicU64,
}

impl PilotOverlay {
    pub fn new() -> Self {
        Self {
            marks: Mutex::new(Vec::new()),
            generation: AtomicU64::new(0),
        }
    }
}

/// Show the overlay covering the primary monitor (click-through) and push the
/// marks to it. The overlay only draws — it never receives clicks.
#[tauri::command]
pub fn pilot_overlay_show(
    app: AppHandle,
    overlay: State<'_, Arc<PilotOverlay>>,
    marks: Vec<PilotMark>,
) -> Result<(), String> {
    let win = app
        .get_webview_window("pilot-overlay")
        .ok_or_else(|| "janela de overlay do piloto não encontrada".to_string())?;
    // New generation: any pending safety timer from an earlier show is stale.
    let gen = overlay.generation.fetch_add(1, Ordering::SeqCst) + 1;
    if let Ok(mut slot) = overlay.marks.lock() {
        *slot = marks.clone();
    }
    if let Ok(Some(mon)) = win.primary_monitor() {
        let pos = *mon.position();
        let size = *mon.size();
        let _ = win.set_position(tauri::Position::Physical(pos));
        let _ = win.set_size(tauri::Size::Physical(size));
    }
    let _ = win.set_ignore_cursor_events(true);
    let _ = win.set_always_on_top(true);
    let _ = win.show();
    let _ = app.emit_to(
        "pilot-overlay",
        "pilot-overlay",
        serde_json::json!({ "marks": marks }),
    );
    // Safety net on the Rust side: even if the overlay page never receives the
    // marks (or crashes), the overlay can never stay on screen forever.
    let app2 = app.clone();
    let overlay2: Arc<PilotOverlay> = overlay.inner().clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(22_000));
        if overlay2.generation.load(Ordering::SeqCst) == gen {
            overlay2.generation.fetch_add(1, Ordering::SeqCst);
            if let Ok(mut slot) = overlay2.marks.lock() {
                slot.clear();
            }
            let _ = app2.emit_to(
                "pilot-overlay",
                "pilot-overlay",
                serde_json::json!({ "marks": Vec::<PilotMark>::new() }),
            );
            if let Some(win) = app2.get_webview_window("pilot-overlay") {
                let _ = win.hide();
            }
        }
    });
    Ok(())
}

/// Marks currently pushed to the overlay (used by the overlay page on load).
#[tauri::command]
pub fn pilot_overlay_marks(overlay: State<'_, Arc<PilotOverlay>>) -> Vec<PilotMark> {
    overlay
        .marks
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_default()
}

#[tauri::command]
pub fn pilot_overlay_clear(app: AppHandle, overlay: State<'_, Arc<PilotOverlay>>) -> Result<(), String> {
    overlay.generation.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut slot) = overlay.marks.lock() {
        slot.clear();
    }
    let _ = app.emit_to(
        "pilot-overlay",
        "pilot-overlay",
        serde_json::json!({ "marks": Vec::<PilotMark>::new() }),
    );
    if let Some(win) = app.get_webview_window("pilot-overlay") {
        let _ = win.hide();
    }
    Ok(())
}
