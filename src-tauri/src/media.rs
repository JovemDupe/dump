//! Music controls: whatever player is running, plus the volume of the output.
//!
//! Windows already knows what Spotify, the browser or VLC is playing and how to
//! pause or skip it: every player publishes to the system media controls
//! (SMTC, the same source as the flyout on the media keys). Reading that one
//! source covers every player at once, instead of talking to each app. The
//! volume goes through Core Audio's endpoint volume (the Windows mixer master).

use serde::Serialize;
use tauri::AppHandle;

/// Emitted to the island whenever the track, its status or its position moves.
pub const STATE_EVENT: &str = "media-state";
/// Emitted once per track with the cover, as a data URL.
pub const ARTWORK_EVENT: &str = "media-artwork";

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaState {
    /// A player exists (even paused).
    pub running: bool,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub playing: bool,
    /// Seconds, true at `position_at` (Unix ms): the page runs it on from there
    /// while playing, so the bar moves without polling the player.
    pub position: f64,
    pub position_at: f64,
    pub duration: f64,
    /// The player's app id (e.g. "Spotify.exe"), shown as a small hint.
    pub source: String,
    /// 0…100 of the output, and whether it is muted.
    pub volume: i32,
    pub muted: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaArtwork {
    pub key: String,
    pub data_url: String,
}

#[tauri::command]
pub fn media_state(app: AppHandle) -> MediaState {
    imp::refresh(&app)
}

#[tauri::command]
pub fn media_control(app: AppHandle, action: String, value: Option<f64>) -> bool {
    let done = imp::control(&action, value);
    imp::announce(&app);
    done
}

#[tauri::command]
pub fn media_volume(app: AppHandle, action: String, value: Option<f64>) -> bool {
    let done = imp::volume(&action, value);
    imp::announce(&app);
    done
}

/// Starts the listener that follows the current player (called once at setup).
pub fn start(app: AppHandle) {
    imp::start(app);
}

/// Runs a control from the native side (global shortcuts, tray menu).
pub fn control(app: &AppHandle, action: &str, value: Option<f64>) -> bool {
    let done = imp::control(action, value);
    imp::announce(app);
    done
}

/// Runs a volume change from the native side (global shortcuts, tray menu).
pub fn volume(app: &AppHandle, action: &str, value: Option<f64>) -> bool {
    let done = imp::volume(action, value);
    imp::announce(app);
    done
}

// ── Windows ──────────────────────────────────────────────────────────────────
#[cfg(windows)]
mod imp {
    use std::collections::VecDeque;
    use std::sync::mpsc::{self, Receiver, Sender};
    use std::sync::{LazyLock, Mutex};
    use std::time::{SystemTime, UNIX_EPOCH};

    use tauri::{AppHandle, Emitter};
    use windows::Foundation::TypedEventHandler;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionMediaProperties as MediaProperties,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Storage::Streams::DataReader;
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};

    use super::{MediaArtwork, MediaState, ARTWORK_EVENT, STATE_EVENT};

    /// What wakes the listener.
    enum Wake {
        /// The session's track, status or timeline moved.
        Changed,
        /// The player went away (or another one took over): rebind.
        Sessions,
    }

    struct Shared {
        generation: u64,
        active: bool,
        wake: Option<Sender<Wake>>,
        state: MediaState,
        /// Cover already sent, so the same image isn't pushed on every event.
        art_key: Option<String>,
    }

    impl Default for Shared {
        fn default() -> Self {
            Shared { generation: 0, active: false, wake: None, state: MediaState::default(), art_key: None }
        }
    }

    static SHARED: LazyLock<Mutex<Shared>> = LazyLock::new(|| Mutex::new(Shared::default()));

    /// Covers already read, by track key; the newest last.
    static ART: LazyLock<Mutex<VecDeque<(String, String)>>> = LazyLock::new(|| Mutex::new(VecDeque::new()));

    /// WinRT and Core Audio need COM on the calling thread. A thread that has
    /// it already, in either model, keeps it.
    fn com() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    fn now_ms() -> f64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
    }

    /// Windows time (100 ns ticks since 1601) as Unix ms; 0 when it says nothing.
    fn windows_time_to_unix_ms(ticks: i64) -> f64 {
        const EPOCH_DIFF: i64 = 116_444_736_000_000_000; // 1601 → 1970, in 100 ns ticks
        if ticks <= EPOCH_DIFF {
            return 0.0;
        }
        ((ticks - EPOCH_DIFF) / 10_000) as f64
    }

    fn ticks_to_secs(ticks: i64) -> f64 {
        ticks as f64 / 10_000_000.0
    }

    fn current(generation: u64) -> bool {
        let s = SHARED.lock().unwrap();
        s.active && s.generation == generation
    }

    // ── Start ────────────────────────────────────────────────────────────────

    pub fn start(app: AppHandle) {
        let (tx, rx) = mpsc::channel();
        let generation = {
            let mut s = SHARED.lock().unwrap();
            if s.active {
                return;
            }
            s.active = true;
            s.generation += 1;
            s.wake = Some(tx.clone());
            s.generation
        };
        let spawned = std::thread::Builder::new()
            .name("dump-media".into())
            .spawn(move || listen(app, generation, tx, rx));
        if let Err(err) = spawned {
            eprintln!("[dump] media listener: {err}");
        }
    }

    /// Waits on the player's events and tells the island what changed. Nothing
    /// runs between events.
    fn listen(app: AppHandle, generation: u64, tx: Sender<Wake>, rx: Receiver<Wake>) {
        com();
        let manager = match Manager::RequestAsync().and_then(|op| op.get()) {
            Ok(m) => m,
            Err(err) => {
                eprintln!("[dump] media sessions: {err}");
                return;
            }
        };
        let sessions_token = {
            let tx = tx.clone();
            manager
                .SessionsChanged(&TypedEventHandler::new(move |_, _| {
                    let _ = tx.send(Wake::Sessions);
                    Ok(())
                }))
                .ok()
        };

        let mut bound: Option<Bound> = None;
        let mut rebind = true;
        while current(generation) {
            if rebind {
                if let Some(b) = bound.take() {
                    b.unbind();
                }
                bound = manager.GetCurrentSession().ok().and_then(|s| Bound::bind(s, &tx));
                rebind = false;
            }
            read_and_emit(&app, generation, bound.as_ref().map(|b| &b.session));

            // Events come in bursts (a new track moves everything): one read each.
            match rx.recv() {
                Ok(Wake::Changed) => {}
                Ok(Wake::Sessions) => rebind = true,
                Err(_) => break,
            }
            while let Ok(more) = rx.try_recv() {
                match more {
                    Wake::Changed => {}
                    Wake::Sessions => rebind = true,
                }
            }
        }

        if let Some(b) = bound {
            b.unbind();
        }
        if let Some(token) = sessions_token {
            let _ = manager.RemoveSessionsChanged(token);
        }
    }

    /// The current session, with the handlers that wake the listener.
    struct Bound {
        session: Session,
        tokens: [Option<i64>; 3],
    }

    impl Bound {
        fn bind(session: Session, tx: &Sender<Wake>) -> Option<Bound> {
            let tokens = [
                session.MediaPropertiesChanged(&wake_on(tx)).ok(),
                session.PlaybackInfoChanged(&wake_on(tx)).ok(),
                session.TimelinePropertiesChanged(&wake_on(tx)).ok(),
            ];
            Some(Bound { session, tokens })
        }

        fn unbind(self) {
            let [media, playback, timeline] = self.tokens;
            if let Some(t) = media {
                let _ = self.session.RemoveMediaPropertiesChanged(t);
            }
            if let Some(t) = playback {
                let _ = self.session.RemovePlaybackInfoChanged(t);
            }
            if let Some(t) = timeline {
                let _ = self.session.RemoveTimelinePropertiesChanged(t);
            }
        }
    }

    fn wake_on<A: windows::core::RuntimeType + 'static>(tx: &Sender<Wake>) -> TypedEventHandler<Session, A> {
        let tx = tx.clone();
        TypedEventHandler::new(move |_, _| {
            let _ = tx.send(Wake::Changed);
            Ok(())
        })
    }

    // ── Reading ──────────────────────────────────────────────────────────────

    fn snapshot(session: &Session) -> windows::core::Result<(MediaState, MediaProperties)> {
        let props = session.TryGetMediaPropertiesAsync()?.get()?;
        let timeline = session.GetTimelineProperties()?;
        let start = timeline.StartTime()?.Duration;
        let duration = ticks_to_secs(timeline.EndTime()?.Duration - start).max(0.0);
        let playing = session.GetPlaybackInfo()?.PlaybackStatus()? == Status::Playing;
        let position = ticks_to_secs(timeline.Position()?.Duration - start).max(0.0);
        let updated = timeline.LastUpdatedTime().map(|t| windows_time_to_unix_ms(t.UniversalTime)).unwrap_or(0.0);
        let state = MediaState {
            running: true,
            title: props.Title().map(|s| s.to_string_lossy()).unwrap_or_default(),
            artist: props.Artist().map(|s| s.to_string_lossy()).unwrap_or_default(),
            album: props.AlbumTitle().map(|s| s.to_string_lossy()).unwrap_or_default(),
            playing,
            position,
            position_at: if updated > 0.0 { updated } else { now_ms() },
            duration,
            source: session.SourceAppUserModelId().map(|s| s.to_string_lossy()).unwrap_or_default(),
            ..MediaState::default()
        };
        Ok((state, props))
    }

    fn read_and_emit(app: &AppHandle, generation: u64, session: Option<&Session>) {
        let read = session.and_then(|s| snapshot(s).ok());
        let now = now_ms();
        let (state, props, art_wanted) = {
            let mut s = SHARED.lock().unwrap();
            if !(s.active && s.generation == generation) {
                return;
            }
            if let Some((mut state, props)) = read {
                // The position was true when the player last updated it; while
                // playing, the page runs it on from there.
                if state.position_at > now + 1500.0 {
                    state.position_at = now;
                }
                let (volume, muted) = audio_level();
                state.volume = volume;
                state.muted = muted;
                s.state = state;
                let art = s.art_key.as_deref() != Some(track_key(&s.state).as_str());
                (s.state.clone(), Some(props), art)
            } else {
                let (volume, muted) = audio_level();
                s.state = MediaState { volume, muted, ..MediaState::default() };
                s.art_key = None;
                (s.state.clone(), None, false)
            }
        };
        let _ = app.emit(STATE_EVENT, &state);
        if let (Some(props), true) = (props, art_wanted) {
            artwork(app, &state, &props);
        }
    }

    fn track_key(state: &MediaState) -> String {
        format!("{}|{}|{}", state.title, state.artist, state.album)
    }

    // ── Artwork ──────────────────────────────────────────────────────────────

    /// Reads the cover once per track and sends it as a data URL (the page may
    /// not load anything remote).
    fn artwork(app: &AppHandle, state: &MediaState, props: &MediaProperties) {
        let key = track_key(state);
        if key.trim_matches('|').is_empty() {
            return;
        }
        let cached = ART.lock().unwrap().iter().find(|(k, _)| *k == key).map(|(_, d)| d.clone());
        let data_url = match cached {
            Some(data) => data,
            None => {
                let Some(data) = thumbnail(props).as_deref().and_then(data_url) else { return };
                let mut art = ART.lock().unwrap();
                art.push_back((key.clone(), data.clone()));
                while art.len() > 12 {
                    art.pop_front();
                }
                data
            }
        };
        {
            let mut s = SHARED.lock().unwrap();
            if s.art_key.as_deref() == Some(key.as_str()) {
                return;
            }
            s.art_key = Some(key.clone());
        }
        let _ = app.emit(ARTWORK_EVENT, MediaArtwork { key, data_url });
    }

    fn thumbnail(props: &MediaProperties) -> Option<Vec<u8>> {
        const LIMIT: u64 = 2 * 1024 * 1024;
        let stream = props.Thumbnail().ok()?.OpenReadAsync().ok()?.get().ok()?;
        let size = stream.Size().ok()?;
        if size == 0 || size > LIMIT {
            return None;
        }
        let reader = DataReader::CreateDataReader(&stream).ok()?;
        let loaded = reader.LoadAsync(size as u32).ok()?.get().ok()?;
        let mut bytes = vec![0u8; loaded as usize];
        reader.ReadBytes(&mut bytes).ok()?;
        Some(bytes)
    }

    /// image/png (or jpeg / webp / gif, by magic bytes) as a data URL.
    fn data_url(bytes: &[u8]) -> Option<String> {
        use base64::Engine;
        let mime = if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            "image/jpeg"
        } else if bytes.starts_with(b"\x89PNG") {
            "image/png"
        } else if bytes.starts_with(b"GIF8") {
            "image/gif"
        } else if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
            "image/webp"
        } else {
            return None;
        };
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        Some(format!("data:{mime};base64,{b64}"))
    }

    // ── Volume (Core Audio) ──────────────────────────────────────────────────

    fn endpoint() -> Option<IAudioEndpointVolume> {
        com();
        unsafe {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let device = devices.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
            device.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None).ok()
        }
    }

    /// 0…100 and muted, of the default output (0…100 = 50/off when unknown).
    fn audio_level() -> (i32, bool) {
        unsafe {
            let Some(endpoint) = endpoint() else { return (50, false) };
            let level = endpoint.GetMasterVolumeLevelScalar().unwrap_or(0.5);
            let muted = endpoint.GetMute().map(|m| m.as_bool()).unwrap_or(false);
            ((level * 100.0).round().clamp(0.0, 100.0) as i32, muted)
        }
    }

    fn set_volume(level: f32) -> bool {
        let level = level.clamp(0.0, 1.0);
        unsafe {
            endpoint().is_some_and(|e| e.SetMasterVolumeLevelScalar(level, std::ptr::null()).is_ok())
        }
    }

    fn current_volume() -> f32 {
        unsafe { endpoint().and_then(|e| e.GetMasterVolumeLevelScalar().ok()).unwrap_or(0.5) }
    }

    fn toggle_mute() -> bool {
        unsafe {
            let Some(endpoint) = endpoint() else { return false };
            let muted = endpoint.GetMute().map(|m| m.as_bool()).unwrap_or(false);
            endpoint.SetMute(!muted, std::ptr::null()).is_ok()
        }
    }

    // ── Commands ─────────────────────────────────────────────────────────────

    pub fn refresh(app: &AppHandle) -> MediaState {
        com();
        let generation = {
            let s = SHARED.lock().unwrap();
            if !s.active {
                return s.state.clone();
            }
            s.generation
        };
        let session = Manager::RequestAsync().and_then(|op| op.get()).ok().and_then(|m| m.GetCurrentSession().ok());
        read_and_emit(app, generation, session.as_ref());
        SHARED.lock().unwrap().state.clone()
    }

    pub fn announce(app: &AppHandle) {
        let (volume, muted) = audio_level();
        let state = {
            let mut s = SHARED.lock().unwrap();
            s.state.volume = volume;
            s.state.muted = muted;
            s.state.clone()
        };
        let _ = app.emit(STATE_EVENT, &state);
    }

    pub fn control(action: &str, value: Option<f64>) -> bool {
        com();
        let session = Manager::RequestAsync().and_then(|op| op.get()).ok().and_then(|m| m.GetCurrentSession().ok());
        let Some(session) = session else { return false };
        // A request Windows passed on, and the player said yes to.
        macro_rules! asked {
            ($op:expr) => {
                $op.and_then(|op| op.get()).unwrap_or(false)
            };
        }
        match action {
            "playPause" => asked!(session.TryTogglePlayPauseAsync()),
            "next" => asked!(session.TrySkipNextAsync()),
            "previous" => asked!(session.TrySkipPreviousAsync()),
            "stop" => asked!(session.TryStopAsync()),
            "seek" => {
                let target = value.unwrap_or(0.0).max(0.0);
                match session.GetTimelineProperties().and_then(|t| t.StartTime()) {
                    Ok(start) => asked!(session.TryChangePlaybackPositionAsync(start.Duration + (target * 10_000_000.0) as i64)),
                    Err(_) => false,
                }
            }
            _ => false,
        }
    }

    pub fn volume(action: &str, value: Option<f64>) -> bool {
        match action {
            "up" => set_volume(current_volume() + 0.05),
            "down" => set_volume(current_volume() - 0.05),
            "mute" => toggle_mute(),
            "set" => set_volume((value.unwrap_or(50.0) / 100.0) as f32),
            _ => false,
        }
    }
}

// ── Other systems ───────────────────────────────────────────────────────────

#[cfg(not(windows))]
mod imp {
    use tauri::AppHandle;

    use super::MediaState;

    pub fn start(_app: AppHandle) {}
    pub fn refresh(_app: &AppHandle) -> MediaState {
        MediaState::default()
    }
    pub fn announce(_app: &AppHandle) {}
    pub fn control(_action: &str, _value: Option<f64>) -> bool {
        false
    }
    pub fn volume(_action: &str, _value: Option<f64>) -> bool {
        false
    }
}
