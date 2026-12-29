// Update check: compares the running app version with the latest GitHub release.
// The network call itself lives in Rust (see `check_update` in lib.rs).

export interface UpdateRelease {
  version: string;
  url: string;
  notes: string;
  published_at: string;
}

export type UpdatePhase = "idle" | "checking" | "error" | "uptodate" | "available";

export interface UpdateStatus {
  phase: UpdatePhase;
  latest: UpdateRelease | null;
  error: string;
  checkedAt: number;
}

/** Compare two dotted versions ("0.2.0" vs "0.1.0"); returns -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, "")
      .split(/[.+-]/)
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** True when `latest` is a newer release than `current`. */
export function isNewer(latest: string, current: string): boolean {
  return compareVersions(latest, current) > 0;
}
