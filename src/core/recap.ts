// Weekly recap: local turn log persisted in localStorage, summarized by ISO week
// (Monday–Sunday, local time). Mirrors Coucou's recap/summary semantics in a
// compact form that fits dump's hook pipeline.

export interface RecapTurn {
  agent: string;
  project: string;
  /** Unix seconds. */
  start: number;
  end: number;
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
  commandsRun: number;
  questions: number;
}

export interface WeeklySummary {
  /** Unix seconds, Monday 00:00 local. */
  weekStart: number;
  /** Unix seconds, next Monday 00:00 local (exclusive). */
  weekEnd: number;
  totalMinutes: number;
  sessionCount: number;
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
  commandsRun: number;
  questions: number;
  topAgent: string;
  topProject: string;
  busiestDay: string;
  longestSessionMinutes: number;
}

const RECAP_KEY = "dump:recapTurns";
/** Keep roughly two months of daily turns. */
const KEEP_DAYS = 70;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Monday 00:00 local of the week containing `d`. */
export function mondayOf(d: Date): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (out.getDay() + 6) % 7; // Monday = 0
  out.setDate(out.getDate() - dow);
  return out;
}

export function currentWeekStart(now = new Date()): Date {
  return mondayOf(now);
}

export function previousWeekStart(now = new Date()): Date {
  const m = mondayOf(now);
  return new Date(m.getFullYear(), m.getMonth(), m.getDate() - 7);
}

