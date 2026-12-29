// Mochi, redesigned: two soft white vertical rounded-rectangle eyes glowing
// in the dark. No body, face or outfit — the existing black background makes
// them read as eyes. They blink now and then (with an occasional double blink)
// and glance toward the pointer, with the soft blur/glow the old Mochi had, in
// a slightly weaker white.

/** Extra transparent room around the eyes, for the aura and antialiasing. */
export const BOT_PAD = 24;

export interface BotFrame {
  /** Centre of the character inside the island, CSS px. */
  cx: number;
  cy: number;
  /** Overall eye-pair size, CSS px. */
  diameter: number;
  opacity: number;
  /** Eye white base tint (should be a soft white, not pure #fff). */
  tint: string;
  /** Pointer position in the same coordinate space as cx/cy. */
  pointerX: number;
  pointerY: number;
  /** Seconds on a monotonic clock. */
  now: number;
  /** True while a file is being dragged over the island. */
  fileDragOver?: boolean;
  /** True briefly after a drop, to play the gulp squash. */
  gulp?: boolean;
}

type RGB = [number, number, number];
/** Radial gradient stop: offset 0..1, hex colour, alpha. */
type Stop = [number, string, number];

function hexToRgb(hex: string): RGB {
  let s = hex.replace("#", "");
  if (s.length === 3) s = s.split("").map((c) => c + c).join("");
  const n = parseInt(s, 16);
  if (!Number.isFinite(n)) return [230, 233, 238];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixRgb(hex: string, target: RGB, t: number): string {
  const [r, g, b] = hexToRgb(hex);
  const h = (a: number, b2: number) => {
    const v = Math.round(a + (b2 - a) * t);
    return Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0");
  };
  return `#${h(r, target[0])}${h(g, target[1])}${h(b, target[2])}`;
}

const lighten = (hex: string, t: number) => mixRgb(hex, [255, 255, 255], t);

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Fill a soft radial-gradient ellipse around (x, y) in the current transform. */
function softEllipse(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  stops: Stop[],
) {
  if (rx <= 0 || ry <= 0) return;
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  for (const [offset, hex, alpha] of stops) {
    g.addColorStop(Math.max(0, Math.min(1, offset)), rgba(hex, alpha));
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(rx, ry);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Trace a vertical rounded rectangle centred on (x, y) with half extents hw/hh. */
function rrectPath(ctx: CanvasRenderingContext2D, x: number, y: number, hw: number, hh: number, radius: number) {
  const r = Math.max(0, Math.min(radius, hw, hh));
  ctx.beginPath();
  ctx.moveTo(x - hw + r, y - hh);
  ctx.lineTo(x + hw - r, y - hh);
  ctx.arcTo(x + hw, y - hh, x + hw, y - hh + r, r);
  ctx.lineTo(x + hw, y + hh - r);
  ctx.arcTo(x + hw, y + hh, x + hw - r, y + hh, r);
  ctx.lineTo(x - hw + r, y + hh);
  ctx.arcTo(x - hw, y + hh, x - hw, y + hh - r, r);
  ctx.lineTo(x - hw, y - hh + r);
  ctx.arcTo(x - hw, y - hh, x - hw + r, y - hh, r);
  ctx.closePath();
}

function fillRRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  hw: number,
  hh: number,
  radius: number,
  fill: string | CanvasGradient,
) {
  rrectPath(ctx, x, y, hw, hh, radius);
  ctx.fillStyle = fill;
  ctx.fill();
}

const BLINK_MS = 0.15;

/** Eye geometry in normalized units (overall radius = 1, +y down). */
const EYE_X = 0.48;
const EYE_Y = 0;
const EYE_RX = 0.235;
const EYE_RY = 0.265;
/** Corner radius of the rounded-rectangle eyes, as a fraction of EYE_RX. */
const EYE_RAD = 0.5;

export class Bot {
  private ctx: CanvasRenderingContext2D;
  private dpr = 0;
  private cssSide = 0;

  private nextBlinkAt = 1.8;
  private blinkStart = -10;
  private doubleBlink = false;

  private gazeX = 0;
  private gazeY = 0;
  private lastT: number | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable");
    this.ctx = ctx;
  }

  private ensureSize(side: number) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const px = Math.round(side * dpr);
    if (this.cssSide !== side || this.dpr !== dpr || this.canvas.width !== px || this.canvas.height !== px) {
      this.cssSide = side;
      this.dpr = dpr;
      this.canvas.width = px;
      this.canvas.height = px;
      this.canvas.style.width = `${side}px`;
      this.canvas.style.height = `${side}px`;
    }
  }

  draw(f: BotFrame) {
    const side = Math.max(8, Math.ceil(f.diameter + BOT_PAD * 2));
    this.ensureSize(side);
    this.canvas.style.left = `${f.cx - side / 2}px`;
    this.canvas.style.top = `${f.cy - side / 2}px`;
    this.canvas.style.opacity = f.diameter > 0.5 && f.opacity > 0.02 ? "1" : "0";

    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (f.diameter < 0.5 || f.opacity < 0.02) return;

    const t = f.now;
    const dt = this.lastT == null ? 0.016 : Math.min(0.05, Math.max(0, t - this.lastT));
    this.lastT = t;

    // Gaze follows the pointer, eased so the eyes glide instead of jumping.
    const dx = f.pointerX - f.cx;
    const dy = f.pointerY - f.cy;
    const dist = Math.hypot(dx, dy);
    const reach = Math.max(70, f.diameter * 4.5);
    let tx = 0;
    let ty = 0;
    if (dist > 1 && dist < 4000) {
      const k = Math.min(1, dist / reach) / dist;
      tx = dx * k;
      ty = dy * k * 0.75;
    }
    const ease = 1 - Math.exp(-dt * 12);
    this.gazeX += (tx - this.gazeX) * ease;
    this.gazeY += (ty - this.gazeY) * ease;

    // Blink schedule: every 2.2–5.4 s, with an occasional quick double blink.
    if (t >= this.nextBlinkAt) {
      this.blinkStart = t;
      this.doubleBlink = Math.random() < 0.22;
      this.nextBlinkAt = t + 2.2 + Math.random() * 3.2;
    }
    const blinkCurve = (x: number) => (x >= 0 && x < BLINK_MS ? Math.sin((x / BLINK_MS) * Math.PI) : 0);
    const bd = t - this.blinkStart;
    const blink = Math.max(blinkCurve(bd), this.doubleBlink ? blinkCurve(bd - 0.2) : 0);
    const open = 1 - 0.95 * blink;

    const dpr = this.dpr;
    const r = f.diameter / 2;
    const c = side / 2;
    const dragOver = !!f.fileDragOver;
    const glowHex = dragOver ? "#22c55e" : f.tint;
    const breathe = 1 + 0.022 * Math.sin((t * Math.PI * 2) / 3.6);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.save();
    ctx.globalAlpha = f.opacity;
    ctx.translate(c, c);
    if (f.gulp) ctx.scale(1.05, 0.86);
    ctx.scale(r, r);

    const lookX = this.gazeX * 0.13;
    const lookY = this.gazeY * 0.09;
    const rx = EYE_RX * (dragOver ? 1.12 : 1);
    const ry = Math.max(0.045, EYE_RY * breathe * open);
    const glowRy = Math.max(ry, EYE_RY * 0.5);

    for (const sign of [-1, 1]) {
      const ex = sign * EYE_X + lookX;
      const ey = EYE_Y + lookY;

      // Wide soft aura: the blur/glow the old Mochi had around the body.
      softEllipse(ctx, ex, ey, rx * 3.0, glowRy * 2.1, [
        [0, glowHex, dragOver ? 0.34 : 0.2],
        [0.5, glowHex, dragOver ? 0.13 : 0.07],
        [1, glowHex, 0],
      ]);
      // Tighter glow hugging the eye.
      softEllipse(ctx, ex, ey, rx * 1.75, Math.max(ry * 1.35, 0.15), [
        [0, "#ffffff", dragOver ? 0.3 : 0.22],
        [0.55, f.tint, dragOver ? 0.14 : 0.1],
        [1, f.tint, 0],
      ]);
      // The eye itself: vertical rounded rectangle with a soft blurred edge,
      // white a little weaker than pure white. Faint larger rounded rectangles
      // underneath fake the blur around the corners.
      const hw = rx * 1.02;
      const hh = ry * 1.04;
      const rad = rx * EYE_RAD;
      fillRRect(ctx, ex, ey, hw + rx * 0.34, hh + rx * 0.34, rad + rx * 0.24, rgba(f.tint, dragOver ? 0.2 : 0.12));
      fillRRect(ctx, ex, ey, hw + rx * 0.18, hh + rx * 0.18, rad + rx * 0.12, rgba(f.tint, 0.26));
      fillRRect(ctx, ex, ey, hw + rx * 0.07, hh + rx * 0.07, rad + rx * 0.05, rgba(lighten(f.tint, 0.12), 0.6));
      const eyeFill = ctx.createLinearGradient(ex, ey - hh, ex, ey + hh);
      eyeFill.addColorStop(0, rgba(lighten(f.tint, 0.55), 0.95));
      eyeFill.addColorStop(0.55, rgba(lighten(f.tint, 0.25), 0.93));
      eyeFill.addColorStop(1, rgba(f.tint, 0.9));
      fillRRect(ctx, ex, ey, hw, hh, rad, eyeFill);
    }

    ctx.restore();
  }
}
