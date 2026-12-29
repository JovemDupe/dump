// Free, key-less voice for Dump: the WebView's built-in speech recognition
// (Web Speech API) for voice commands and the OS speech synthesis for spoken
// replies. Neither needs an API key, a LiveKit room or any paid service.
//
// On Windows the recognition runs inside WebView2 (Edge); on a plain browser it
// uses Chrome/Edge's own speech service. Everything is optional and degrades
// quietly with a clear message when the runtime has no support.

import {
  DEFAULT_KOKORO_SPEED,
  kokoroAvailable,
  kokoroSpeak,
  kokoroStopSpeaking,
  normalizeKokoroSpeed,
  normalizeKokoroVoice,
  type VoiceEngine,
} from "./kokoro";
import { stripEmoji, stripModelArtifacts } from "./text";

/** Longest reply read aloud in voice mode ("fale pouco"). */
export const SPOKEN_MAX_CHARS = 220;

export type VoicePhase = "idle" | "listening" | "speaking";

interface RecognitionAlternative {
  transcript: string;
  confidence: number;
}

interface RecognitionResult {
  isFinal: boolean;
  length: number;
  [index: number]: RecognitionAlternative;
}

interface RecognitionEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: RecognitionResult;
  };
}

interface RecognitionErrorEvent {
  error?: string;
  message?: string;
}

interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
}

type RecognitionCtor = new () => RecognitionLike;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  const ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  return typeof ctor === "function" ? ctor : null;
}

/** True when the runtime exposes speech recognition (WebView2/Chromium do). */
export function recognitionAvailable(): boolean {
  return recognitionCtor() !== null;
}

/** True when the runtime can read replies out loud with the OS voices. */
export function speechSynthesisAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.SpeechSynthesisUtterance === "function"
  );
}

/** Turn a SpeechRecognition error code into a short Portuguese message. */
export function voiceErrorMessage(code: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "O microfone foi bloqueado. Libere o microfone para o Dump nas configurações do Windows e tente de novo.";
    case "no-speech":
      return "Não ouvi nada — fale de novo quando o microfone estiver ativo.";
    case "audio-capture":
      return "Nenhum microfone encontrado neste PC.";
    case "network":
      return "O reconhecimento de voz do sistema não conseguiu conectar. Verifique a internet e, no Windows, ative Privacidade e segurança → Fala → Reconhecimento de fala online.";
    case "language-not-supported":
      return "O idioma escolhido não é suportado pelo reconhecimento de voz deste sistema.";
    case "bad-grammar":
      return "O reconhecimento de voz rejeitou a configuração do idioma.";
    case "aborted":
      return "";
    default:
      return code ? `Reconhecimento de voz falhou (${code}).` : "Reconhecimento de voz falhou.";
  }
}

/**
 * Clean an assistant reply before reading it out loud: never speak emojis,
 * markdown or leaked model/control tokens (`@26@`, `<|channel|>`), and keep
 * the spoken part short (at most `maxChars`, cut at a sentence or clause).
 */
export function speechText(raw: string, maxChars: number = SPOKEN_MAX_CHARS): string {
  const cap = Math.max(40, Math.floor(maxChars));
  // Control tokens first: drop everything from the first `<|...|>` marker on.
  let text = stripModelArtifacts(String(raw ?? ""));
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/~~~[\s\S]*?~~~/g, " ");
  text = text.replace(/`([^`]*)`/g, "$1");
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/https?:\/\/\S+/g, " ");
  text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, "");
  text = text.replace(/^[ \t]*[-*+][ \t]+/gm, "");
  text = text.replace(/^[ \t]*\d+[.)][ \t]+/gm, "");
  text = text.replace(/^[ \t]*>[ \t]+/gm, "");
  // Markdown tables: drop separator rows and turn pipes into pauses.
  text = text.replace(/^[ \t]*\|?[\s:|-]*-{3,}[\s:|-]*$/gm, " ");
  text = text.replace(/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, " ");
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
  text = text.replace(/\*([^*]+)\*/g, "$1");
  text = text.replace(/__([^_]+)__/g, "$1");
  text = text.replace(/~~([^~]+)~~/g, "$1");
  text = text.replace(/[*#`~]/g, " ");
  text = text.replace(/\|/g, " ");
  text = stripEmoji(text);
  text = text.replace(/\s+/g, " ").trim();
  if (text.length <= cap) return text;

  const window = text.slice(0, cap + 1);
  // 1) Prefer the last full sentence inside the window.
  const sentence = Math.max(
    window.lastIndexOf(". "),
    window.lastIndexOf("! "),
    window.lastIndexOf("? "),
    window.lastIndexOf("… "),
  );
  if (sentence >= Math.floor(cap * 0.4)) return window.slice(0, sentence + 1).trim();
  if (/[.!?…]/.test(text.charAt(cap - 1))) return text.slice(0, cap).trim();
  // 2) Otherwise stop at a clause boundary.
  const clause = Math.max(
    window.lastIndexOf(", "),
    window.lastIndexOf("; "),
    window.lastIndexOf(": "),
    window.lastIndexOf(" — "),
    window.lastIndexOf(" - "),
  );
  if (clause >= Math.floor(cap * 0.5)) {
    return window.slice(0, clause).replace(/[\s,;:—-]+$/, "").trim() + ".";
  }
  // 3) Otherwise cut on a word boundary.
  const space = window.lastIndexOf(" ");
  const cut = space > Math.floor(cap * 0.5) ? window.slice(0, space) : text.slice(0, cap);
  const clean = cut.replace(/[\s,;:—-]+$/, "").trim();
  return /[.!?…]$/.test(clean) ? clean : clean + ".";
}


