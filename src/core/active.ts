// Integrations stay connected across restarts: the ids the user connected are
// kept in localStorage and handed back to State on launch. The pollers start
// from there (see syncPollers in src/integrations/index.ts), so after a restart
// the pills keep polling without typing the key again.

import { State } from "./state";

const ACTIVE_KEY = "dump:active-integrations";

/** Connections the app actually has; anything else in storage is stale. */
const KNOWN_IDS = new Set(["integration_opencode", "integration_github"]);

function store(): void {
  try {
    localStorage.setItem(ACTIVE_KEY, JSON.stringify(State.activeIntegrations));
  } catch {
    // storage full or blocked: connections just don't survive the restart
  }
}

/** Load the connected integration ids and keep saving them on every change. */
export function restoreIntegrations(): void {
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    const ids: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(ids)) {
      State.activeIntegrations = ids.filter(
        (id): id is string => typeof id === "string" && KNOWN_IDS.has(id),
      );
    }
  } catch {
    // corrupt entry: start clean
  }
  State.subscribe(store);
}
