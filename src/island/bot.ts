// Mochi, redesigned: two soft white vertical rounded-rectangle eyes glowing
// in the dark. No body, face or outfit — the existing black background makes
// them read as eyes. They blink now and then (with an occasional double blink)
// and glance toward the pointer, with the soft blur/glow the old Mochi had, in
// a slightly weaker white.
//
// The eyes also hold a mood: happy arcs, a thoughtful squint, an angry inward
// tilt, heavy sleepy lids, wide surprise. Each mood is a set of shape targets
// that ease in, so a change reads as the mascot reacting, never as a cut.

import type { Mood } from "./mood";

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
  /** Current expression; defaults to neutral. */
  mood?: Mood;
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

/**
 * Shape targets for one mood. Everything is in eye units and eases toward the
 * target, so intermediate frames are always plausible eyes.
 */
interface MoodShape {
  /** Eyelid opening, 1 = normal. */
  open: number;
  /** Mirrored tilt per eye (radians): left rotates one way, right the other. */
  tilt: number;
  /** Tilt applied to both eyes the same way (a head cock). */
  roll: number;
  /** 0 = filled eye, 1 = drawn happy arc. */
  curve: number;
  /** Horizontal size of both eyes. */
  width: number;
  /** Size difference between the eyes (left bigger, right smaller). */
  asym: number;
  /** Vertical offset; negative is up. */
  lift: number;
  /** Aura/glow strength multiplier. */
  glow: number;
  /** Slow wobble amplitude (confused). */
  wobble: number;
  /** Fast jitter amplitude (angry). */
  jitter: number;
  /** Speech pulse amplitude. */
  pulse: number;
  /** Bounce height played once when the mood starts. */
  bounce: number;
}

const NEUTRAL: MoodShape = {
  open: 1,
  tilt: 0,
  roll: 0,
  curve: 0,
  width: 1,
  asym: 0,
  lift: 0,
  glow: 1,
  wobble: 0,
  jitter: 0,
  pulse: 0,
  bounce: 0,
};

const MOOD_SHAPES: Record<Mood, MoodShape> = {
  neutral: NEUTRAL,
  // Arcs up, a small hop: the "everything went fine" face.
  happy: { ...NEUTRAL, curve: 1, width: 1.12, lift: -0.02, glow: 1.25, bounce: 0.12 },
  // Narrowed eyes drifting up: chewing on something.
  thinking: { ...NEUTRAL, open: 0.42, width: 1.02, lift: -0.08, glow: 0.75, wobble: 0.06 },
  // Quiet concentration while a tool runs.
  focused: { ...NEUTRAL, open: 0.55, width: 0.92, glow: 0.9, tilt: -0.14 },
  // One eye bigger, both tilted the same way, slow wobble.
  confused: { ...NEUTRAL, open: 0.9, asym: 0.3, roll: 0.24, width: 1.02, lift: -0.02, wobble: 0.16 },
  // Tops leaning in, tight, with a short shiver.
  angry: { ...NEUTRAL, open: 0.45, tilt: -0.42, width: 0.9, lift: 0.03, jitter: 0.04 },
  // Heavy lids, a little droop.
  sleepy: { ...NEUTRAL, open: 0.18, lift: 0.07, width: 1.12, glow: 0.5 },
  // Tall, thin, wide awake.
  surprised: { ...NEUTRAL, open: 1.4, width: 0.78, lift: -0.04, glow: 1.4 },
  // Talking: gentle pulse and sway.
  speaking: { ...NEUTRAL, open: 1.05, width: 1.05, pulse: 0.08, wobble: 0.06, glow: 1.15 },
};

