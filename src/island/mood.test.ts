import { describe, expect, it } from "vitest";

import { HAPPY_PULSE_MS, SLEEPY_AFTER_MS, dominantPillState, moodFor } from "./mood";

describe("moodFor", () => {
  it("is neutral when nothing is happening", () => {
    expect(moodFor({})).toBe("neutral");
    expect(moodFor({ view: "overview", pillState: "idle", idleMs: 1000 })).toBe("neutral");
  });

  it("puts what the user is doing above background agent work", () => {
    expect(moodFor({ dragOver: true, paused: true, voice: "speaking" })).toBe("surprised");
    expect(moodFor({ paused: true, voice: "speaking", pillState: "thinking" })).toBe("sleepy");
    expect(moodFor({ voice: "speaking", pillState: "error" })).toBe("speaking");
    expect(moodFor({ voice: "listening", pillState: "finished" })).toBe("surprised");
  });

  it("reacts to chat alerts", () => {
    expect(moodFor({ alert: "error" })).toBe("angry");
    expect(moodFor({ alert: "warn" })).toBe("confused");
    expect(moodFor({ alert: "ok" })).toBe("happy");
    // A success alert stays on screen, but the happy eyes only last a moment.
    expect(moodFor({ alert: "ok", alertAgeMs: HAPPY_PULSE_MS - 1 })).toBe("happy");
    expect(moodFor({ alert: "ok", alertAgeMs: HAPPY_PULSE_MS })).toBe("neutral");
    expect(moodFor({ alert: "ok", alertAgeMs: HAPPY_PULSE_MS, pillState: "finished" })).toBe("neutral");
  });

  it("shows happy eyes only for a moment after a turn finishes", () => {
    expect(moodFor({ finishedMs: 0 })).toBe("happy");
    expect(moodFor({ finishedMs: HAPPY_PULSE_MS - 1, view: "prompt" })).toBe("happy");
    expect(moodFor({ finishedMs: HAPPY_PULSE_MS, pillState: "finished" })).toBe("neutral");
    // What the user is doing right now still wins over the pulse.
    expect(moodFor({ finishedMs: 100, voice: "speaking" })).toBe("speaking");
    expect(moodFor({ finishedMs: 100, alert: "error" })).toBe("angry");
  });

  it("follows the view that is open", () => {
    expect(moodFor({ view: "greeting" })).toBe("happy");
    expect(moodFor({ view: "question" })).toBe("confused");
    expect(moodFor({ view: "confirm" })).toBe("focused");
    expect(moodFor({ view: "approval" })).toBe("focused");
    expect(moodFor({ view: "plan" })).toBe("thinking");
    expect(moodFor({ view: "whatsNew" })).toBe("happy");
    // A folded island has no open view, so a leftover view cannot keep him happy.
    expect(moodFor({ view: "whatsNew", expanded: false })).toBe("neutral");
    expect(moodFor({ view: "greeting", expanded: false })).toBe("neutral");
    // An unknown view falls through to the agent state.
    expect(moodFor({ view: "mystery", pillState: "working" })).toBe("focused");
  });

  it("maps agent hook states to expressions", () => {
    expect(moodFor({ pillState: "thinking" })).toBe("thinking");
    expect(moodFor({ pillState: "working" })).toBe("focused");
    // "finished" lingers on the pill until the next session, so it must not
    // keep the happy arcs on: the default eyes are the neutral rectangles.
    expect(moodFor({ pillState: "finished" })).toBe("neutral");
    expect(moodFor({ pillState: "error" })).toBe("angry");
    expect(moodFor({ pillState: "ratelimit" })).toBe("sleepy");
    expect(moodFor({ pillState: "question" })).toBe("confused");
    expect(moodFor({ pillState: "approval" })).toBe("surprised");
  });

  it("gets sleepy after a long silence", () => {
    expect(moodFor({ idleMs: SLEEPY_AFTER_MS - 1 })).toBe("neutral");
    expect(moodFor({ idleMs: SLEEPY_AFTER_MS })).toBe("sleepy");
    // Work in progress keeps him awake.
    expect(moodFor({ idleMs: SLEEPY_AFTER_MS * 3, pillState: "working" })).toBe("focused");
  });
});

describe("dominantPillState", () => {
  it("returns undefined without pills", () => {
    expect(dominantPillState(undefined)).toBeUndefined();
    expect(dominantPillState({})).toBeUndefined();
  });

  it("prefers errors, then limits, then questions", () => {
    expect(dominantPillState({ a: "working", b: "error", c: "thinking" })).toBe("error");
    expect(dominantPillState({ a: "finished", b: "ratelimit" })).toBe("ratelimit");
    expect(dominantPillState({ a: "working", b: "question" })).toBe("question");
    expect(dominantPillState({ a: "thinking", b: "working" })).toBe("thinking");
  });

  it("falls back to the quietest running state", () => {
    expect(dominantPillState({ a: "working", b: "finished" })).toBe("working");
    expect(dominantPillState({ a: "finished", b: "idle" })).toBe("finished");
  });
});
