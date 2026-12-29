import { describe, expect, it } from "vitest";
import {
  COMPACT_W,
  ENVIRONMENTS,
  EXPANDED_W,
  NOTCH_W,
  VIEW_LAYOUTS,
  botPosition,
  environmentAt,
  environmentIndex,
  islandSize,
  modeOrder,
  stepEnvironment,
} from "./layout";

describe("environments", () => {
  it("maps views to their environment and modal views to -1", () => {
    expect(environmentIndex("overview")).toBe(0);
    expect(environmentIndex("empty")).toBe(0);
    expect(environmentIndex("prompt")).toBe(ENVIRONMENTS.length - 1);
    expect(environmentIndex("confirm")).toBe(-1);
    expect(environmentIndex("approval")).toBe(-1);
  });

  it("steps with wrap-around in both directions", () => {
    const last = ENVIRONMENTS[ENVIRONMENTS.length - 1];
    expect(stepEnvironment("prompt", 1, false)?.id).toBe("home");
    expect(stepEnvironment("overview", -1, false)?.id).toBe(last.id);
    expect(stepEnvironment("github", 1, false)?.id).toBe("weather");
    expect(stepEnvironment("weather", 1, false)?.id).toBe("quick");
  });

  it("resolves the home target by task state", () => {
    expect(stepEnvironment("opencodeGo", -1, true)?.view).toBe("overview");
    expect(stepEnvironment("opencodeGo", -1, false)?.view).toBe("empty");
  });

  it("returns null from a modal view", () => {
    expect(stepEnvironment("approval", 1, false)).toBeNull();
  });

  it("wraps arbitrary indexes", () => {
    expect(environmentAt(-1).id).toBe(ENVIRONMENTS[ENVIRONMENTS.length - 1].id);
    expect(environmentAt(ENVIRONMENTS.length).id).toBe(ENVIRONMENTS[0].id);
  });

  it("has unique ids and every view covered or intentionally modal", () => {
    const ids = ENVIRONMENTS.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const covered = new Set(ENVIRONMENTS.flatMap((e) => e.views));
    for (const view of ["overview", "empty", "prompt", "settings", "music", "opencodeGo"] as const) {
      expect(covered.has(view)).toBe(true);
    }
    for (const view of ["confirm", "approval", "plan", "question", "upload", "uploading", "greeting", "choose"] as const) {
      expect(covered.has(view)).toBe(false);
    }
  });
});

describe("island geometry", () => {
  it("sizes each mode", () => {
    expect(islandSize("hidden", "overview")).toEqual({ w: NOTCH_W, h: 0 });
    expect(islandSize("compact", "overview")).toEqual({ w: COMPACT_W, h: 32 });
    expect(islandSize("expanded", "prompt")).toEqual({ w: EXPANDED_W, h: VIEW_LAYOUTS.prompt.height });
  });

  it("orders the modes", () => {
    expect(modeOrder("hidden")).toBeLessThan(modeOrder("compact"));
    expect(modeOrder("compact")).toBeLessThan(modeOrder("expanded"));
  });

  it("places the bot per view and mode", () => {
    expect(botPosition("hidden", "overview", 0).opacity).toBe(0);
    expect(botPosition("compact", "overview", 32)).toMatchObject({ cx: 40, cy: 16, diameter: 20 });
    // The music player hides the mascot so it never overlaps the cover.
    expect(botPosition("expanded", "music", 262).diameter).toBe(0);
    // No explicit botY: centred between the card top (42) and the bottom inset (10).
    const h = VIEW_LAYOUTS.settings.height;
    expect(botPosition("expanded", "settings", h).cy).toBe(42 + (h - 42 - 10) / 2);
    // Explicit botY wins.
    expect(botPosition("expanded", "upload", VIEW_LAYOUTS.upload.height).cy).toBe(108);
  });
});
