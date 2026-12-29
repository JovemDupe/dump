import { describe, expect, it } from "vitest";

import { SLEEPY_AFTER_MS, dominantPillState, moodFor } from "./mood";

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
  });

  it("follows the view that is open", () => {
    expect(moodFor({ view: "greeting" })).toBe("happy");
    expect(moodFor({ view: "question" })).toBe("confused");
    expect(moodFor({ view: "confirm" })).toBe("focused");
    expect(moodFor({ view: "approval" })).toBe("focused");
    expect(moodFor({ view: "plan" })).toBe("thinking");
    expect(moodFor({ view: "whatsNew" })).toBe("happy");
    // An unknown view falls through to the agent state.
    expect(moodFor({ view: "mystery", pillState: "working" })).toBe("focused");
  });

  it("maps agent hook states to expressions", () => {
    expect(moodFor({ pillState: "thinking" })).toBe("thinking");
    expect(moodFor({ pillState: "working" })).toBe("focused");
    expect(moodFor({ pillState: "finished" })).toBe("happy");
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
