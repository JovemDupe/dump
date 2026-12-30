// Central app state for the island (UI-only for now; hooks/integrations will feed it later).

import type { IslandMode, IslandViewName } from "./layout";
import type { GitHubActivity } from "./github";
import type { ChatAction } from "./actions";
import type { WaContactCandidate } from "./bridge";
import type { WeatherReport } from "./weather";
import { BEAM_MODEL_ID } from "./models";
import { stripModelArtifacts } from "./text";

/** Contact resolution for a pending WhatsApp action (before confirmation). */
export interface WhatsAppLookup {
  actionId: number;
  query: string;
  status: "searching" | "done" | "error";
  candidates: WaContactCandidate[];
  selected: WaContactCandidate | null;
  error: string;
}

export interface ApprovalInfo {
  id: string;
  sessionId: string;
  pillId: string;
  tool: string;
  command: string;
  projectName: string;
  queueCount: number;
}

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface QuestionInfo {
  id: string;
  sessionId: string;
  pillId: string;
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect: boolean;
  projectName: string;
}

export interface PlanInfo {
  id: string;
  sessionId: string;
  pillId: string;
  projectName: string;
  title: string;
  /** Raw plan text from the agent's ExitPlanMode tool input. */
  plan: string;
}

/** A chat action (WhatsApp message, Gmail compose, Calendar event) waiting for confirmation. */
export interface PendingAction {
  id: number;
  action: ChatAction;
}

export interface AppSettings {
  soundEnabled: boolean;
  soundVolume: number;
  autoCloseInterval: number;
  absenceInterval: number;
  openOnHover: boolean;
  islandDisplay: string;
  hooksInstalled: boolean;
  /** GitHub repository ("owner/repo") whose latest release is checked for updates. */
  updateRepo: string;
  /** OpenCode chat connection: "direct" (local CLI, no API key) or "api" (OpenCode Go key). */
  opencodeMode: string;
  /** Chat model: "auto" (by request difficulty) or a model id from core/models. */
  chatModel: string;
  /** Language for voice commands and spoken replies ("pt-BR" by default). */
  voiceLanguage: string;
  /** Read assistant replies out loud when the turn came from voice. */
  voiceReplies: boolean;
  /** Reply voice engine: "kokoro" (local neural TTS) or "system" (OS voices). */
  voiceEngine: string;
  /** Kokoro voice id: pf_dora, pm_alex or pm_santa. */
  kokoroVoice: string;
  /** Speaking rate multiplier (1.2 is a natural brisk pace; 0.8–1.6). */
  voiceSpeed: number;
  /** Hands-free wake word: saying "Dump" opens the chat and starts the conversation. */
  wakeWordEnabled: boolean;
  /** City pinned to the weather view, stored as JSON (empty until the person picks one). */
  weatherPlace: string;
  /** Weather unit: "c" (Celsius) or "f" (Fahrenheit). */
  weatherUnit: string;
}

/** A visible alert in the chat card (limited/paid model, limit exceeded, failure). */
export interface ChatAlert {
  kind: "warn" | "error" | "ok";
  text: string;
  at: number;
}

const SETTINGS_KEY = "dump:settings";
const CHAT_HISTORY_KEY = "dump:chatHistory";

const CHAT_HISTORY_MAX = 60;

function loadChatHistory(): { role: string; text: string }[] {
  try {
    const raw = localStorage.getItem(CHAT_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m): m is { role: string; text: string } =>
          !!m &&
          typeof m === "object" &&
          typeof (m as { role?: unknown }).role === "string" &&
          typeof (m as { text?: unknown }).text === "string",
      )
      .slice(-CHAT_HISTORY_MAX)
      .map((m) => ({
        role: m.role,
        text: m.role === "assistant" ? stripModelArtifacts(m.text) : m.text,
      }));
  } catch {
    return [];
  }
}

/** Persist the chat log so the conversation survives an app restart. */
export function saveChatHistory(history: { role: string; text: string }[]) {
  try {
    const clean = history.slice(-CHAT_HISTORY_MAX).map((m) => ({
      role: m.role,
      text: m.role === "assistant" ? stripModelArtifacts(m.text) : m.text,
    }));
    localStorage.setItem(CHAT_HISTORY_KEY, JSON.stringify(clean));
  } catch {
    // ignore
  }
}

