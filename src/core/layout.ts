// Island geometry. All values are logical pixels (CSS px).

export type IslandMode = "hidden" | "compact" | "expanded";

export type IslandViewName = "overview" | "empty" | "greeting" | "approval" | "plan" | "question" | "confirm" | "settings" | "upload" | "uploading" | "choose" | "prompt" | "whatsNew" | "github" | "recap" | "update" | "quick" | "music" | "opencodeGo" | "weather";

export interface ViewLayout {
  height: number;
  botX: number;
  botY: number | null; // null = centred vertically on the card
  botDiameter: number;
}

// The window is a fixed 720x352 panel; the island is drawn inside it, glued to
// the top edge and horizontally centred. The extra 32px under the old 320px
// panel give room for the drag handle pill that hangs below the island box.
// When hidden, the window collapses to the tiny wake strip at the top centre
// and nothing polls at all.
export const PANEL_W = 720;
export const PANEL_H = 352;

export const NOTCH_W = 184;
export const NOTCH_H = 32;
export const COMPACT_W = 288; // NOTCH_W + 104
export const EXPANDED_W = 640;

export const ROUNDED_CORNER = 14; // hidden / compact
export const EXPANDED_CORNER = 22;

/** Invisible hover strip that wakes the island when hidden. */
export const WAKE_STRIP_W = 240;
export const WAKE_STRIP_H = 6;

// Card vertical bounds inside the expanded island (see #content / #header in
// style.css): top = 8px content padding + 34px header, bottom = 10px padding.
const CARD_TOP = 42;
const CARD_BOTTOM_INSET = 10;

// Horizontal centre of the mascot rail (between the card's left edge and the
// content column): card starts at x = 10; stacks pad content 108px from the
// card edge (x = 118), so the rail centre is 64. The empty view pads 118px
// (x = 128), moving its rail centre to 69.
const RAIL_CX = 64;
const EMPTY_CX = 69;

export const VIEW_LAYOUTS: Record<IslandViewName, ViewLayout> = {
  overview: { height: 168, botX: RAIL_CX, botY: null, botDiameter: 58 },
  empty: { height: 168, botX: EMPTY_CX, botY: null, botDiameter: 62 },
  greeting: { height: 156, botX: EMPTY_CX, botY: null, botDiameter: 62 },
  approval: { height: 192, botX: RAIL_CX, botY: null, botDiameter: 60 },
  question: { height: 236, botX: RAIL_CX, botY: null, botDiameter: 56 },
  confirm: { height: 270, botX: RAIL_CX, botY: null, botDiameter: 50 },
  settings: { height: 264, botX: RAIL_CX, botY: null, botDiameter: 58 },
  upload: { height: 184, botX: 70, botY: 108, botDiameter: 62 },
  uploading: { height: 156, botX: 70, botY: null, botDiameter: 28 },
  choose: { height: 176, botX: EMPTY_CX, botY: null, botDiameter: 52 },
  prompt: { height: 292, botX: RAIL_CX, botY: null, botDiameter: 48 },
  whatsNew: { height: 276, botX: RAIL_CX, botY: null, botDiameter: 50 },
  github: { height: 216, botX: RAIL_CX, botY: null, botDiameter: 52 },
  plan: { height: 252, botX: RAIL_CX, botY: null, botDiameter: 50 },
  recap: { height: 260, botX: RAIL_CX, botY: null, botDiameter: 50 },
  update: { height: 256, botX: RAIL_CX, botY: null, botDiameter: 52 },
  quick: { height: 262, botX: RAIL_CX, botY: null, botDiameter: 50 },
  // The player is a full card: the bot would sit on top of the cover, so it
  // stays out (diameter 0) instead of overlapping the artwork.
  music: { height: 262, botX: RAIL_CX, botY: null, botDiameter: 0 },
  opencodeGo: { height: 262, botX: RAIL_CX, botY: null, botDiameter: 52 },
  weather: { height: 212, botX: RAIL_CX, botY: null, botDiameter: 52 },
};

/**
 * Environments reachable with the side arrows while the island is expanded.
 * Decision/transient views (approvals, plan, questions, confirm, upload,
 * greeting) stay out so paging never throws away an unfinished task. The chat
 * is included: its draft text and history live in the DOM and survive paging.
 */