// ── Spoken closing intent ("obrigado", "valeu", "tchau"...) ────────────────

// Words that signal the user is thanking or saying goodbye.
const CLOSING_STRONG = new Set([
  "obrigado",
  "obrigada",
  "obrigados",
  "obrigadas",
  "brigado",
  "brigada",
  "valeu",
  "valew",
  "agradeco",
  "agradecemos",
  "grato",
  "grata",
  "thanks",
  "thank",
  "thx",
  "tchau",
  "falou",
  "flw",
]);

// Everything else that may appear in a pure thank-you/goodbye sentence.
// A sentence with any word outside this list ("obrigado, manda um oi") is a
// new request, not a closing, so the conversation keeps going.
const CLOSING_FILLER = new Set([
  ...CLOSING_STRONG,
  "muito",
  "mesmo",
  "demais",
  "bastante",
  "de",
  "nada",
  "por",
  "tudo",
  "ai",
  "hein",
  "viu",
  "ta",
  "to",
  "estou",
  "bem",
  "ok",
  "okay",
  "beleza",
  "blz",
  "perfeito",
  "show",
  "otimo",
  "otima",
  "boa",
  "bom",
  "dia",
  "tarde",
  "noite",
  "era",
  "e",
  "isso",
  "disso",
  "so",
  "hoje",
  "entao",
  "ate",
  "mais",
  "logo",
  "breve",
  "falamos",
  "depois",
  "pode",
  "parar",
  "encerrar",
  "finalizar",
  "fechar",
  "sair",
  "nao",
  "precisa",
  "agora",
  "ja",
  "eu",
  "te",
  "me",
  "mim",
  "pela",
  "pelo",
  "ajuda",
  "atencao",
  "com",
  "voce",
  "vc",
  "tambem",
  "sim",
  "querido",
  "querida",
  "amigo",
  "amiga",
  "cara",
  "tranquilo",
  "sussa",
]);

