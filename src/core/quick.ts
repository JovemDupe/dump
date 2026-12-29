// Quick actions helpers: decide what a typed target (folder, site or app) means.

export interface QuickDirs {
  home: string;
  desktop: string;
  downloads: string;
  documents: string;
}

/** Turn what the user typed into something the OS can open ("youtube.com" → URL). */
export function normalizeQuickTarget(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  if (/^[a-z][a-z0-9+.-]+:/i.test(t)) return t;
  if (/^[a-zA-Z]:/.test(t)) return t;
  if (
    !/\s/.test(t) &&
    /^[^\s/\\]+\.[a-z]{2,}(?:[/:?#].*)?$/i.test(t) &&
    !/\.(exe|bat|cmd|msc|lnk|ps1)(?:[/:?#]|$)/i.test(t)
  ) {
    return `https://${t}`;
  }
  return t;
}

/** True when the clipboard text looks like something worth opening right away. */
export function isOpenableTarget(text: string): boolean {
  const t = normalizeQuickTarget(text);
  if (!t) return false;
  return (
    /^[a-z][a-z0-9+.-]+:/i.test(t) ||
    /^[a-zA-Z]:[\\/]/.test(t) ||
    /^(?:\\\\|~[\\/]|\/)/.test(t) ||
    /\.(exe|bat|cmd|msc|lnk)$/i.test(t)
  );
}
