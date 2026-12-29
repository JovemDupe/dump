// Desktop Mochi page: a 120x120 transparent canvas that draws the placeholder
// mascot and follows state updates from the island.

import { Bot } from "../island/bot";
import type { Mood } from "../island/mood";
import { h } from "../core/dom";
import { botTint } from "../core/theme";

async function main() {
  const root = document.getElementById("root");
  if (!root) return;
  // Transparent page: only the canvas paints.
  document.documentElement.style.background = "transparent";
  document.body.style.background = "transparent";

  const canvas = h("canvas", { id: "mochi-canvas" });
  canvas.style.position = "fixed";
  canvas.style.inset = "0";
  canvas.style.width = "120px";
  canvas.style.height = "120px";
  root.append(canvas);

  const bot = new Bot(canvas);
  let tint = botTint();
  let mood: Mood = "neutral";
  let pointerX = 60;
  let pointerY = 60;
  let visible = true;
  let now = performance.now() / 1000;

  function frame() {
    now = performance.now() / 1000;
    bot.draw({
      cx: 60,
      cy: 60,
      diameter: 58,
      opacity: visible ? 1 : 0,
      tint,
      mood,
      pointerX,
      pointerY,
      now,
    });
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // Tauri event wiring (no-op in a plain browser).
  try {
    const { listen, emit } = await import("@tauri-apps/api/event");
    await emit("desktop-ready", null);
    await listen<{ state?: string; tint?: string; mood?: Mood }>("desktop-state", (e) => {
      if (e.payload?.tint) tint = e.payload.tint;
      if (e.payload?.mood) mood = e.payload.mood;
    });
    await listen<boolean>("desktop-visible", (e) => {
      visible = !!e.payload;
    });
    await listen<{ x: number; y: number }>("desktop-cursor", (e) => {
      if (e.payload) {
        pointerX = e.payload.x;
        pointerY = e.payload.y;
      }
    });
  } catch {
    // Plain browser: nothing to do.
  }
}

void main();
