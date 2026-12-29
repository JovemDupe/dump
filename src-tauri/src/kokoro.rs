//! Local Kokoro TTS (kokoro-onnx) for Dump's spoken replies.
//!
//! A small Python worker is spawned lazily on the first reply and stays alive
//! with the model loaded in memory between turns. The runtime lives under
//! `%LOCALAPPDATA%\dev.dump.app\kokoro` (venv in `venv`, models in `models`,
//! worker script written next to them). Audio comes back as raw 24 kHz mono
//! s16le PCM encoded in base64; the WebView plays it with Web Audio. When the
//! runtime is missing the frontend falls back to the OS voice.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};

const WORKER_SOURCE: &str = include_str!("kokoro_worker.py");
const SAMPLE_RATE: u32 = 24_000;
const MAX_TEXT_CHARS: usize = 1200;
const DEFAULT_VOICE: &str = "pm_alex";
const DEFAULT_SPEED: f32 = 1.2;
const VOICES: [&str; 3] = ["pf_dora", "pm_alex", "pm_santa"];
const MAX_PCM_BYTES: usize = 24 * 1024 * 1024;
/// The worker loads the model on first use: generous, but bounded.
const STARTUP_TIMEOUT: Duration = Duration::from_secs(120);
/// One reply for up to MAX_TEXT_CHARS: also bounded, so a stuck worker can
/// never hold the shared mutex forever.
const REPLY_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Default)]
pub struct KokoroState {
    inner: Arc<Mutex<Option<Worker>>>,
}

struct Worker {
    child: Child,
    stdin: ChildStdin,
    /// Parsed replies from the reader thread (header + PCM already read).
    replies: Receiver<FromWorker>,
    next_id: u64,
}

/// What the reader thread hands back to the caller.
enum FromWorker {
    /// The first line: the model loaded (or why it didn't).
    Hello(Result<(), String>),
    /// One synthesis: PCM bytes or the worker's complaint.
    Reply(Result<Vec<u8>, String>),
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Kills the process on every early return; the success path takes it out.
struct ChildGuard(Option<Child>);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[derive(Debug, Serialize)]
pub struct KokoroStatus {
    pub available: bool,
    pub engine: &'static str,
    pub detail: String,
    pub voices: Vec<&'static str>,
    pub model: String,
    pub python: String,
    pub sample_rate: u32,
}

#[derive(Deserialize)]
struct WorkerHeader {
    #[allow(dead_code)]
    id: Option<u64>,
    ok: bool,
    error: Option<String>,
    sample_rate: Option<u32>,
    bytes: Option<usize>,
}

fn root_dir() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("dev.dump.app").join("kokoro")
}

fn python_path(root: &Path) -> PathBuf {
    if let Ok(custom) = std::env::var("DUMP_KOKORO_PYTHON") {
        let p = PathBuf::from(custom.trim());
        if p.is_file() {
            return p;
        }
    }
    #[cfg(windows)]
    {
        root.join("venv").join("Scripts").join("python.exe")
    }
    #[cfg(not(windows))]
    {
        root.join("venv").join("bin").join("python")
    }
}

fn normalize_voice(voice: Option<String>) -> String {
    match voice.as_deref().map(str::trim) {
        Some(v) if VOICES.contains(&v) => v.to_string(),
        _ => DEFAULT_VOICE.to_string(),
    }
}

fn ensure_worker_script(root: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(root).map_err(|e| format!("não consegui criar {}: {e}", root.display()))?;
    let script = root.join("worker.py");
    let current = std::fs::read_to_string(&script).ok();
    if current.as_deref() != Some(WORKER_SOURCE) {
        std::fs::write(&script, WORKER_SOURCE)
            .map_err(|e| format!("não consegui gravar o worker Kokoro: {e}"))?;
    }
    Ok(script)
}

