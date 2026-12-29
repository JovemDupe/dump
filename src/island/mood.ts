// Moods for the mascot eyes. The island and the desktop Mochi both feed these
// from real app state (agent hooks, views, voice phase), so the eyes react to
// what is actually happening instead of only blinking.

export type Mood =
  | "neutral"
  | "happy"
  | "thinking"
  | "focused"
  | "confused"
  | "angry"
  | "sleepy"
  | "surprised"
  | "speaking";

export interface MoodInput {
  /** Island paused by the user (tray menu or shortcut). */
  paused?: boolean;
  /** File being dragged over the island. */
  dragOver?: boolean;
  /** Voice session phase. */
  voice?: "idle" | "listening" | "speaking";
  /** Transient chat alert. */
  alert?: "warn" | "error" | "ok" | null;
  /** Current view name (`greeting`, `question`, ...). */
  view?: string;
  /** Strongest pill state among the running agents. */
  pillState?: string;
  /** Milliseconds since the user last interacted with the island. */
  idleMs?: number;
}

/** After this long without interaction the eyes get heavy. */
export const SLEEPY_AFTER_MS = 10 * 60_000;

/** Pill states ordered from the loudest to the quietest. */
const PILL_PRIORITY = [
  "error",
  "ratelimit",
  "question",
  "approval",
  "thinking",
  "working",
  "finished",
  "idle",
] as const;

/** Pick the pill state that deserves the eyes' attention. */
export function dominantPillState(states: Record<string, string> | undefined): string | undefined {
  if (!states) return undefined;
  const present = new Set(Object.values(states));
  return PILL_PRIORITY.find((state) => present.has(state));
}

const VIEW_MOODS: Record<string, Mood> = {
  greeting: "happy",
  question: "confused",
  approval: "focused",
  confirm: "focused",
  plan: "thinking",
  prompt: "focused",
  upload: "focused",
  uploading: "focused",
  choose: "thinking",
  quick: "focused",
  whatsNew: "happy",
};

const PILL_MOODS: Record<string, Mood> = {
  thinking: "thinking",
  working: "focused",
  finished: "happy",
  error: "angry",
  ratelimit: "sleepy",
  question: "confused",
  approval: "surprised",
  idle: "neutral",
};

/**
 * Resolve which mood the eyes should show. Order matters: things the user is
 * doing right now (dragging, pausing, talking) win over background agent work.
 */
export function moodFor(input: MoodInput): Mood {
  if (input.dragOver) return "surprised";
  if (input.paused) return "sleepy";
  if (input.voice === "speaking") return "speaking";
  if (input.voice === "listening") return "surprised";
  if (input.alert === "error") return "angry";
  if (input.alert === "warn") return "confused";
  if (input.alert === "ok") return "happy";

  const view = input.view ? VIEW_MOODS[input.view] : undefined;
  if (view) return view;

  const pill = input.pillState ? PILL_MOODS[input.pillState] : undefined;
  if (pill) return pill;

  if ((input.idleMs ?? 0) >= SLEEPY_AFTER_MS) return "sleepy";
  return "neutral";
}
