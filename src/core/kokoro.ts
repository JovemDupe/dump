// Local Kokoro neural TTS (kokoro-onnx) for Dump's spoken replies.
//
// Rust keeps a Python worker alive with the model loaded and returns 24 kHz
// mono s16le PCM (base64). The WebView plays it with Web Audio. Everything is
// free and offline at runtime; when the runtime is missing, `kokoroSpeak`
// returns false so VoiceSession falls back to the OS `speechSynthesis` voice.

import { invoke } from "@tauri-apps/api/core";

export const KOKORO_SAMPLE_RATE = 24000;
export type VoiceEngine = "kokoro" | "system";

export interface KokoroVoiceOption {
  id: string;
  label: string;
}

export const KOKORO_VOICES: KokoroVoiceOption[] = [
  { id: "pf_dora", label: "Dora (feminina)" },
  { id: "pm_alex", label: "Alex (masculina)" },
  { id: "pm_santa", label: "Santa (masculina)" },
];

export const DEFAULT_KOKORO_VOICE = "pm_alex";
export const DEFAULT_KOKORO_SPEED = 1.2;
export const KOKORO_MIN_SPEED = 0.8;
export const KOKORO_MAX_SPEED = 1.6;

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let audioCtx: AudioContext | null = null;
let currentSource: AudioBufferSourceNode | null = null;
let currentFinish: (() => void) | null = null;
let generation = 0;

export function kokoroAvailable(): boolean {
  return inTauri && typeof AudioContext !== "undefined";
}

export function normalizeKokoroVoice(voice: string | undefined): string {
  return KOKORO_VOICES.some((v) => v.id === voice) ? (voice as string) : DEFAULT_KOKORO_VOICE;
}

export function normalizeKokoroSpeed(speed: number | string | undefined): number {
  const n = Number(speed);
  if (!Number.isFinite(n)) return DEFAULT_KOKORO_SPEED;
  return Math.min(KOKORO_MAX_SPEED, Math.max(KOKORO_MIN_SPEED, Math.round(n * 20) / 20));
}

function getAudioContext(): AudioContext {
  if (!audioCtx) {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    audioCtx = new Ctor();
  }
  return audioCtx;
}

function decodeBase64Pcm(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Stop the current Kokoro utterance and resolve its pending promise. */
export function kokoroStopSpeaking() {
  generation++;
  const source = currentSource;
  currentSource = null;
  const finish = currentFinish;
  currentFinish = null;
  if (source) {
    source.onended = null;
    try {
      source.stop();
    } catch {
      // already stopped
    }
    try {
      source.disconnect();
    } catch {
      // ignore
    }
  }
  finish?.();
}

/** Load the model in the background so the first reply starts faster. */
export async function kokoroWarmup(): Promise<void> {
  if (!kokoroAvailable()) return;
  try {
    await invoke("kokoro_warmup");
  } catch (err) {
    console.warn("[kokoro] aquecimento falhou:", err);
  }
}

/**
 * Speak `text` with Kokoro. Resolves true when Kokoro handled playback (or
 * playback was stopped on purpose) and false when Kokoro is unavailable, so
 * the caller can use the system voice instead.
 */
export async function kokoroSpeak(text: string, voice: string, speed = DEFAULT_KOKORO_SPEED): Promise<boolean> {
  if (!kokoroAvailable()) return false;
  kokoroStopSpeaking();
  const myGen = ++generation;

  let raw: unknown;
  try {
    raw = await invoke<string>("kokoro_speak", {
      text,
      voice: normalizeKokoroVoice(voice),
      speed: normalizeKokoroSpeed(speed),
    });
  } catch (err) {
    console.warn("[kokoro] indisponível; usando voz do sistema:", err);
    return false;
  }
  if (myGen !== generation) return true; // stopped while synthesizing
  if (typeof raw !== "string" || raw.length < 4) return false;

  let pcm: Uint8Array;
  try {
    pcm = decodeBase64Pcm(raw);
  } catch {
    return false;
  }
  const sampleCount = Math.floor(pcm.byteLength / 2);
  if (sampleCount <= 0) return false;

  try {
    const ctx = getAudioContext();
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        // autoplay flag covers it; play() below will surface any real failure
      }
    }
    if (myGen !== generation) return true;

    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const buffer = ctx.createBuffer(1, sampleCount, KOKORO_SAMPLE_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      channel[i] = view.getInt16(i * 2, true) / 32768;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (currentSource === source) {
          currentSource = null;
          currentFinish = null;
        }
        resolve();
      };
      currentSource = source;
      currentFinish = finish;
      source.onended = finish;
      try {
        source.start();
      } catch {
        finish();
      }
    });
    return true;
  } catch (err) {
    console.warn("[kokoro] falha ao tocar o áudio; usando voz do sistema:", err);
    return false;
  }
}