fn spawn_worker(root: &Path) -> Result<Worker, String> {
    let python = python_path(root);
    if !python.is_file() {
        return Err(format!("Python do Kokoro não encontrado em {}", python.display()));
    }
    let model = root.join("models").join("kokoro-v1.0.onnx");
    let voices = root.join("models").join("voices-v1.0.bin");
    if !model.is_file() {
        return Err(format!("Modelo Kokoro não encontrado em {}", model.display()));
    }
    if !voices.is_file() {
        return Err(format!("Vozes do Kokoro não encontradas em {}", voices.display()));
    }
    let script = ensure_worker_script(root)?;

    let mut cmd = Command::new(&python);
    cmd.arg("-u")
        .arg("-X")
        .arg("utf8")
        .arg(&script)
        .arg(&model)
        .arg(&voices)
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("não consegui iniciar o Python do Kokoro: {e}"))?;
    // From here on the process must never be leaked: every early return kills it.
    let mut guard = ChildGuard(Some(child));
    let spawned = guard.0.as_mut().expect("child was just created");
    let stdin = spawned.stdin.take().ok_or_else(|| "stdin do worker Kokoro indisponível".to_string())?;
    let stdout = spawned.stdout.take().ok_or_else(|| "stdout do worker Kokoro indisponível".to_string())?;

    // The reader lives on its own thread so a silent worker can never block the
    // caller (which holds the shared mutex) forever.
    let (tx, replies) = mpsc::channel();
    std::thread::Builder::new()
        .name("dump-kokoro".into())
        .spawn(move || read_worker(BufReader::new(stdout), tx))
        .map_err(|e| format!("não consegui iniciar o leitor do Kokoro: {e}"))?;

    match replies.recv_timeout(STARTUP_TIMEOUT) {
        Ok(FromWorker::Hello(Ok(()))) => {}
        Ok(FromWorker::Hello(Err(err))) => return Err(err),
        Ok(FromWorker::Reply(_)) => return Err("worker Kokoro respondeu fora de ordem".to_string()),
        Err(RecvTimeoutError::Timeout) => {
            return Err(format!(
                "Kokoro demorou mais de {}s para carregar o modelo",
                STARTUP_TIMEOUT.as_secs()
            ))
        }
        Err(RecvTimeoutError::Disconnected) => return Err("worker Kokoro encerrou ao iniciar".to_string()),
    }

    Ok(Worker {
        child: guard.0.take().expect("child is still there"),
        stdin,
        replies,
        next_id: 0,
    })
}

/// Reads the worker's stdout: the hello line, then one header + PCM per request.
fn read_worker(mut stdout: BufReader<ChildStdout>, tx: Sender<FromWorker>) {
    let mut line = String::new();
    let hello = match stdout.read_line(&mut line) {
        Ok(0) => Err("worker Kokoro encerrou ao iniciar (confira as dependências do Python)".to_string()),
        Ok(_) => match serde_json::from_str::<WorkerHeader>(line.trim()) {
            Ok(header) if header.ok => Ok(()),
            Ok(header) => Err(header
                .error
                .unwrap_or_else(|| "worker Kokoro não carregou o modelo".to_string())),
            Err(err) => Err(format!("resposta inválida do worker Kokoro: {err}")),
        },
        Err(err) => Err(format!("worker Kokoro não respondeu: {err}")),
    };
    let ready = hello.is_ok();
    if tx.send(FromWorker::Hello(hello)).is_err() || !ready {
        return;
    }

    loop {
        line.clear();
        match stdout.read_line(&mut line) {
            Ok(0) | Err(_) => {
                let _ = tx.send(FromWorker::Reply(Err("worker Kokoro encerrou inesperadamente".to_string())));
                return;
            }
            Ok(_) => {}
        }
        let header: WorkerHeader = match serde_json::from_str(line.trim()) {
            Ok(header) => header,
            Err(err) => {
                let _ = tx.send(FromWorker::Reply(Err(format!("resposta inválida do Kokoro: {err}"))));
                return;
            }
        };
        if !header.ok {
            let err = header.error.unwrap_or_else(|| "falha ao sintetizar voz".to_string());
            if tx.send(FromWorker::Reply(Err(err))).is_err() {
                return;
            }
            continue;
        }
        let Some(byte_len) = header.bytes else {
            let _ = tx.send(FromWorker::Reply(Err("resposta do Kokoro sem áudio".to_string())));
            return;
        };
        if byte_len == 0 || byte_len > MAX_PCM_BYTES || byte_len % 2 != 0 {
            let _ = tx.send(FromWorker::Reply(Err(format!("áudio do Kokoro com tamanho inválido ({byte_len} bytes)"))));
            return;
        }
        let mut pcm = vec![0u8; byte_len];
        if let Err(err) = stdout.read_exact(&mut pcm) {
            let _ = tx.send(FromWorker::Reply(Err(format!("áudio do Kokoro incompleto: {err}"))));
            return;
        }
        let _ = header.sample_rate.unwrap_or(SAMPLE_RATE);
        if tx.send(FromWorker::Reply(Ok(pcm))).is_err() {
            return;
        }
    }
}

