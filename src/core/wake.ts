// Hands-free wake word ("Dump") built on the same free Web Speech API used for
// voice commands. It runs while the app is idle, triggers a real conversation
// (via the island) as soon as the word is recognised, and pauses while the
// microphone belongs to a voice turn or reply.

interface WakeAlternative {
  transcript: string;
}

interface WakeResult {
  isFinal: boolean;
  length: number;
  [index: number]: WakeAlternative;
}

interface WakeRecognitionEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: WakeResult;
  };
}

interface WakeRecognitionErrorEvent {
  error?: string;
  message?: string;
}

interface WakeRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onresult: ((event: WakeRecognitionEvent) => void) | null;
  onerror: ((event: WakeRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
}

type WakeRecognitionCtor = new () => WakeRecognitionLike;

function wakeRecognitionCtor(): WakeRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: WakeRecognitionCtor;
    webkitSpeechRecognition?: WakeRecognitionCtor;
  };
  const ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  return typeof ctor === "function" ? ctor : null;
}

/** The spoken word that opens the conversation. */
export const WAKE_WORD = "Dump";

// Variants the pt-BR speech service may produce for the English name "Dump".
const WAKE_TOKENS = new Set(["dump", "dumpi", "dumpe", "dunp", "dum", "damp", "domp", "dumb"]);

function foldWord(word: string): string {
  return word.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export interface WakeMatch {
  matched: boolean;
  /** Words heard after the wake word, if the user said the command in one go. */
  remainder: string;
}

/** Look for the wake word as a whole token anywhere in a transcript. */
export function findWakeWord(transcript: string): WakeMatch {
  const words = String(transcript ?? "").match(/[\p{L}\p{N}]+/gu) ?? [];
  for (let i = 0; i < words.length; i++) {
    if (WAKE_TOKENS.has(foldWord(words[i]))) {
      return { matched: true, remainder: words.slice(i + 1).join(" ") };
    }
  }
  return { matched: false, remainder: "" };
}

export interface WakeListenerCallbacks {
  onWake: (remainder: string) => void;
  onActive?: (active: boolean) => void;
  onBlocked?: () => void;
}

export class WakeWordListener {
  lang: string;
  private cb: WakeListenerCallbacks;
  private rec: WakeRecognitionLike | null = null;
  private want = false;
  private blocked = false;
  private timer: number | null = null;
  private failures = 0;
  private active = false;

  constructor(cb: WakeListenerCallbacks, lang = "pt-BR") {
    this.cb = cb;
    this.lang = lang;
  }

  setLanguage(lang: string) {
    const clean = (lang || "").trim();
    if (!clean || clean === this.lang) return;
    this.lang = clean;
    if (this.want && !this.blocked) this.restart();
  }

  get listening(): boolean {
    return this.active;
  }

  get waitingForGesture(): boolean {
    return this.want && this.blocked;
  }

  /** Ask the listener to stay ready. Idempotent while already running. */
  start() {
    if (this.want) {
      if (this.blocked) return;
      if (!this.rec && this.timer == null) this.arm(0);
      return;
    }
    this.want = true;
    this.blocked = false;
    this.failures = 0;
    this.arm(0);
  }

  /** Stop listening immediately (conversation active, speaking, disabled). */
  stop() {
    this.want = false;
    this.blocked = false;
    this.failures = 0;
    this.clearTimer();
    this.dropRec();
    this.setActive(false);
  }

  /** A permission block can be cleared after the first user gesture in the app. */
  retryFromGesture() {
    if (!this.want) return;
    if (!this.blocked) {
      if (!this.rec && this.timer == null) this.arm(0);
      return;
    }
    this.blocked = false;
    this.failures = 0;
    this.arm(0);
  }

  private restart() {
    this.dropRec();
    this.clearTimer();
    this.arm(0);
  }

  private clearTimer() {
    if (this.timer != null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private setActive(next: boolean) {
    if (this.active === next) return;
    this.active = next;
    this.cb.onActive?.(next);
  }

  private dropRec() {
    const rec = this.rec;
    this.rec = null;
    if (!rec) return;
    rec.onstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      rec.abort();
    } catch {
      // ignore
    }
  }

  private arm(delay: number) {
    if (!this.want || this.blocked || this.rec) return;
    this.clearTimer();
    if (delay > 0) {
      this.timer = window.setTimeout(() => {
        this.timer = null;
        this.spawn();
      }, delay);
      return;
    }
    this.spawn();
  }

  private spawn() {
    if (!this.want || this.blocked || this.rec) return;
    const Ctor = wakeRecognitionCtor();
    if (!Ctor) return;
    const rec = new Ctor();
    this.rec = rec;
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      if (this.rec !== rec) return;
      this.failures = 0;
      this.setActive(true);
    };
    rec.onresult = (ev) => {
      if (this.rec !== rec) return;
      let transcript = "";
      const results = ev.results;
      const from = Math.min(ev.resultIndex || 0, results.length);
      for (let i = from; i < results.length; i++) {
        transcript += results[i]?.[0]?.transcript ?? "";
      }
      if (!transcript.trim()) return;
      const match = findWakeWord(transcript);
      if (!match.matched) return;
      // Hand the mic straight to the conversation: detach this listener first
      // so its abort/end callbacks cannot restart it over the voice session.
      this.want = false;
      this.clearTimer();
      this.rec = null;
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // ignore
      }
      this.setActive(false);
      this.cb.onWake(match.remainder);
    };
    rec.onerror = (ev) => {
      if (this.rec !== rec) return;
      const code = ev.error || "unknown";
      if (code === "not-allowed" || code === "service-not-allowed") {
        this.rec = null;
        rec.onstart = null;
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        try {
          rec.abort();
        } catch {
          // ignore
        }
        this.blocked = true;
        this.setActive(false);
        this.cb.onBlocked?.();
        return;
      }
      if (code === "network" || code === "audio-capture") {
        this.failures = Math.min(5, this.failures + 1);
      }
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this.rec = null;
      this.setActive(false);
      if (!this.want) return;
      // WebView2 ends recognition after a pause: keep the wake word armed.
      this.arm(220 + this.failures * 650);
    };

    try {
      rec.start();
    } catch (err) {
      if (this.rec === rec) this.rec = null;
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      const msg = err instanceof Error ? err.message : String(err);
      if (/not.?allowed|permission|denied/i.test(msg)) {
        this.blocked = true;
        this.setActive(false);
        this.cb.onBlocked?.();
        return;
      }
      this.failures = Math.min(5, this.failures + 1);
      this.arm(550 + this.failures * 600);
    }
  }
}
