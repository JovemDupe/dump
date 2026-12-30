// Desktop Mochi, island side: runs his life cycle against the real app and tells
// the desktop window what to show. Minimal port of Coucou's DesktopLink.

import { Bridge } from "../core/bridge";
import { State } from "../core/state";
import { botTint } from "../core/theme";
import { dominantPillState, moodFor } from "./mood";

export interface DesktopHost {
  reveal(): void;
  dizzyFromDesktop(): void;
}

export type DesktopMode = "poll" | "window" | "layer" | "off";

const WINDOW = "mochi";

export const DESKTOP_EVENTS = {
  ready: "desktop-ready",
  state: "desktop-state",
  dropped: "desktop-mochi-dropped",
  home: "desktop-mochi-home",
  dizzy: "desktop-mochi-dizzy",
  emote: "desktop-mochi-emote",
  cursor: "desktop-cursor",
  visible: "desktop-visible",
};

export class DesktopLink {
  mode: DesktopMode = "off";
  readonly supported: boolean;
  carrying = false;

  private host: DesktopHost;

  constructor(host: DesktopHost) {
    this.host = host;
    this.supported = true; // Windows supports desktop Mochi.
    this.mode = "poll";
  }

  get canLeave(): boolean {
    return this.mode !== "off";
  }

  async init() {
    const info = await Bridge.desktopInfo();
    if (info) {
      this.mode = (info.mode as DesktopMode) || "poll";
    }
    // Listen for the desktop page coming back online.
    await Bridge.onEvent(DESKTOP_EVENTS.ready, () => {
      void this.push();
    });
    await Bridge.onEvent<{ from: "island" | "desktop"; home: boolean }>(DESKTOP_EVENTS.dropped, (e) => {
      this.carrying = false;
      if (e.from === "island") {
        if (e.home) {
          State.mochiOnDesktop = false;
          State.notify();
        }
      } else if (e.home) {
        void this.flyHome();
      }
    });
    await Bridge.onEvent(DESKTOP_EVENTS.home, () => void this.flyHome());
    await Bridge.onEvent(DESKTOP_EVENTS.dizzy, () => this.host.dizzyFromDesktop());

    State.subscribe(() => this.sync());
    this.sync();
  }

  launch() {
    // Fly out if he was on the desktop last time (kept simple: only on demand).
  }

  async flyOutOrHome() {
    if (this.carrying) return;
    if (State.mochiOnDesktop) {
      await this.flyHome();
    } else {
      await this.flyOut(false);
    }
  }

  private async flyOut(anywhere = false): Promise<boolean> {
    const ok = await Bridge.desktopFlyOut(anywhere);
    if (ok) {
      State.mochiOnDesktop = true;
      State.notify();
    }
    return ok;
  }

  async flyHome(forget = false): Promise<boolean> {
    const ok = await Bridge.desktopFlyHome(forget);
    State.mochiOnDesktop = false;
    State.notify();
    return ok;
  }

  canPickUp(): boolean {
    return this.supported && !State.paused && !State.mochiOnDesktop;
  }

  pickUp(x: number, y: number) {
    this.carrying = true;
    State.mochiOnDesktop = true;
    State.notify();
    void Bridge.desktopPickUp(x, y).then((ok) => {
      if (!ok) {
        this.carrying = false;
        State.mochiOnDesktop = false;
        State.notify();
      }
    });
  }

  carry(x: number, y: number) {
    if (!this.carrying) return;
    void Bridge.desktopCarry(x, y);
  }

  carryEnd(x: number, y: number) {
    if (!this.carrying) return;
    this.carrying = false;
    void Bridge.desktopCarryEnd(x, y);
  }

  private sync() {
    void Bridge.emitToWindow(WINDOW, DESKTOP_EVENTS.state, {
      state: State.mode,
      tint: botTint(),
      mood: moodFor({
        paused: State.paused,
        dragOver: State.fileDragOver,
        alert: State.chatAlert?.kind ?? null,
        alertAgeMs: State.chatAlert ? Date.now() - State.chatAlert.at : undefined,
        view: State.view,
        expanded: State.mode === "expanded",
        pillState: dominantPillState(State.pillState),
        idleMs: performance.now() - State.lastActivity,
        finishedMs: State.finishedAt > 0 ? performance.now() - State.finishedAt : undefined,
      }),
      soundEnabled: State.soundEnabled,
      soundVolume: 0.12,
      paused: State.paused,
      dancing: false,
    });
  }

  private push() {
    this.sync();
  }
}