impl Worker {
    fn synthesize(&mut self, text: &str, voice: &str, speed: f32) -> Result<Vec<u8>, String> {
        self.next_id += 1;
        let id = self.next_id;
        let req = serde_json::json!({ "id": id, "text": text, "voice": voice, "speed": speed });
        let mut payload = serde_json::to_string(&req).map_err(|e| e.to_string())?;
        payload.push('\n');
        self.stdin
            .write_all(payload.as_bytes())
            .and_then(|_| self.stdin.flush())
            .map_err(|e| format!("worker Kokoro não aceita mais pedidos: {e}"))?;

        match self.replies.recv_timeout(REPLY_TIMEOUT) {
            Ok(FromWorker::Reply(result)) => result,
            Ok(FromWorker::Hello(_)) => Err("resposta fora de ordem do Kokoro".to_string()),
            Err(RecvTimeoutError::Timeout) => Err(format!(
                "Kokoro demorou mais de {}s para responder",
                REPLY_TIMEOUT.as_secs()
            )),
            Err(RecvTimeoutError::Disconnected) => Err("worker Kokoro encerrou inesperadamente".to_string()),
        }
    }
}

impl KokoroState {
    fn ensure_worker<'a>(slot: &'a mut Option<Worker>, root: &Path) -> Result<&'a mut Worker, String> {
        if slot.is_none() {
            *slot = Some(spawn_worker(root)?);
        }
        Ok(slot.as_mut().expect("worker was just created"))
    }

    fn synthesize(&self, text: &str, voice: &str, speed: f32) -> Result<Vec<u8>, String> {
        let root = root_dir();
        let mut guard = self.inner.lock().map_err(|_| "worker Kokoro travado".to_string())?;
        let first = {
            let worker = Self::ensure_worker(&mut guard, &root)?;
            worker.synthesize(text, voice, speed)
        };
        match first {
            Ok(pcm) => Ok(pcm),
            Err(err) => {
                // A dead/broken worker is dropped (Drop kills it) and retried once fresh.
                *guard = None;
                let worker = Self::ensure_worker(&mut guard, &root)?;
                worker
                    .synthesize(text, voice, speed)
                    .map_err(|retry| format!("{err}; nova tentativa: {retry}"))
            }
        }
    }

    fn warmup(&self) -> Result<(), String> {
        let root = root_dir();
        let mut guard = self.inner.lock().map_err(|_| "worker Kokoro travado".to_string())?;
        Self::ensure_worker(&mut guard, &root).map(|_| ())
    }

    fn status(&self) -> KokoroStatus {
        let root = root_dir();
        let python = python_path(&root);
        let model = root.join("models").join("kokoro-v1.0.onnx");
        let voices = root.join("models").join("voices-v1.0.bin");
        let available = python.is_file() && model.is_file() && voices.is_file();
        let detail = if available {
            "Kokoro local pronto (kokoro-onnx, pt-BR)".to_string()
        } else if !python.is_file() {
            format!("Python do Kokoro não encontrado em {}", python.display())
        } else if !model.is_file() {
            format!("Modelo Kokoro não encontrado em {}", model.display())
        } else {
            format!("Vozes do Kokoro não encontradas em {}", voices.display())
        };
        KokoroStatus {
            available,
            engine: "kokoro",
            detail,
            voices: VOICES.to_vec(),
            model: model.display().to_string(),
            python: python.display().to_string(),
            sample_rate: SAMPLE_RATE,
        }
    }
}

/// Spawn/load the Kokoro worker ahead of the first reply (called while listening).
#[tauri::command]
pub async fn kokoro_warmup(state: tauri::State<'_, KokoroState>) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.warmup())
        .await
        .map_err(|e| format!("falha interna do Kokoro: {e}"))?
}

/// Synthesize `text` and return base64-encoded mono s16le PCM at 24 kHz.
#[tauri::command]
pub async fn kokoro_speak(
    state: tauri::State<'_, KokoroState>,
    text: String,
    voice: Option<String>,
    speed: Option<f32>,
) -> Result<String, String> {
    let state = state.inner().clone();
    let voice = normalize_voice(voice);
    let speed = speed.unwrap_or(DEFAULT_SPEED).clamp(0.5, 2.0);
    let clean: String = text.trim().chars().take(MAX_TEXT_CHARS).collect();
    if clean.is_empty() {
        return Err("texto vazio".to_string());
    }
    let pcm = tauri::async_runtime::spawn_blocking(move || state.synthesize(&clean, &voice, speed))
        .await
        .map_err(|e| format!("falha interna do Kokoro: {e}"))??;
    Ok(base64::engine::general_purpose::STANDARD.encode(&pcm))
}

/// Whether the local Kokoro runtime (Python + model + voices) is installed.
#[tauri::command]
pub fn kokoro_status(state: tauri::State<'_, KokoroState>) -> KokoroStatus {
    state.inner().status()
}
