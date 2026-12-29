// GitHub contribution heatmap — pure helpers for the GitHub card.
// Ported from the Coucou design (core/github.ts); the data comes from the
// Rust command `github_activity` (GraphQL contributionCalendar).

export interface ContributionDay {
  /** YYYY-MM-DD */
  date: string;
  count: number;
  /** 0…4 */
  level: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

export interface GitHubActivity {
  total: number;
  /** Oldest week first; the last one is usually the current, incomplete week. */
  weeks: ContributionDay[][];
  fetchedAt: number;
}

/** Sized to the ~380 pt the expanded desktop card leaves after the bot column. */
export const GRID_SQUARE = 11;
export const GRID_GAP = 2;
export const GRID_WEEKS = Math.floor((380 + GRID_GAP) / (GRID_SQUARE + GRID_GAP));

/** GitHub's dark-theme greens, empty days barely visible. */
export function contributionColor(level: number): string {
  switch (level) {
    case 1: return "#0E4429";
    case 2: return "#006D32";
    case 3: return "#26A641";
    case 4: return "#39D353";
    default: return "rgba(255,255,255,0.06)";
  }
}

/** Parse the JSON returned by the Rust `github_activity` command. */
export function readActivity(raw: unknown): GitHubActivity | null {
  if (typeof raw !== "object" || raw == null) return null;
  const a = raw as Record<string, unknown>;
  if (!Array.isArray(a.weeks) || typeof a.total !== "number") return null;
  return { total: a.total, weeks: a.weeks as ContributionDay[][], fetchedAt: Date.now() };
}

/** The last `n` weeks, oldest first; the last may be incomplete. */
export function lastWeeks(activity: GitHubActivity, n: number): ContributionDay[][] {
  if (n <= 0) return [];
  return activity.weeks.slice(Math.max(0, activity.weeks.length - n));
}

/** The last `n` days, oldest first, each level graded against the busiest of them. */
export function lastDays(activity: GitHubActivity, n: number): ContributionDay[] {
  if (n <= 0) return [];
  const all = activity.weeks.flat();
  const days = all.slice(Math.max(0, all.length - n));
  const busiest = Math.max(0, ...days.map((d) => d.count));
  if (busiest === 0) return days;
  return days.map((d) => ({ ...d, level: d.count === 0 ? 0 : Math.max(1, Math.ceil((4 * d.count) / busiest)) }));
}

/** One column of the grid: seven slots, Sunday first, null where a day is missing. */
export function weekColumn(week: ContributionDay[]): (ContributionDay | null)[] {
  return Array.from({ length: 7 }, (_, dow) => week.find((d) => d.weekday === dow) ?? null);
}

const MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

/** "2026-01-05" → "5 Jan"; anything else is returned as is. */
export function dayLabel(date: string): string {
  const parts = date.split("-");
  if (parts.length !== 3) return date;
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day)) return date;
  return `${day} ${MONTHS[month - 1]}`;
}

export function contributionsLabel(count: number): string {
  if (count === 0) return "Nenhuma contribuição";
  if (count === 1) return "1 contribuição";
  return `${count} contribuições`;
}

/** 1234 → "1.234" (pt-BR grouping), whatever the system locale. */
export function totalLabel(n: number): string {
  return n.toLocaleString("pt-BR");
}

/** "1.2k" above a thousand. */
export function formatCount(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1).replace(".", ",")}k` : String(n);
}

/** Right side of the header: the picked day, or the year's total + repos. */
export function activityHeader(
  activity: GitHubActivity | null,
  stats: { totalRepos: number; totalStars: number } | null,
  picked: ContributionDay | null,
): string {
  if (picked) return `${dayLabel(picked.date)} · ${contributionsLabel(picked.count)}`;
  if (!activity) return "";
  const total = `${totalLabel(activity.total)} no último ano`;
  return stats ? `${total} · ${stats.totalRepos} repositórios` : total;
}

export function profileUrl(login: string): string {
  return `https://github.com/${encodeURIComponent(login)}`;
}

/** Deterministic sample calendar for browser previews (no Tauri, no token). */
export function sampleActivity(): GitHubActivity {
  const today = new Date();
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const cursor = new Date(end);
  cursor.setDate(cursor.getDate() - cursor.getDay() - 52 * 7); // a Sunday, 52 weeks back
  const weeks: ContributionDay[][] = [];
  let week: ContributionDay[] = [];
  let total = 0;
  for (let i = 0; cursor <= end; i++) {
    const dow = cursor.getDay();
    if (dow === 0 && week.length > 0) {
      weeks.push(week);
      week = [];
    }
    const seed = Math.abs(Math.sin((i + 1) * 12.9898) * 43758.5453) % 1;
    const count = seed < 0.28 ? 0 : 1 + Math.floor(seed * 9);
    const level = count === 0 ? 0 : Math.min(4, 1 + Math.floor((count - 1) / 2.5));
    const date = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}-${String(
      cursor.getDate(),
    ).padStart(2, "0")}`;
    week.push({ date, count, level, weekday: dow });
    total += count;
    cursor.setDate(cursor.getDate() + 1);
  }
  if (week.length > 0) weeks.push(week);
  return { total, weeks, fetchedAt: Date.now() };
}