export interface EnvironmentDef {
  id: string;
  label: string;
  views: IslandViewName[];
  target: (hasTasks: boolean) => IslandViewName;
}

export const ENVIRONMENTS: EnvironmentDef[] = [
  {
    id: "home",
    label: "VisÃ£o geral",
    views: ["overview", "empty"],
    target: (hasTasks) => (hasTasks ? "overview" : "empty"),
  },
  {
    id: "opencodeGo",
    label: "OpenCode Go",
    views: ["opencodeGo"],
    target: () => "opencodeGo",
  },
  {
    id: "github",
    label: "GitHub",
    views: ["github"],
    target: () => "github",
  },
  {
    id: "weather",
    label: "Clima",
    views: ["weather"],
    target: () => "weather",
  },
  {
    id: "quick",
    label: "AÃ§Ãµes rÃ¡pidas",
    views: ["quick"],
    target: () => "quick",
  },
  {
    id: "music",
    label: "MÃºsica",
    views: ["music"],
    target: () => "music",
  },
  {
    id: "recap",
    label: "Resumo semanal",
    views: ["recap"],
    target: () => "recap",
  },
  {
    id: "whatsNew",
    label: "Novidades",
    views: ["whatsNew"],
    target: () => "whatsNew",
  },
  {
    id: "update",
    label: "AtualizaÃ§Ã£o",
    views: ["update"],
    target: () => "update",
  },
  {
    id: "settings",
    label: "ConfiguraÃ§Ãµes",
    views: ["settings"],
    target: () => "settings",
  },
  {
    id: "prompt",
    label: "Chat",
    views: ["prompt"],
    target: () => "prompt",
  },
];

/** Index of the environment that owns a view, or -1 for modal/transient views. */
export function environmentIndex(view: IslandViewName): number {
  return ENVIRONMENTS.findIndex((env) => env.views.includes(view));
}

export interface EnvironmentStep {
  index: number;
  id: string;
  label: string;
  view: IslandViewName;
}

/** Neighbouring environment for the side arrows (dir -1 = left, +1 = right), wrapping around. */
export function stepEnvironment(view: IslandViewName, dir: -1 | 1, hasTasks: boolean): EnvironmentStep | null {
  const index = environmentIndex(view);
  if (index < 0 || ENVIRONMENTS.length < 2) return null;
  const n = ENVIRONMENTS.length;
  const nextIndex = (index + dir + n) % n;
  const env = ENVIRONMENTS[nextIndex];
  return { index: nextIndex, id: env.id, label: env.label, view: env.target(hasTasks) };
}

/** Environment at an arbitrary (possibly wrapped) index. */
export function environmentAt(index: number): EnvironmentDef {
  const n = ENVIRONMENTS.length;
  return ENVIRONMENTS[((index % n) + n) % n];
}

export function islandSize(mode: IslandMode, view: IslandViewName): { w: number; h: number } {
  switch (mode) {
    case "hidden":
      return { w: NOTCH_W, h: 0 };
    case "compact":
      return { w: COMPACT_W, h: NOTCH_H };
    case "expanded":
      return { w: EXPANDED_W, h: VIEW_LAYOUTS[view].height };
  }
}

export function modeOrder(m: IslandMode): number {
  return m === "hidden" ? 0 : m === "compact" ? 1 : 2;
}

export interface BotPlacement {
  cx: number;
  cy: number;
  diameter: number;
  opacity: number;
}

/** Where the character sits inside the island (cy measured from its top edge). */
export function botPosition(mode: IslandMode, view: IslandViewName, islandH: number): BotPlacement {
  switch (mode) {
    case "hidden":
      return { cx: 46, cy: 16, diameter: 6, opacity: 0 };
    case "compact":
      return { cx: 40, cy: 16, diameter: 20, opacity: 1 };
    case "expanded": {
      const layout = VIEW_LAYOUTS[view];
      if (layout.botY != null) {
        return { cx: layout.botX, cy: layout.botY, diameter: layout.botDiameter, opacity: 1 };
      }
      // Centre on the real card box: from CARD_TOP down to the island's bottom
      // minus the content padding (same as the text column and buttons).
      const cy = CARD_TOP + (islandH - CARD_TOP - CARD_BOTTOM_INSET) / 2;
      return { cx: layout.botX, cy, diameter: layout.botDiameter, opacity: 1 };
    }
  }
}