const SHAPE_FIELDS = Object.keys(NEUTRAL) as (keyof MoodShape)[];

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

  private mood: Mood = "neutral";
  private moodSince = 0;
  private shape: MoodShape = { ...NEUTRAL };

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

    // Mood change: remember when it started so the bounce can play once.
    const mood = f.mood ?? "neutral";
    if (mood !== this.mood) {
      this.mood = mood;
      this.moodSince = t;
    }
    // Ease every shape parameter toward the mood, so nothing snaps.
    const target = MOOD_SHAPES[mood] ?? NEUTRAL;
    const shapeEase = 1 - Math.exp(-dt * 9);
    for (const key of SHAPE_FIELDS) {
      this.shape[key] += (target[key] - this.shape[key]) * shapeEase;
    }
    const shape = this.shape;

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
      const slow = mood === "sleepy";
      this.nextBlinkAt = t + (slow ? 1.4 : 2.2) + Math.random() * (slow ? 1.6 : 3.2);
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

    // Mood motion: slow wobble, fast shiver, speech pulse, one-off bounce.
    const age = t - this.moodSince;
    const wobble = Math.sin(t * 1.7) * shape.wobble;
    const jitter = Math.sin(t * 41) * shape.jitter;
    const pulse = 1 + Math.sin(t * 9) * shape.pulse;
    const bounce = shape.bounce * Math.exp(-age * 3.2) * Math.sin(age * 14);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.save();
    ctx.globalAlpha = f.opacity;
    ctx.translate(c, c);
    if (f.gulp) ctx.scale(1.05, 0.86);
    ctx.scale(r, r);

    const lookX = this.gazeX * 0.13;
    const lookY = this.gazeY * 0.09;
    const lift = shape.lift - bounce;
    const glow = shape.glow * (dragOver ? 1.4 : 1);

    for (const sign of [-1, 1]) {
      const mirror = sign < 0 ? 1 + shape.asym : 1 - shape.asym;
      const ex = sign * EYE_X + lookX;
      const ey = EYE_Y + lookY + lift;
      const rx = EYE_RX * (dragOver ? 1.12 : 1) * shape.width * mirror;
      const ry = Math.max(0.045, EYE_RY * breathe * open * shape.open * pulse);
      const angle = shape.roll + wobble + sign * (shape.tilt + jitter);

      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(angle);

      // Wide soft aura: the blur/glow the old Mochi had around the body.
      softEllipse(ctx, 0, 0, rx * 3.0, Math.max(ry, EYE_RY * 0.5) * 2.1, [
        [0, glowHex, (dragOver ? 0.34 : 0.2) * glow],
        [0.5, glowHex, (dragOver ? 0.13 : 0.07) * glow],
        [1, glowHex, 0],
      ]);
      // Tighter glow hugging the eye.
      softEllipse(ctx, 0, 0, rx * 1.75, Math.max(ry * 1.35, 0.15), [
        [0, "#ffffff", (dragOver ? 0.3 : 0.22) * glow],
        [0.55, f.tint, (dragOver ? 0.14 : 0.1) * glow],
        [1, f.tint, 0],
      ]);

      const hw = rx * 1.02;
      const hh = ry * 1.04;
      const rad = rx * EYE_RAD;
      const body = Math.max(0, 1 - shape.curve * 0.97);

      if (body > 0.01) {
        // Faint larger rounded rectangles underneath fake the blurred edge.
        fillRRect(ctx, 0, 0, hw + rx * 0.34, hh + rx * 0.34, rad + rx * 0.24, rgba(f.tint, (dragOver ? 0.2 : 0.12) * body));
        fillRRect(ctx, 0, 0, hw + rx * 0.18, hh + rx * 0.18, rad + rx * 0.12, rgba(f.tint, 0.26 * body));
        fillRRect(ctx, 0, 0, hw + rx * 0.07, hh + rx * 0.07, rad + rx * 0.05, rgba(lighten(f.tint, 0.12), 0.6 * body));
        const eyeFill = ctx.createLinearGradient(0, -hh, 0, hh);
        eyeFill.addColorStop(0, rgba(lighten(f.tint, 0.55), 0.95 * body));
        eyeFill.addColorStop(0.55, rgba(lighten(f.tint, 0.25), 0.93 * body));
        eyeFill.addColorStop(1, rgba(f.tint, 0.9 * body));
        fillRRect(ctx, 0, 0, hw, hh, rad, eyeFill);
      }

      if (shape.curve > 0.01) {
        // Happy arc: the eye becomes an upward bump, like a smiling lid.
        const aw = hw * 1.16;
        const top = -hh * 1.5 * (0.55 + 0.45 * open) * (0.8 + 0.2 * shape.open);
        ctx.beginPath();
        ctx.moveTo(-aw, hh * 0.34);
        ctx.quadraticCurveTo(0, top, aw, hh * 0.34);
        ctx.lineCap = "round";
        ctx.lineWidth = Math.max(0.035, rx * 0.6);
        const arcFill = ctx.createLinearGradient(0, top, 0, hh);
        arcFill.addColorStop(0, rgba(lighten(f.tint, 0.5), 0.95 * shape.curve));
        arcFill.addColorStop(1, rgba(f.tint, 0.88 * shape.curve));
        ctx.strokeStyle = arcFill;
        ctx.stroke();
      }

      ctx.restore();
    }

    ctx.restore();
  }
}
