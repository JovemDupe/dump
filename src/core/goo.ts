// Jelly-like deformation for the island while it is pressed and dragged.
//
// The island hangs from the top edge of the monitor, so the deformation is
// anchored at the top edge (x = where the cursor pressed, y = 0): the grab
// point stays put, the body squishes down on press, stretches horizontally and
// shears behind the motion while dragged, then wobbles to rest on release.
// Each channel is a lightly damped second-order spring so the motion lags and
// rings out like a thick, gooey fluid instead of a rigid card.

export interface GooDragInput {
  phase: string;
  velocity: number;
  overscroll: number;
  edge: "" | "left" | "right";
}

type ChannelName = "sx" | "sy" | "skew" | "lift";

interface Channel {
  x: number;
  v: number;
  target: number;
}

const REST: Record<ChannelName, number> = { sx: 1, sy: 1, skew: 0, lift: 0 };
const PRESS: Record<ChannelName, number> = { sx: 1.032, sy: 0.935, skew: 0, lift: 1.4 };

// ω ≈ 14.3 rad/s, ζ ≈ 0.32: soft lag plus a few visible wobbles before rest.
const STIFFNESS = 205;
const DAMPING = 9.2;
const MAX_DT = 1 / 45;
const SUBSTEP = 1 / 120;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const snap = (v: number) => Math.round(v * 1000) / 1000;

export class Goo {
  private readonly el: HTMLElement;
  private readonly ch: Record<ChannelName, Channel> = {
    sx: { x: 1, v: 0, target: 1 },
    sy: { x: 1, v: 0, target: 1 },
    skew: { x: 0, v: 0, target: 0 },
    lift: { x: 0, v: 0, target: 0 },
  };
  private raf = 0;
  private last = 0;
  private kicked = false;

  constructor(el: HTMLElement) {
    this.el = el;
  }

  /** Pin the horizontal pivot under the cursor, at the top edge. */
  anchor(clientX: number, _clientY: number) {
    const r = this.el.getBoundingClientRect();
    if (r.width <= 0) return;
    // Map back into untransformed layout pixels (the rect can be mid-wobble).
    const lx = ((clientX - r.left) / r.width) * this.el.offsetWidth;
    this.el.style.setProperty("--goo-ox", `${clamp(lx, 0, this.el.offsetWidth).toFixed(1)}px`);
  }

  /** Finger pressed down: squish softly around the anchor. */
  press() {
    this.kicked = false;
    this.setTargets(PRESS);
    this.start();
  }

  /** Native drag feedback (phases mirror drag.rs). */
  onDrag(d: GooDragInput) {
    if (d.phase === "pressed") {
      this.kicked = false;
      this.setTargets(PRESS);
      this.start();
      return;
    }
    const pull = clamp(d.overscroll / 64, 0, 1);
    if (d.phase === "dragging") {
      this.kicked = false;
      const sp = clamp(d.velocity / 1700, -1, 1);
      const speed = Math.abs(sp);
      const stretch = 0.014 + speed * 0.036 + pull * 0.05;
      const edgeBias = d.edge === "right" ? -1 : d.edge === "left" ? 1 : 0;
      this.setTargets({
        sx: 1 + stretch,
        sy: 1 - stretch * 0.72,
        skew: -sp * 3.2 + edgeBias * pull * 2.6,
        lift: 1.4 + pull * 4.2,
      });
      this.start();
      return;
    }
    if (d.phase === "settling") {
      // Let go with momentum: the body keeps trailing and rings out.
      if (!this.kicked) {
        this.kicked = true;
        const sp = clamp(d.velocity / 1700, -1, 1);
        const speed = Math.abs(sp);
        this.ch.sx.v += speed * 0.48;
        this.ch.sy.v -= speed * 0.32;
        this.ch.skew.v -= sp * 46;
        this.ch.lift.v += speed * 30;
      }
      this.setTargets(REST);
      this.start();
      return;
    }
    // cancelled / settled / idle → relax back
    this.kicked = false;
    this.setTargets(REST);
    this.start();
  }

  /** Pointer released without a drag (click): bounce back from the press squish. */
  release() {
    this.setTargets(REST);
    this.start();
  }

  private setTargets(t: Record<ChannelName, number>) {
    this.ch.sx.target = t.sx;
    this.ch.sy.target = t.sy;
    this.ch.skew.target = t.skew;
    this.ch.lift.target = t.lift;
  }

  private start() {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.raf = 0;
    const dt = Math.min(MAX_DT, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    const steps = Math.max(1, Math.ceil(dt / SUBSTEP));
    const h = dt / steps;
    let moving = false;
    (Object.keys(this.ch) as ChannelName[]).forEach((k) => {
      const c = this.ch[k];
      for (let i = 0; i < steps; i++) {
        const a = STIFFNESS * (c.target - c.x) - DAMPING * c.v;
        c.v += a * h;
        c.x += c.v * h;
      }
      if (c.x !== c.target && Math.abs(c.x - c.target) < 0.0004 && Math.abs(c.v) < 0.02) {
        c.x = c.target;
        c.v = 0;
      }
      if (c.x !== c.target || c.v !== 0) moving = true;
    });
    this.paint();
    if (moving) this.raf = requestAnimationFrame(this.tick);
  };

  private paint() {
    const s = this.el.style;
    s.setProperty("--goo-sx", this.ch.sx.x.toFixed(4));
    s.setProperty("--goo-sy", this.ch.sy.x.toFixed(4));
    s.setProperty("--goo-skew", snap(this.ch.skew.x).toFixed(3));
    s.setProperty("--goo-lift", `${snap(this.ch.lift.x).toFixed(2)}px`);
  }
}