function foldSpeech(raw: string): string {
  return String(raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when a spoken voice turn is just a thank-you / goodbye ("obrigado",
 * "muito obrigado pela ajuda", "valeu, era isso", "tchau"...) with no new
 * request attached. The island then speaks its reply and ends the hands-free
 * conversation instead of listening again.
 */
export function isVoiceClosing(raw: string): boolean {
  const original = String(raw ?? "").trim();
  if (!original) return false;
  const norm = foldSpeech(original);
  if (!norm) return false;
  const tokens = norm.split(" ");
  const strong =
    tokens.some((t) => CLOSING_STRONG.has(t)) || /\bate (mais|logo|breve)\b/.test(norm);
  if (!strong) return false;
  return tokens.every((t) => CLOSING_FILLER.has(t));
}

/** Pick the best installed synthesis voice for a language tag ("pt-BR", "en-US"...). */
export function pickVoice(voices: SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice | null {
  const want = lang.toLowerCase().replace("_", "-");
  const base = want.split("-")[0];
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;
  for (const v of voices) {
    const vl = (v.lang || "").toLowerCase().replace("_", "-");
    let score = -1;
    if (vl === want) score = 100;
    else if (vl.split("-")[0] === base) score = 80;
    if (score < 0) continue;
    if (v.default) score += 5;
    if (v.localService) score += 3;
    if (/natural|neural/i.test(v.name)) score += 2;
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best;
}

/** The UI language as a speech tag, defaulting to Brazilian Portuguese. */
export function defaultVoiceLang(): string {
  const nav = typeof navigator !== "undefined" ? navigator.language || "" : "";
  if (/^pt\b/i.test(nav)) return "pt-BR";
  return nav || "pt-BR";
}

/** Some WebView2 builds only fill the voice list after `voiceschanged`. */
export function warmUpSpeech(): void {
  if (!speechSynthesisAvailable()) return;
  try {
    window.speechSynthesis.getVoices();
    window.speechSynthesis.addEventListener("voiceschanged", () => {
      window.speechSynthesis.getVoices();
    });
  } catch {
    // ignore
  }
}

export interface VoiceSessionCallbacks {
  onPhase?: (phase: VoicePhase) => void;
  /** Live (interim) transcript while the user speaks. */
  onPartial?: (text: string) => void;
  /** Trimmed final transcript after the utterance ends. */
  onFinal?: (text: string) => void;
  /**
   * Listening ended without any final transcript while the recognition was
   * still active (WebView2 does this silently after a pause). The caller can
   * decide whether to listen again (conversation mode) or stay idle.
   */
  onSilentEnd?: () => void;
  onError?: (message: string, code: string) => void;
}

/**
 * One recognition + one utterance at a time. The island owns the conversation
 * loop; this class only wraps the browser APIs and reports what happened.
 */
export class VoiceSession {
  phase: VoicePhase = "idle";
  lang: string;
  private cb: VoiceSessionCallbacks;
  private recognition: RecognitionLike | null = null;
  private speakDone: (() => void) | null = null;
  private engine: VoiceEngine = "kokoro";
  private kokoroVoice = normalizeKokoroVoice("pm_alex");
  private speed = DEFAULT_KOKORO_SPEED;
  private speakSeq = 0;

  constructor(cb: VoiceSessionCallbacks = {}) {
    this.cb = cb;
    this.lang = defaultVoiceLang();
  }

  setLanguage(lang: string) {
    const clean = (lang || "").trim();
    if (clean) this.lang = clean;
  }

  /** Reply engine: local Kokoro TTS ("kokoro") or the OS voice ("system"). */
  setEngine(engine: string, kokoroVoice: string, speed: number = DEFAULT_KOKORO_SPEED) {
    this.engine = engine === "system" ? "system" : "kokoro";
    this.kokoroVoice = normalizeKokoroVoice(kokoroVoice);
    this.speed = normalizeKokoroSpeed(speed);
  }

  get supported(): boolean {
    return recognitionAvailable();
  }

  private setPhase(next: VoicePhase) {
    if (this.phase === next) return;
    this.phase = next;
    this.cb.onPhase?.(next);
  }

  /**
   * Start listening for one utterance. Resolves false (and reports the reason)
   * when recognition is unavailable or the microphone cannot be opened.
   */
  start(): boolean {
    const Ctor = recognitionCtor();
    if (!Ctor) {
      this.cb.onError?.(
        "Reconhecimento de voz não está disponível neste WebView. No Windows, atualize o WebView2 (Edge) e tente de novo.",
        "unsupported",
      );
      return false;
    }
    this.stopSpeaking();
    this.abortRecognition();

    const rec = new Ctor();
    this.recognition = rec;
    rec.lang = this.lang;
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    let finalText = "";
    rec.onstart = () => {
      if (this.recognition === rec) this.setPhase("listening");
    };
    rec.onresult = (ev) => {
      let interim = "";
      const results = ev.results;
      for (let i = ev.resultIndex; i < results.length; i++) {
        const result = results[i];
        const piece = result?.[0]?.transcript ?? "";
        if (result?.isFinal) finalText += piece;
        else interim += piece;
      }
      const shown = (finalText + interim).trim();
      if (shown) this.cb.onPartial?.(shown);
    };
    rec.onerror = (ev) => {
      const code = ev.error || "unknown";
      // Errors from a recognition we already aborted/replaced are stale: ignore
      // them instead of knocking a newer listening turn back to idle.
      if (this.recognition !== rec) return;
      this.recognition = null;
      this.setPhase("idle");
      if (code === "aborted") {
        // The runtime aborted on its own (our cancel() cleared `recognition`
        // first, so it never reaches here): treat like a silent end.
        this.cb.onSilentEnd?.();
        return;
      }
      this.cb.onError?.(voiceErrorMessage(code), code);
    };
    rec.onend = () => {
      if (this.recognition !== rec) return;
      this.recognition = null;
      this.setPhase("idle");
      const text = finalText.trim();
      if (text) this.cb.onFinal?.(text);
      else this.cb.onSilentEnd?.();
    };

    try {
      rec.start();
      this.setPhase("listening");
      return true;
    } catch (err) {
      this.recognition = null;
      this.setPhase("idle");
      const msg = err instanceof Error ? err.message : String(err);
      this.cb.onError?.(`Não consegui abrir o microfone: ${msg}`, "start");
      return false;
    }
  }

  /** Ask recognition to finish: the pending final transcript is still delivered. */
  stop() {
    const rec = this.recognition;
    if (!rec) {
      if (this.phase === "listening") this.setPhase("idle");
      return;
    }
    try {
      rec.stop();
    } catch {
      // ignore
    }
  }

  /** Abort recognition discarding any pending transcript (Escape / close / mic off). */
  cancel() {
    const rec = this.recognition;
    this.recognition = null;
    if (rec) {
      try {
        rec.abort();
      } catch {
        // ignore
      }
    }
    if (this.phase === "listening") this.setPhase("idle");
  }

  private abortRecognition() {
    const rec = this.recognition;
    this.recognition = null;
    if (rec) {
      try {
        rec.abort();
      } catch {
        // ignore
      }
    }
  }

  /** Stop any reply being spoken right now (resolves a pending `speak`). */
  stopSpeaking() {
    this.speakSeq++;
    kokoroStopSpeaking();
    if (speechSynthesisAvailable()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    const done = this.speakDone;
    this.speakDone = null;
    if (this.phase === "speaking") this.setPhase("idle");
    done?.();
  }

  /**
   * Read `text` out loud. Uses the local Kokoro neural voice when available
   * (and selected in settings), then falls back to the OS speech synthesis.
   * Resolves when speech ends, when it is cancelled, or after a safety cap for
   * runtimes that never fire `onend`.
   */
  async speak(text: string): Promise<void> {
    const clean = speechText(text);
    if (!clean) return;
    this.stopSpeaking();
    this.stop();
    const seq = ++this.speakSeq;

    // Preferred engine: local Kokoro (kokoro-onnx) through the Rust worker.
    if (this.engine !== "system" && kokoroAvailable()) {
      this.setPhase("speaking");
      const handled = await kokoroSpeak(clean, this.kokoroVoice, this.speed);
      if (seq !== this.speakSeq) return;
      if (handled) {
        if (this.phase === "speaking") this.setPhase("idle");
        return;
      }
      // Worker/model unavailable: fall through to the system voice below.
      if (this.phase !== "speaking") this.setPhase("speaking");
    }

    if (!speechSynthesisAvailable()) {
      if (this.phase === "speaking") this.setPhase("idle");
      return;
    }
    await new Promise<void>((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (this.speakDone === finish) this.speakDone = null;
        if (seq !== this.speakSeq) {
          resolve();
          return;
        }
        if (this.phase === "speaking") this.setPhase("idle");
        resolve();
      };
      const utter = new SpeechSynthesisUtterance(clean);
      utter.lang = this.lang;
      const voices = window.speechSynthesis.getVoices();
      const voice = pickVoice(voices, this.lang);
      try {
        if (voice) utter.voice = voice;
      } catch {
        // Some runtimes expose voices that cannot be assigned: keep the default.
      }
      utter.rate = Math.min(1.6, Math.max(0.8, 1.04 * this.speed));
      utter.pitch = 1;
      utter.onstart = () => {
        if (seq === this.speakSeq) this.setPhase("speaking");
      };
      utter.onend = finish;
      utter.onerror = finish;
      this.speakDone = finish;
      this.setPhase("speaking");
      try {
        window.speechSynthesis.speak(utter);
      } catch {
        finish();
        return;
      }
      const capMs = Math.min(60_000, Math.max(4_000, (clean.length * 95) / this.speed));
      window.setTimeout(finish, capMs);
    });
  }
}