/** Local YYYY-MM-DD key for a unix-seconds timestamp. */
export function dayKey(sec: number): string {
  const d = new Date(sec * 1000);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** Union of the turn intervals (seconds), so overlapping sessions don't double-count. */
export function mergedSeconds(turns: RecapTurn[]): number {
  const spans = turns
    .map((t) => ({ a: Math.min(t.start, t.end), b: Math.max(t.start, t.end) }))
    .sort((x, y) => x.a - y.a);
  let total = 0;
  let curA = 0;
  let curB = -1;
  for (const s of spans) {
    if (s.a > curB) {
      if (curB > curA) total += curB - curA;
      curA = s.a;
      curB = s.b;
    } else if (s.b > curB) {
      curB = s.b;
    }
  }
  if (curB > curA) total += curB - curA;
  return Math.max(0, total);
}

function topOf(counts: Map<string, number>, fallback: string): string {
  let best = fallback;
  let bestN = 0;
  for (const [name, n] of counts) {
    if (n > bestN) {
      best = name;
      bestN = n;
    }
  }
  return best;
}

export function summarize(turns: RecapTurn[], weekStart: Date): WeeklySummary {
  const start = Math.floor(weekStart.getTime() / 1000);
  const end = Math.floor((weekStart.getTime() + 7 * DAY_MS) / 1000);
  const inWeek = turns.filter((t) => t.start >= start && t.start < end);
  const agents = new Map<string, number>();
  const projects = new Map<string, number>();
  const days = new Map<string, number>();
  let filesChanged = 0;
  let linesAdded = 0;
  let linesRemoved = 0;
  let commandsRun = 0;
  let questions = 0;
  let longest = 0;
  for (const t of inWeek) {
    agents.set(t.agent, (agents.get(t.agent) ?? 0) + 1);
    projects.set(t.project, (projects.get(t.project) ?? 0) + 1);
    const key = dayKey(t.start);
    const mins = Math.max(0, t.end - t.start) / 60;
    days.set(key, (days.get(key) ?? 0) + mins);
    filesChanged += t.filesChanged;
    linesAdded += t.linesAdded;
    linesRemoved += t.linesRemoved;
    commandsRun += t.commandsRun;
    questions += t.questions;
    longest = Math.max(longest, mins);
  }
  let busiest = "";
  let busiestMins = 0;
  for (const [key, mins] of days) {
    if (mins > busiestMins) {
      busiest = key;
      busiestMins = mins;
    }
  }
  let busiestDay = "";
  if (busiest) {
    const [y, m, d] = busiest.split("-").map(Number);
    const label = new Intl.DateTimeFormat("pt-BR", { weekday: "long" }).format(new Date(y, m - 1, d));
    busiestDay = label.charAt(0).toUpperCase() + label.slice(1);
  }
  return {
    weekStart: start,
    weekEnd: end,
    totalMinutes: Math.round(mergedSeconds(inWeek) / 60),
    sessionCount: inWeek.length,
    filesChanged,
    linesAdded,
    linesRemoved,
    commandsRun,
    questions,
    topAgent: topOf(agents, ""),
    topProject: topOf(projects, ""),
    busiestDay,
    longestSessionMinutes: Math.round(longest),
  };
}

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)}min`;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return m === 0 ? `${h}h` : `${h}h ${m}min`;
}

export function formatCount(n: number): string {
  if (Math.abs(n) < 1000) return String(n);
  const k = n / 1000;
  return `${k >= 10 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k`;
}

/** "7 – 13 dez" when both endpoints share a month, else "28 set – 4 out". */
export function weekRangeLabel(weekStart: Date): string {
  const end = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 6);
  const fmt = (d: Date, withMonth: boolean) => {
    const raw = new Intl.DateTimeFormat("pt-BR", withMonth ? { day: "numeric", month: "short" } : { day: "numeric" }).format(d);
    return raw.replace(/\bde\b\s*/g, "").replace(/\./g, "").trim();
  };
  if (weekStart.getMonth() === end.getMonth()) {
    return `${fmt(weekStart, false)} – ${fmt(end, true)}`;
  }
  return `${fmt(weekStart, true)} – ${fmt(end, true)}`;
}

// ── Persistence ─────────────────────────────────────────────────────────────

export function loadRecapTurns(): RecapTurn[] {
  try {
    const raw = localStorage.getItem(RECAP_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (t): t is RecapTurn =>
        !!t && typeof t === "object" && typeof (t as RecapTurn).start === "number" && typeof (t as RecapTurn).end === "number",
    );
  } catch {
    return [];
  }
}

export function saveRecapTurn(turn: RecapTurn): void {
  try {
    const cutoff = Math.floor(Date.now() / 1000) - KEEP_DAYS * 24 * 60 * 60;
    const turns = loadRecapTurns().filter((t) => t.end >= cutoff);
    turns.push(turn);
    turns.sort((a, b) => a.start - b.start);
    localStorage.setItem(RECAP_KEY, JSON.stringify(turns));
  } catch {
    // ignore
  }
}

/** Deterministic sample turns for the previous week (browser preview, demos). */
export function sampleRecapTurns(now = new Date()): RecapTurn[] {
  const monday = previousWeekStart(now);
  const at = (dayOffset: number, hour: number, minute = 0) =>
    Math.floor(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + dayOffset, hour, minute).getTime() / 1000);
  const turn = (
    agent: string,
    project: string,
    dayOffset: number,
    hour: number,
    minutes: number,
    extra: Partial<RecapTurn> = {},
  ): RecapTurn => ({
    agent,
    project,
    start: at(dayOffset, hour),
    end: at(dayOffset, hour) + minutes * 60,
    filesChanged: 0,
    linesAdded: 0,
    linesRemoved: 0,
    commandsRun: 0,
    questions: 0,
    ...extra,
  });
  return [
    turn("Claude", "dump", 0, 9, 42, { filesChanged: 4, linesAdded: 212, linesRemoved: 38, commandsRun: 7, questions: 1 }),
    turn("Claude", "dump", 0, 11, 18, { filesChanged: 2, linesAdded: 46, linesRemoved: 12, commandsRun: 3 }),
    turn("OpenCode", "assistente", 1, 14, 35, { filesChanged: 3, linesAdded: 120, linesRemoved: 20, commandsRun: 5, questions: 2 }),
    turn("Claude", "dump", 2, 10, 58, { filesChanged: 6, linesAdded: 380, linesRemoved: 90, commandsRun: 11 }),
    turn("Codex", "landing", 3, 16, 25, { filesChanged: 1, linesAdded: 18, linesRemoved: 4, commandsRun: 2 }),
    turn("Claude", "dump", 4, 9, 30, { filesChanged: 2, linesAdded: 64, linesRemoved: 8, commandsRun: 4, questions: 1 }),
  ];
}
