// Web Audio sound engine. Coucou ships 28 WAV cues; we synthesize equivalents
// with oscillators/noise so the build stays self-contained (no binary assets).

type OscType = OscillatorType;

interface Note {
  f: number;
  dur: number;
  type?: OscType;
  gain?: number;
  slide?: number;
  delay?: number;
}

interface NoiseBurst {
  dur: number;
  gain: number;
  filter?: number;
}

interface SoundDef {
  notes: Note[];
  noise?: NoiseBurst;
}

let ctx: AudioContext | null = null;
let enabled = true;
let volume = 0.12;

function ensureCtx(): AudioContext | null {
  if (ctx) return ctx;
  try {
    const Ctor = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  } catch {
    ctx = null;
  }
  return ctx;
}

function playDef(def: SoundDef) {
  if (!enabled) return;
  const c = ensureCtx();
  if (!c) return;
  if (c.state === "suspended") void c.resume();
  const now = c.currentTime;
  const master = c.createGain();
  master.gain.value = volume;
  master.connect(c.destination);

  for (const n of def.notes) {
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = n.type ?? "sine";
    const t0 = now + (n.delay ?? 0);
    osc.frequency.setValueAtTime(Math.max(1, n.f), t0);
    if (n.slide) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(1, n.f + n.slide), t0 + n.dur);
    }
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(n.gain ?? 0.5, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + n.dur);
    osc.connect(g);
    g.connect(master);
    osc.start(t0);
    osc.stop(t0 + n.dur + 0.05);
  }

  if (def.noise) {
    const size = Math.max(1, Math.floor(c.sampleRate * def.noise.dur));
    const buf = c.createBuffer(1, size, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < size; i++) data[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buf;
    const filt = c.createBiquadFilter();
    filt.type = "lowpass";
    filt.frequency.value = def.noise.filter ?? 1800;
    const g = c.createGain();
    g.gain.setValueAtTime(def.noise.gain, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + def.noise.dur);
    src.connect(filt);
    filt.connect(g);
    g.connect(master);
    src.start(now);
    src.stop(now + def.noise.dur + 0.02);
  }
}

// Compact descriptors. Frequencies in Hz, durations in seconds.
const N = (f: number, dur: number, opts: Partial<Note> = {}): Note => ({ f, dur, ...opts });

const SOUNDS: Record<string, SoundDef> = {
  open: { notes: [N(523, 0.08), N(659, 0.08, { delay: 0.07 }), N(784, 0.12, { delay: 0.14 })] },
  close: { notes: [N(784, 0.07), N(523, 0.1, { delay: 0.06 })] },
  peek: { notes: [N(660, 0.06), N(880, 0.09, { delay: 0.05, gain: 0.35 })] },
  reveal: { notes: [N(440, 0.05), N(554, 0.05, { delay: 0.04 }), N(659, 0.08, { delay: 0.08 })] },
  approve: { notes: [N(659, 0.07), N(880, 0.12, { delay: 0.06 })] },
  deny: { notes: [N(330, 0.1), N(220, 0.14, { delay: 0.09 })] },
  error: { notes: [N(220, 0.12), N(196, 0.16, { delay: 0.1 })], noise: { dur: 0.08, gain: 0.15, filter: 900 } },
  tick: { notes: [N(1200, 0.04, { type: "square", gain: 0.25 })] },
  blip: { notes: [N(880, 0.05, { type: "triangle", gain: 0.3 })] },
  hover: { notes: [N(587, 0.06, { gain: 0.2 })] },
  love: { notes: [N(523, 0.07), N(659, 0.07, { delay: 0.06 }), N(784, 0.09, { delay: 0.12 }), N(1047, 0.12, { delay: 0.18 })] },
  dizzy: { notes: [N(392, 0.08), N(330, 0.08, { delay: 0.07 }), N(262, 0.1, { delay: 0.14 }), N(196, 0.14, { delay: 0.22 })] },
  send: { notes: [N(784, 0.06), N(988, 0.09, { delay: 0.05 })] },
  pop: { notes: [N(660, 0.05), N(990, 0.08, { delay: 0.04, slide: 220 })] },
  finished: { notes: [N(523, 0.08), N(659, 0.08, { delay: 0.07 }), N(784, 0.14, { delay: 0.14 })] },
  question: { notes: [N(740, 0.07), N(880, 0.09, { delay: 0.06 })] },
  notification: { notes: [N(880, 0.06), N(660, 0.09, { delay: 0.07 })] },
  wake: { notes: [N(440, 0.05), N(554, 0.05, { delay: 0.04 }), N(659, 0.08, { delay: 0.08 })] },
  morph: { notes: [N(330, 0.06, { type: "triangle", gain: 0.2 })] },
  gulp: { notes: [N(262, 0.07, { type: "sawtooth", gain: 0.2 }), N(196, 0.1, { delay: 0.06, type: "sawtooth", gain: 0.18 })] },
  drop: { notes: [N(587, 0.06), N(440, 0.08, { delay: 0.05 })] },
  success: { notes: [N(659, 0.07), N(784, 0.07, { delay: 0.06 }), N(988, 0.12, { delay: 0.12 })] },
  warning: { notes: [N(440, 0.1), N(349, 0.12, { delay: 0.09 })] },
  start: { notes: [N(523, 0.06), N(659, 0.08, { delay: 0.05 })] },
  stop: { notes: [N(659, 0.06), N(523, 0.08, { delay: 0.05 })] },
  complete: { notes: [N(784, 0.08), N(988, 0.12, { delay: 0.07 })] },
  cancel: { notes: [N(392, 0.08), N(330, 0.1, { delay: 0.07 })] },
  blip2: { notes: [N(988, 0.04, { type: "triangle", gain: 0.28 })] },
};

export const Sound = {
  get enabled(): boolean {
    return enabled;
  },
  setEnabled(v: boolean) {
    enabled = v;
  },
  setVolume(v: number) {
    volume = Math.max(0, Math.min(1, v));
  },
  resume() {
    const c = ensureCtx();
    if (c && c.state === "suspended") void c.resume();
  },
  play(name: string) {
    const def = SOUNDS[name];
    if (!def) return;
    playDef(def);
  },
  idle() {
    // No-op: the webview has no idle sound requirement.
  },
};
