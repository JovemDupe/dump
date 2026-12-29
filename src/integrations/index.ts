// Integration poller manager — starts/stops pollers based on active pills and demo mode.

import { githubPoller } from "./github";
import { State } from "../core/state";

const BUILTIN_POLLERS: Record<string, { start: () => void; stop: () => void }> = {
  integration_github: githubPoller,
};

export function syncPollers() {
  for (const [pill, poller] of Object.entries(BUILTIN_POLLERS)) {
    if (State.activeIntegrations.includes(pill) && !State.demoPaused) {
      poller.start();
    } else {
      poller.stop();
    }
  }
}

export function setDemoPaused(paused: boolean) {
  State.demoPaused = paused;
  void import("../core/bridge").then(({ Bridge }) => Bridge.setDemoPaused(paused));
  syncPollers();
}
