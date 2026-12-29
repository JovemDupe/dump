// Pilot Phase B (Modo Guia) overlay: full-screen transparent, click-through
// canvas that draws guide marks (points, circles, arrows, Mochi bubbles).
// It never receives clicks and never sends input to the machine.

import { Bridge } from "../core/bridge";
import { h } from "../core/dom";
import type { PilotMark } from "../core/pilot";

const SKY = "#38bdf8";
const AMBER = "#f59e0b";
const AUTO_CLEAR_MS = 18_000;

let marks: PilotMark[] = [];
let shownAt = 0;
let seq = 0;
let clearTimer: number | null = null;
let raf = 0;
let running = false;

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, hgt: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + hgt, r);
  ctx.arcTo(x + w, y + hgt, x, y + hgt, r);
  ctx.arcTo(x, y + hgt, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function draw(canvas: HTMLCanvasElement, nowMs: number) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = window.innerWidth;
  const H = window.innerHeight;
  const pw = Math.round(W * dpr);
  const ph = Math.round(H * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const t = (nowMs - shownAt) / 1000;
  const pulse = 0.5 + 0.5 * Math.sin(t * 4);

  for (const m of marks) {
    if (m.kind === "say") continue;
    const x = (m.nx ?? 0) * W;
    const y = (m.ny ?? 0) * H;
    if (m.kind === "point") {
      ctx.beginPath();
      ctx.arc(x, y, 16 + pulse * 10, 0, Math.PI * 2);
      ctx.strokeStyle = SKY;
      ctx.globalAlpha = 0.85 - pulse * 0.55;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fillStyle = SKY;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
    } else if (m.kind === "circle") {
      const r = Math.max(14, (m.nr ?? 0.05) * W);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
      ctx.fill();
      ctx.strokeStyle = SKY;
      ctx.lineWidth = 4;
      ctx.stroke();
    } else if (m.kind === "arrow") {
      const x2 = (m.nx2 ?? 0) * W;
      const y2 = (m.ny2 ?? 0) * H;
      ctx.strokeStyle = AMBER;
      ctx.fillStyle = AMBER;
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      const ang = Math.atan2(y2 - y, x2 - x);
      const head = 16;
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - head * Math.cos(ang - Math.PI / 6), y2 - head * Math.sin(ang - Math.PI / 6));
      ctx.lineTo(x2 - head * Math.cos(ang + Math.PI / 6), y2 - head * Math.sin(ang + Math.PI / 6));
      ctx.closePath();
      ctx.fill();
    }
  }

  // Speech bubbles (say/done) stacked above the bottom centre.
  const says = marks.filter((m) => m.kind === "say" && m.text);
  for (let i = 0; i < says.length; i++) {
    const text = (says[i].text ?? "").slice(0, 120);
    ctx.font = "600 15px system-ui, 'Segoe UI', sans-serif";
    const textW = ctx.measureText(text).width;
    const maxW = Math.min(560, Math.max(140, textW + 40));
    const bx = Math.max(12, (W - maxW) / 2);
    const by = H - 72 - (says.length - 1 - i) * 52;
    roundRect(ctx, bx, by, maxW, 40, 20);
    ctx.fillStyle = "rgba(15, 17, 21, 0.94)";
    ctx.fill();
    ctx.strokeStyle = "rgba(56, 189, 248, 0.75)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = "#f5f6f8";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, bx + maxW / 2, by + 20, maxW - 24);
  }
}

function clearCanvas(canvas: HTMLCanvasElement | null) {
  const ctx = canvas?.getContext("2d");
  if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function startLoop(canvas: HTMLCanvasElement) {
  if (running) return;
  running = true;
  const frame = (nowMs: number) => {
    if (!running) return;
    draw(canvas, nowMs);
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
}

function setMarks(canvas: HTMLCanvasElement, next: PilotMark[]) {
  marks = Array.isArray(next) ? next : [];
  shownAt = performance.now();
  seq++;
  if (clearTimer != null) {
    window.clearTimeout(clearTimer);
    clearTimer = null;
  }
  if (marks.length === 0) {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    clearCanvas(canvas);
    return;
  }
  startLoop(canvas);
  // Safety net: the overlay never stays on screen forever.
  const mySeq = seq;
  clearTimer = window.setTimeout(() => {
    if (seq !== mySeq) return;
    void Bridge.pilotOverlayClear();
  }, AUTO_CLEAR_MS);
}

function main() {
  // Transparent page: only the canvas paints, and it never eats clicks.
  document.documentElement.style.background = "transparent";
  document.body.style.background = "transparent";
  document.documentElement.style.overflow = "hidden";
  document.body.style.overflow = "hidden";
  document.documentElement.style.margin = "0";
  document.body.style.margin = "0";

  const canvas = h("canvas", { id: "pilot-overlay-canvas" });
  canvas.style.position = "fixed";
  canvas.style.inset = "0";
  canvas.style.width = "100vw";
  canvas.style.height = "100vh";
  canvas.style.pointerEvents = "none";
  const root = document.getElementById("root");
  if (root) root.append(canvas);
  else document.body.append(canvas);

  window.addEventListener("resize", () => {
    if (marks.length > 0) draw(canvas, performance.now());
  });

  // The first time the overlay is shown, the webview is still loading when the
  // Rust side emits the marks, so that event can be missed. Pull whatever is
  // stored once the listener is in place.
  void Bridge.onPilotOverlay((next) => setMarks(canvas, next))
    .then(() => Bridge.pilotOverlayMarks())
    .then((current) => {
      if (current.length > 0 && marks.length === 0) setMarks(canvas, current);
    })
    .catch((err) => console.error("pilot overlay init failed", err));
}

void main();
