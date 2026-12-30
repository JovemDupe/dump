// OpenCode Go usage & limits shared types + formatting helpers.
// The numbers come from the Rust command `opencode_go_usage` (GET /inference/go/v1/usage
// plus the console 7-day CSV export when the credential allows it). The API key never
// reaches this layer: the backend only returns the sanitized result below.

export interface GoUsageWindow {
  /** "ok" or "rate-limited". */
  status: string;
  /** Whole percentage 0..100 of the window allowance already used. */
  percent: number;
  /** ISO 8601 instant when the window resets. */
  resetsAt: string;
}

export interface GoUsageSummary {
  /** 5-hour rolling window. */
  rolling: GoUsageWindow;
  /** Weekly window (resets Monday 00:00 UTC). */
  weekly: GoUsageWindow;
  /** Monthly billing window. */
  monthly: GoUsageWindow;
}

export interface GoUsageStats {
  requests: number;
  /** Cost in USD. */
  cost: number;
  input: number;
  output: number;
  cacheRead: number;
}

export interface GoUsageDay extends GoUsageStats {
  /** UTC day, YYYY-MM-DD. */
  day: string;
}

export type GoErrorKind = "no-token" | "auth" | "network" | "other";

export interface OpencodeGoUsage {
  ok: boolean;
  /** Unix milliseconds of the backend query. */
  fetchedAt: number;
  usage: GoUsageSummary | null;
  days: GoUsageDay[];
  today: GoUsageStats;
  week: GoUsageStats;
  account: string | null;
  source: string | null;
  error: string | null;
  errorKind: GoErrorKind | null;
}

export const EMPTY_GO_STATS: GoUsageStats = { requests: 0, cost: 0, input: 0, output: 0, cacheRead: 0 };

export type GoTone = "ok" | "warn" | "limit";

/** Visual state of one usage window: green up to 85%, amber near the top, red when limited. */
export function goWindowTone(status: string, percent: number): GoTone {
  if (status !== "ok" || percent >= 100) return "limit";
  if (percent >= 85) return "warn";
  return "ok";
}

/** Whole percent clamped to 0..100 for the meter width. */
export function goPercent(window: GoUsageWindow | null | undefined): number {
  if (!window || !Number.isFinite(window.percent)) return 0;
  return Math.max(0, Math.min(100, Math.round(window.percent)));
}

/** Tokens billed for a model call (input + output; cache reads are tracked separately). */
export function goTotalTokens(stats: GoUsageStats | null | undefined): number {
  if (!stats) return 0;
  return Math.max(0, Math.round(stats.input + stats.output));
}

const usd = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD" });
const compact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const integer = new Intl.NumberFormat("pt-BR");

export function formatUsd(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return usd.format(0);
  if (value < 0.01) return "< US$ 0,01";
  return usd.format(value);
}

export function formatCompact(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  return compact.format(Math.round(value));
}

export function formatInteger(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  return integer.format(Math.round(value));
}

/** "Renova em 2h 15min", "Renova em 3d 4h", "Renovando…" when the reset instant has passed. */
export function formatResetIn(resetsAt: string | null | undefined, now = Date.now()): string {
  if (!resetsAt) return "Renova em —";
  const target = Date.parse(resetsAt);
  if (!Number.isFinite(target)) return "Renova em —";
  const diff = target - now;
  if (diff <= 0) return "Renovando…";
  const minutes = Math.max(1, Math.ceil(diff / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return hours > 0 ? `Renova em ${days}d ${hours}h` : `Renova em ${days}d`;
  if (hours > 0) return mins > 0 ? `Renova em ${hours}h ${mins}min` : `Renova em ${hours}h`;
  return `Renova em ${mins}min`;
}

/** "Atualizado agora", "Atualizado há 2min", "Atualizado há 1h 5min". */
export function formatUpdatedAgo(fetchedAt: number, now = Date.now()): string {
  if (!fetchedAt) return "";
  const secs = Math.floor(Math.max(0, now - fetchedAt) / 1000);
  if (secs < 15) return "Atualizado agora";
  if (secs < 60) return `Atualizado há ${secs}s`;
  const minutes = Math.floor(secs / 60);
  if (minutes < 60) return `Atualizado há ${minutes}min`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours < 24) return mins > 0 ? `Atualizado há ${hours}h ${mins}min` : `Atualizado há ${hours}h`;
  const days = Math.floor(hours / 24);
  return `Atualizado há ${days}d`;
}

/** Build a failed result with zeroed stats. */
export function failedGoUsage(error: string, errorKind: GoErrorKind): OpencodeGoUsage {
  return {
    ok: false,
    fetchedAt: Date.now(),
    usage: null,
    days: [],
    today: { ...EMPTY_GO_STATS },
    week: { ...EMPTY_GO_STATS },
    account: null,
    source: null,
    error,
    errorKind,
  };
}

/** Browser preview (#opencodeGo) only: realistic data so the card can be designed without the app. */
export function mockGoUsage(now = Date.now()): OpencodeGoUsage {
  const iso = (ms: number) => new Date(now + ms).toISOString();
  const stats = (requests: number, cost: number, input: number, output: number, cacheRead: number): GoUsageStats => ({
    requests,
    cost,
    input,
    output,
    cacheRead,
  });
  const today = stats(18, 0.42, 98_400, 12_300, 45_000);
  const week = stats(140, 3.1, 782_000, 96_000, 321_000);
  const days: GoUsageDay[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now - i * 86_400_000);
    const day = d.toISOString().slice(0, 10);
    days.push({ day, ...(i === 0 ? today : stats(14 + ((i * 5) % 9), 0.38 + i * 0.04, 80_000 + i * 9_000, 11_000, 38_000)) });
  }
  return {
    ok: true,
    fetchedAt: now,
    usage: {
      rolling: { status: "ok", percent: 62, resetsAt: iso(2 * 3_600_000 + 15 * 60_000) },
      weekly: { status: "rate-limited", percent: 100, resetsAt: iso(3 * 86_400_000 + 4 * 3_600_000) },
      monthly: { status: "ok", percent: 47, resetsAt: iso(12 * 86_400_000) },
    },
    days,
    today,
    week,
    account: "voce@exemplo.com",
    source: "Chave do app",
    error: null,
    errorKind: null,
  };
}