function defaultSettings(): AppSettings {
  return {
    soundEnabled: true,
    soundVolume: 0.12,
    autoCloseInterval: 15,
    absenceInterval: 180,
    openOnHover: false,
    islandDisplay: "primary",
    hooksInstalled: false,
    updateRepo: "JovemDupe/dump",
    opencodeMode: "direct",
    chatModel: BEAM_MODEL_ID,
    voiceLanguage: "pt-BR",
    voiceReplies: true,
    voiceEngine: "kokoro",
    kokoroVoice: "pm_alex",
    voiceSpeed: 1.2,
    wakeWordEnabled: true,
    weatherPlace: "",
    weatherUnit: "c",
  };
}

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaultSettings();
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const merged = { ...defaultSettings(), ...parsed };
    // Beam (OpenCode Go, sem limite) is the default for everything right now:
    // move installs still pinned to the old limited free model to Beam.
    if (!merged.chatModel || merged.chatModel === "opencode/deepseek-v4.1-flash-free") {
      merged.chatModel = BEAM_MODEL_ID;
    }
    // First build with a speed control: old installs were on the default Dora
    // voice at 1.0×. Move them to Alex (less accented) and a brisker 1.2×;
    // the user can still pick any voice/speed in Configurações > Voz.
    if (parsed.voiceSpeed === undefined) {
      if (!parsed.kokoroVoice || parsed.kokoroVoice === "pf_dora") merged.kokoroVoice = "pm_alex";
      merged.voiceSpeed = 1.2;
    }
    const speed = Number(merged.voiceSpeed);
    merged.voiceSpeed = Number.isFinite(speed) ? Math.min(1.6, Math.max(0.8, speed)) : 1.2;
    return merged;
  } catch {
    return defaultSettings();
  }
}

class Store {
  mode: IslandMode = "hidden";
  view: IslandViewName = "overview";
  /** Placeholder task names (real agent sessions come with the hook server). */
  tasks: string[] = [];
  lastActivity = performance.now();
  /** When a chat/agent turn last finished (performance.now), for the brief happy eyes. */
  finishedAt = 0;
  soundEnabled = true;
  /** Last known pointer position in panel coordinates (720x320). */
  lastCursor = { x: -10_000, y: -10_000 };
  /** True while the mascot is living on the desktop (not in the island). */
  mochiOnDesktop = false;
  /** Paused (updates, etc.) — kept for API parity. */
  paused = false;

  settings: AppSettings = loadSettings();

  /** Pill ids that currently have a live session. */
  runningPills = new Set<string>();
  /** Per-pill step lines for the ticker. */
  pillSteps: Record<string, string[]> = {};
  /** Per-pill bot state name (working/thinking/finished/...). */
  pillState: Record<string, string> = {};

  /** A permission request waiting for an answer. */
  pendingApproval: ApprovalInfo | null = null;
  /** A question waiting for an answer. */
  pendingQuestion: QuestionInfo | null = null;
  /** An ExitPlanMode plan waiting for approval. */
  pendingPlan: PlanInfo | null = null;
  /** A chat integration action (WhatsApp / Gmail / Calendar) waiting for in-app confirmation. */
  pendingAction: PendingAction | null = null;
  /** WhatsApp contact resolution shown inside the confirm card. */
  whatsappLookup: WhatsAppLookup | null = null;
  /** Folded cards keep the island pinned so they can be reopened. */
  isPinned = false;

  // ── Integrações (OpenCode e GitHub) ─────────────────────────────────────
  demoPaused = false;
  activeIntegrations: string[] = [];

  githubStats: { totalRepos: number; totalStars: number } = { totalRepos: 0, totalStars: 0 };
  githubError: string | null = null;
  githubLoaded = false;
  githubLogin = "";
  githubActivity: GitHubActivity | null = null;
  /** Last weather report for the pinned city (the view keeps it fresh). */
  weather: WeatherReport | null = null;

  /** File being dragged over the island. */
  fileDragOver = false;
  /** Files dropped (paths); primary is droppedFile. */
  droppedFiles: string[] = [];
  /** Primary dropped file after ingest. */
  droppedFile: { name: string; path: string } | null = null;
  /** Upload progress 0..1 while copying to inbox. */
  uploadProgress = 0;
  uploadStartTime = 0;
  uploadDuration = 1500;
  /** Context attached to the prompt view (file or window). */
  promptContext: { kind: "file"; name: string; path: string } | null = null;
  /** Chat history for the prompt view (persisted across restarts). */
  chatHistory: { role: string; text: string }[] = loadChatHistory();
  /** Current chat alert (limited/paid model warning, limit exceeded, failure). */
  chatAlert: ChatAlert | null = null;

  private listeners = new Set<() => void>();

  defaultView(): IslandViewName {
    if (this.pendingApproval) return "approval";
    if (this.pendingPlan) return "plan";
    if (this.pendingQuestion) return "question";
    if (this.pendingAction) return "confirm";
    return this.tasks.length === 0 ? "empty" : "overview";
  }

  persistSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // ignore
    }
  }

  notify() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // ignore
    }
    for (const fn of [...this.listeners]) fn();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

export const State = new Store();

// Keep the legacy top-level soundEnabled in sync with settings for callers that
// still read State.soundEnabled directly.
Object.defineProperty(State, "soundEnabled", {
  get() {
    return (this as Store).settings.soundEnabled;
  },
  set(v: boolean) {
    (this as Store).settings.soundEnabled = v;
  },
});
