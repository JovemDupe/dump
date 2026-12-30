// The island shell: DOM, geometry animation, FSM wiring, cursor and pointer handling.

import { Spring, Tracked, clamp } from "../core/anim";
import { Goo } from "../core/goo";
import { Bridge, type DragPayload, type WaContactCandidate } from "../core/bridge";
import { ICONS, h, icon } from "../core/dom";
import { botTint } from "../core/theme";
import { HAPPY_PULSE_MS, dominantPillState, moodFor } from "./mood";
import {
  EXPANDED_CORNER,
  NOTCH_W,
  PANEL_W,
  ROUNDED_CORNER,
  VIEW_LAYOUTS,
  WAKE_STRIP_H,
  WAKE_STRIP_W,
  botPosition,
  environmentAt,
  environmentIndex,
  islandSize,
  modeOrder,
  stepEnvironment,
  type IslandMode,
  type IslandViewName,
} from "../core/layout";
import { failedGoUsage, mockGoUsage, type OpencodeGoUsage } from "../core/opencodeGo";
import { State, saveChatHistory } from "../core/state";
import { pillCatalog } from "../config/pills";
import { Sound } from "../core/sound";
import { VoiceSession, isVoiceClosing, recognitionAvailable, warmUpSpeech } from "../core/voice";
import { WakeWordListener } from "../core/wake";
import { stripModelArtifacts } from "../core/text";
import {
  kokoroAvailable,
  kokoroWarmup,
  normalizeKokoroSpeed,
} from "../core/kokoro";
import { Bot } from "./bot";
import { IslandStateMachine } from "./fsm";
import { DesktopLink } from "./desktop";
import { buildGithubView } from "./views/github";
import { buildWeatherView } from "./views/weather";
import { WEATHER_ICONS, formatTemp, isStale, weatherLook } from "../core/weather";
import { buildMusicView } from "./views/music";
import { buildRecapView } from "./views/recap";
import { buildSettingsView } from "./views/settings";
import { buildUpdateView } from "./views/update";
import { buildPromptView } from "./views/prompt";
import { buildOpencodeGoView } from "./views/opencodeGo";
import { buildWhatsNewView } from "./views/whatsNew";
import type { ViewHost } from "./views/types";
import { streamChat, type ChatMessage } from "../ai/opencodego";
import { syncPollers } from "../integrations";
import { currentWeekStart, dayKey, saveRecapTurn } from "../core/recap";
import { isNewer, type UpdateRelease, type UpdateStatus } from "../core/update";
import {
  AUTO_MODEL,
  autoModelFor,
  fallbackModel,
  isGoModel,
  isLimitError,
  isModelUnavailableError,
  markModelCoolingDown,
  modelById,
  modelsAvailable,
  pickVisionModel,
  tierLabel,
  type ChatModel,
  type RequestLevel,
} from "../core/models";
import { calendarTemplateUrl, detectChatAction, detectMediaCommand, detectVoiceConfirmation, gmailComposeUrl, type ChatAction, type MediaIntent } from "../core/actions";
import { Media } from "../core/media";
import { isOpenableTarget, normalizeQuickTarget, type QuickDirs } from "../core/quick";
import {
  applyZoomRefinements,
  guideTargets,
  looksLikeGuideQuestion,
  normalizeGuideCommands,
  parseGuideCommands,
  parseZoomReply,
  pilotSystemPrompt,
  pilotZoomPrompt,
  unzoomPoint,
  type GuideCommand,
} from "../core/pilot";

/** Format a digits-only phone for display: +55 11 99999-0000 when it looks like a BR number. */
function formatPhoneDigits(d: string): string {
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) {
    const ddd = d.slice(2, 4);
    const rest = d.slice(4);
    return rest.length === 9
      ? `+55 ${ddd} ${rest.slice(0, 5)}-${rest.slice(5)}`
      : `+55 ${ddd} ${rest.slice(0, 4)}-${rest.slice(4)}`;
  }
  return `+${d}`;
}

/** Body colour follows the system theme so the eyes stay visible in light mode. */
/** Millisecond the folded island waits for its retract animation before unhooking the hit area. */
const COLLAPSE_DELAY_MS = 420;
/** How long the launch greeting stays up before asking the FSM to fold it. */
const GREETING_MS = 1800;
/** App version used to decide whether the "what's new" card should auto-open. */
const APP_VERSION = __APP_VERSION__;
const WHATS_NEW_KEY = "dump:whatsNewSeen";
/** Session id of the local OpenCode chat (continues across app restarts). */
const OPENCODE_SESSION_KEY = "dump:opencodeSession";
/** Marks that the current OpenCode session was started with the dedicated Dump agent. */
const OPENCODE_AGENT_KEY = "dump:opencodeAgentVersion";
const OPENCODE_AGENT_VERSION = "dump-1";
/** Monday of the last week for which the recap was auto-shown. */
const RECAP_AUTO_KEY = "dump:recapAutoWeek";
/** OpenCode Go card: data older than this is refreshed on open, and every minute while visible. */
const GO_FRESH_MS = 20_000;
const GO_REFRESH_MS = 60_000;
const GO_TICK_MS = 15_000;
const GO_CONSOLE_URL = "https://opencode.ai/console/go";
/** Extra px below the island box (inside the native hit rect) for the drag handle. */
const DRAG_HANDLE_ZONE = 26;

/** Per-pill counters accumulated between turn start and Stop for the weekly recap. */
interface RecapSession {
  start: number;
  project: string;
  files: Set<string>;
  commands: number;
  questions: number;
  allowed: number;
  denied: number;
}


export class Island {
  readonly fsm = new IslandStateMachine();

  private root: HTMLElement;
  private islandEl!: HTMLElement;
  private contentEl!: HTMLElement;
  private viewsEl!: HTMLElement;
  private wakeStrip!: HTMLElement;
  private botCanvas!: HTMLCanvasElement;
  private botGlow!: HTMLElement;
  private countdown!: HTMLElement;
  private clockEl!: HTMLElement;
  private miniGrid!: HTMLElement;
  private compactVoiceBtn!: HTMLButtonElement;
  private compactMedia!: HTMLDivElement;
  private compactPlayBtn!: HTMLButtonElement;
  private headerMedia!: HTMLDivElement;
  private headerMediaText!: HTMLSpanElement;
  private headerPlayBtn!: HTMLButtonElement;
  private soundBtn!: HTMLButtonElement;
  private settingsBtn!: HTMLButtonElement;
  private tabHome!: HTMLButtonElement;
  private quickBtn!: HTMLButtonElement;
  private goBtn!: HTMLButtonElement;
  private weatherBtn!: HTMLButtonElement;
  private weatherIconSlot!: HTMLSpanElement;
  private weatherTempSlot!: HTMLSpanElement;
  /** Side arrows for the multi-environment pager (visible only while expanded). */
  private envPrev!: HTMLButtonElement;
  private envNext!: HTMLButtonElement;
  /** Pill handle hanging below the island box (only reachable while expanded). */
  private dragHandle!: HTMLDivElement;

  private bot: Bot;
  private desktop: DesktopLink;
  private botPress: { x: number; y: number } | null = null;
  private views = new Map<IslandViewName, ViewHost>();
  private pillEls = new Map<string, HTMLElement>();

  private width = new Tracked(NOTCH_W);
  private height = new Tracked(0);
  private radius = new Tracked(ROUNDED_CORNER);
  private botCx = new Spring(46);
  private botCy = new Spring(16);
  private botSize = new Spring(6);
  private botVisible = false;

  private running = false;
  private lastFrame = 0;
  private dirty = true;

  /** True while the native window is folded to the wake strip (it starts folded). */
  private collapsed = true;
  private collapseTimer: number | null = null;
  private greetingTimer: number | null = null;
  /** Last hit rect handed to Rust, in panel coordinates. */
  private pushedRect = { x: -1, y: -1, w: -1, h: -1 };
  private cursorInside = false;
  private opencodeStreaming = false;
  /** Local OpenCode session id used for the direct (no API key) chat. */
  private opencodeSessionId = "";
  /** Assistant message currently receiving streamed OpenCode deltas. */
  private opencodeTurn: { role: string; text: string; activity?: string } | null = null;
  private opencodeStreamPaint = 0;
  /**
   * Whether the local OpenCode accepts OpenCode Go models in direct mode:
   * null = not tried yet, true = a Go model worked, false = Go unavailable.
   * When false, direct mode never picks/falls back to Go-only models.
   */
  private directGoUsable: boolean | null = null;
  /** Pilot Phase A: screenshot captured from the screen, attached to the next chat message. */
  private screenShot: { dataUrl: string; path: string; width: number; height: number } | null = null;
  /** Chat prompt box: keeps the island open while it has text, and is cleared on close. */
  private promptInput: HTMLInputElement | null = null;
  /** Free voice: Web Speech API recognition + OS voice for spoken replies. */
  private voice!: VoiceSession;
  /** Hands-free wake word ("Dump") while the app is idle. */
  private wake!: WakeWordListener;
  /** True while the "Conversar" loop is on (listen → answer → speak → listen). */
  private voiceConversation = false;
  /** Text already in the composer when voice dictation began. */
  private voiceBaseText = "";
  /** True from a voice-sent turn until its reply is spoken (or the loop stops). */
  private voiceBusy = false;
  /** Pending action waiting for a spoken "confirmo"/"cancelar" (only when the command came by voice). */
  private voiceConfirmId: number | null = null;
  /** True while recognition is open for the confirmation answer (keeps the confirm view). */
  private voiceConfirmListening = false;
  /** Live interim words heard on the confirmation step (shown under the card note). */
  private voiceConfirmPartial = "";
  /** Remember whether "Conversar" was on before a voice action, to resume after confirming. */
  private voiceActionWasConversation = false;
  private capturingScreen = false;
  /** Chat action waiting for the in-app confirmation card (confirm view). */
  private actionSeq = 1;
  private actionBusy = false;
  /** Live per-pill recap counters (deleted when the turn ends). */
  private recapSessions = new Map<string, RecapSession>();
  /** Auto-update check state (latest GitHub release vs APP_VERSION). */
  private updateStatus: UpdateStatus = { phase: "idle", latest: null, error: "", checkedAt: 0 };
  /** Well-known folders fetched once from Rust for the quick actions card. */
  private quickDirs: QuickDirs | null = null;
  /** OpenCode Go card: last sanitized backend result, loading flag and last refresh failure. */
  private goUsage: OpencodeGoUsage | null = null;
  private goLoading = false;
  private goLoadedAt = 0;
  private goRefreshError: string | null = null;

  // ── Upload / file drop ────────────────────────────────────────────────────
  private gulpUntil = 0;
  private uploadTens = 0;
  private uploadDone = false;
  private uploadFinishTimer: number | null = null;
  private dragLeaveTimer: number | null = null;

  // ── Island drag (reposition along the top of the monitor) ─────────────────
  private compactPress: { x: number; y: number; moved: boolean } | null = null;
  private dragPhase = "idle";
  private dragPhasePrev = "idle";
  private readonly goo: Goo;

  constructor(root: HTMLElement) {
    this.root = root;
    this.voice = new VoiceSession({
      onPhase: () => {
        this.syncTypingHold();
        State.notify();
      },
      onPartial: (text) => this.onVoicePartial(text),
      onFinal: (text) => this.onVoiceFinal(text),
      onSilentEnd: () => this.onVoiceSilentEnd(),
      onError: (message, code) => this.onVoiceError(message, code),
    });
    this.voice.setLanguage(State.settings.voiceLanguage || "pt-BR");
    this.voice.setEngine(
      State.settings.voiceEngine || "kokoro",
      State.settings.kokoroVoice || "pm_alex",
      normalizeKokoroSpeed(State.settings.voiceSpeed),
    );
    warmUpSpeech();
    if ((State.settings.voiceEngine || "kokoro") !== "system" && kokoroAvailable()) {
      void kokoroWarmup();
    }
    this.wake = new WakeWordListener(
      { onWake: (remainder) => this.onWakeWord(remainder) },
      State.settings.voiceLanguage || "pt-BR",
    );
    this.botCanvas = h("canvas", { id: "bot-canvas" });
    this.bot = new Bot(this.botCanvas);
    this.desktop = new DesktopLink({
      reveal: () => this.reveal(),
      dizzyFromDesktop: () => {},
    });
    this.build();
    this.goo = new Goo(this.islandEl);
    this.wireFsm();
    Sound.setEnabled(State.settings.soundEnabled);
    Sound.setVolume(State.settings.soundVolume);
    try {
      this.opencodeSessionId = localStorage.getItem(OPENCODE_SESSION_KEY) || "";
      // One-time migration: old sessions were created without the dedicated
      // "dump" agent (and may carry polluted prompt context). Start the next
      // conversation clean; the visible chat history stays untouched.
      if (localStorage.getItem(OPENCODE_AGENT_KEY) !== OPENCODE_AGENT_VERSION) {
        this.opencodeSessionId = "";
        localStorage.removeItem(OPENCODE_SESSION_KEY);
        localStorage.setItem(OPENCODE_AGENT_KEY, OPENCODE_AGENT_VERSION);
      }
    } catch {
      // ignore
    }
    this.wireInput();
    this.wireDragDrop();
    void this.desktop.init();
    // Music: the system session updates in the background; the pill repaints
    // when a track starts, changes or stops.
    Media.subscribe(() => {
      this.dirty = true;
      this.ensureRunning();
    });
    void Media.init();
    State.subscribe(() => {
      this.dirty = true;
      this.ensureRunning();
      this.fsm.homeToPetitDelay = State.settings.autoCloseInterval;
    this.fsm.petitToHiddenDelay = State.settings.absenceInterval;
      this.fsm.openOnHover = State.settings.openOnHover;
      Sound.setEnabled(State.settings.soundEnabled);
      Sound.setVolume(State.settings.soundVolume);
      syncPollers();
    });
    if (Bridge.available) {
      void Bridge.onDemoAdd((name) => {
        if (!State.tasks.includes(name)) State.tasks.push(name);
        State.view = "overview";
        if (State.mode !== "expanded") this.fsm.forceHome();
        else State.notify();
      });
      void Bridge.onDemoClear(() => {
        State.tasks = [];
        if (State.mode === "expanded") State.view = State.defaultView();
        State.notify();
      });
      void Bridge.onHookEvent((e) => this.handleHookEvent(e));
      void Bridge.onOpencodeStream((delta) => this.onOpenCodeDelta(delta));
      void Bridge.onOpencodeActivity((text) => this.onOpenCodeActivity(text));
    }
    // Integrations ask the island to reveal itself when an event arrives while folded.
    window.addEventListener("dump:reveal", () => {
      if (State.mode === "hidden") this.fsm.reveal();
    });

    if (Bridge.available) {
      void Bridge.onTrayOpen(() => this.reveal());
      void Bridge.onTraySettings(() => this.showSettings());
      void Bridge.onTrayMute(() => this.toggleSound());
      void Bridge.onTrayWhatsNew(() => this.showWhatsNew());
      void Bridge.onTrayRecap(() => this.showRecap());
      void Bridge.onTrayUpdate(() => this.showUpdate());
      void Bridge.onTrayQuick(() => this.showQuick());
    }

    if (Bridge.available) {
      void Bridge.onIslandDrag((d) => this.onIslandDrag(d));
    }

    if (Bridge.available) {
      void Bridge.onGlobalToggle(() => {
        if (State.mode === "hidden") this.fsm.reveal();
        else if (State.mode === "expanded") this.collapse();
        else this.fsm.click();
      });
    }
    window.setInterval(() => this.updateClock(), 10_000);
    window.setInterval(() => void this.refreshWeather(), 15 * 60_000);
    void this.refreshWeather();
    window.setInterval(() => {
      if (State.mode === "expanded" && State.view === "opencodeGo") this.tickOpencodeGo();
    }, GO_TICK_MS);
    this.applyGeometry();
  }

  // ── DOM ─────────────────────────────────────────────────────────────────────

  private build() {
    this.wakeStrip = h("div", { id: "wake-strip" });

    this.tabHome = h(
      "button",
      { class: "tab on", title: "Visão geral", onclick: () => this.setView("overview") },
      icon(ICONS.home, 17),
    );
    this.quickBtn = h(
      "button",
      { class: "tab", title: "Ações rápidas", onclick: () => this.showQuick() },
      icon(ICONS.bolt, 17),
    );
    this.goBtn = h(
      "button",
      { class: "tab", title: "OpenCode Go — usos e limites", onclick: () => this.showOpencodeGo() },
      icon(ICONS.gauge, 17),
    );
    this.weatherIconSlot = h("span", { class: "wx-tab-icon" });
    this.weatherTempSlot = h("span", { class: "wx-tab-temp" });
    this.weatherBtn = h(
      "button",
      {
        class: "tab wx-tab",
        title: "Clima — previsão do tempo",
        onclick: () => this.setView("weather"),
      },
      this.weatherIconSlot,
      this.weatherTempSlot,
    );
    this.soundBtn = h(
      "button",
      { title: "Silenciar", onclick: () => this.toggleSound() },
      icon(ICONS.soundOn, 18, 1.6),
    );
    this.settingsBtn = h(
      "button",
      { title: "Configurações", onclick: () => this.setView("settings") },
      icon(ICONS.gear, 18, 1.6),
    );
    const closeBtn = h(
      "button",
      { class: "close", title: "Recolher", onclick: () => this.collapse() },
      icon(ICONS.xmark, 17),
    );
    // Grab handle: a small pill hanging just below the island box, outside the
    // clip and centred, so nothing is taken from the header. Only shown while
    // expanded; in compact mode the whole pill is the handle.
    this.dragHandle = h(
      "div",
      {
        class: "drag-handle",
        "data-island-drag": "true",
        title: "Arraste para mover a ilha · dois cliques para centralizar",
      },
      h("span", { class: "drag-grip" }, h("i"), h("i"), h("i")),
    );
    const headerActions = h("div", { class: "header-actions" }, this.settingsBtn, this.soundBtn, closeBtn);
    const header = h(
      "div",
      { id: "header" },
      h("div", { class: "tabs" }, this.tabHome, this.quickBtn, this.goBtn, this.weatherBtn),
      headerActions,
    );

    this.viewsEl = h("div", { id: "views" });
    this.views.set("empty", this.buildEmpty());
    this.views.set("overview", this.buildOverview());
    this.views.set("greeting", this.buildGreeting());
    this.views.set("approval", this.buildApproval());
    this.views.set("plan", this.buildPlan());
    this.views.set("question", this.buildQuestion());
    this.views.set("confirm", this.buildConfirm());
    this.views.set("settings", this.buildSettings());
    this.views.set("upload", this.buildUpload());
    this.views.set("uploading", this.buildUploading());
    this.views.set("choose", this.buildChoose());
    this.views.set("prompt", this.buildPrompt());
    this.views.set("whatsNew", this.buildWhatsNew());
    this.views.set("github", this.buildGithub());
    this.views.set("weather", this.buildWeather());
    this.views.set("music", this.buildMusic());
    this.views.set("recap", this.buildRecap());
    this.views.set("update", this.buildUpdate());
    this.views.set("quick", this.buildQuick());
    this.views.set("opencodeGo", this.buildOpencodeGo());
    for (const v of this.views.values()) this.viewsEl.append(v.el);

    this.contentEl = h("div", { id: "content" }, header, this.viewsEl);
    const clip = h("div", { id: "island-clip" }, this.contentEl);

    this.botGlow = h("div", { id: "bot-glow" });
    this.countdown = h("div", { id: "countdown" });
    this.clockEl = h("div", { id: "island-clock" });
    this.miniGrid = h("div", { id: "mini-grid" });
    // Compact pill shortcut: start the hands-free conversation without opening
    // the panel first. Lives right where the old status mini-bot dot sat.
    this.compactVoiceBtn = h(
      "button",
      {
        id: "compact-voice",
        type: "button",
        title: "Conversar por voz — ou diga “Dump” para ativar",
        "aria-label": "Conversar por voz",
        onclick: (e: Event) => {
          e.stopPropagation();
          this.startConversationFromPill();
        },
      },
      icon(ICONS.mic, 12),
      h("span", null, "Conversar"),
    );
    this.compactVoiceBtn.addEventListener("mousedown", (e) => e.stopPropagation());
    this.compactVoiceBtn.addEventListener("pointerdown", (e) => e.stopPropagation());

    // Music strip: only the player buttons (previous / play-pause / next), in
    // the pill's corner. No track name: it reads as noise in a 288 px pill.
    // The same three sit at the top of the island when it expands.
    const mediaBtn = (cls: string, title: string, glyph: string, size: number, run: () => void) =>
      h(
        "button",
        {
          class: cls,
          type: "button",
          title,
          onclick: (e: Event) => {
            e.stopPropagation();
            run();
          },
        },
        icon(glyph, size, 1.7),
      );
    this.compactPlayBtn = mediaBtn("cm-btn cm-play", "Tocar", ICONS.play, 11, () => void Media.control("playPause"));
    this.compactMedia = h(
      "div",
      { id: "compact-media" },
      mediaBtn("cm-btn", "Anterior", ICONS.skipBack, 11, () => void Media.control("previous")),
      this.compactPlayBtn,
      mediaBtn("cm-btn", "Próxima", ICONS.skipNext, 11, () => void Media.control("next")),
    );
    this.compactMedia.addEventListener("mousedown", (e) => e.stopPropagation());
    this.compactMedia.addEventListener("pointerdown", (e) => e.stopPropagation());

    this.headerPlayBtn = mediaBtn("hmedia-btn", "Tocar", ICONS.play, 13, () => void Media.control("playPause"));
    // What's playing, next to the buttons (ellipsized: the header is small).
    this.headerMediaText = h("span", { class: "hmedia-text" });
    this.headerMedia = h(
      "div",
      { class: "header-media" },
      this.headerMediaText,
      mediaBtn("hmedia-btn hmedia-open", "Abrir o player", ICONS.music, 13, () => this.showMusic()),
      mediaBtn("hmedia-btn", "Anterior", ICONS.skipBack, 13, () => void Media.control("previous")),
      this.headerPlayBtn,
      mediaBtn("hmedia-btn", "Próxima", ICONS.skipNext, 13, () => void Media.control("next")),
    );
    // The header was built before these buttons existed; slot them in first.
    headerActions.prepend(this.headerMedia);

    // Side arrows for the multi-environment pager. They sit outside the clip
    // and outside the jelly skin (in the panel gutters), children of the plain
    // positioning box, so they only come in when the island is expanded and
    // the goo drag never drags or clips them.
    const envArrow = (cls: string, title: string, glyph: string, dir: -1 | 1) =>
      h(
        "button",
        {
          class: `env-arrow ${cls}`,
          type: "button",
          title,
          "aria-label": title,
          onclick: (e: Event) => {
            e.stopPropagation();
            this.stepEnvironment(dir);
          },
        },
        icon(glyph, 15, 2.1),
      );
    this.envPrev = envArrow("prev", "Ambiente anterior", ICONS.chevronLeft, -1);
    this.envNext = envArrow("next", "Próximo ambiente", ICONS.chevronRight, 1);

    // Jelly skin: everything that should wobble with the box (clip, handle,
    // Mochi, compact bits). The arrows stay outside it so the goo transform
    // can't push them past the panel edges.
    const skin = h(
      "div",
      { id: "island-skin" },
      clip,
      this.dragHandle,
      this.botGlow,
      this.botCanvas,
      this.clockEl,
      this.miniGrid,
      this.compactVoiceBtn,
      this.compactMedia,
      this.countdown,
    );

    this.islandEl = h("div", { id: "island" }, skin, this.envPrev, this.envNext);

    this.root.append(this.wakeStrip, this.islandEl);
    this.updateClock();
    this.syncDom();
    this.ensureRunning();
  }

  private buildEmpty(): ViewHost {
    const el = h(
      "div",
      { class: "view empty" },
      h(
        "div",
        { class: "card" },
        h(
          "div",
          { class: "stack empty-stack" },
          h(
            "div",
            { class: "text-col" },
            h("div", { class: "title" }, "Nada rodando agora."),
            h("div", { class: "sub" }, "Solte um arquivo ou janela, ou pergunte qualquer coisa."),
          ),
          h("div", { class: "grow" }),
          h(
            "button",
            { class: "btn primary", onclick: () => this.ask() },
            h("span", null, "Perguntar"),
          ),
        ),
      ),
    );
    return { el };
  }

  private buildOverview(): ViewHost {
    const who = h("div", { class: "who" });
    const ticker = h(
      "div",
      { class: "ticker" },
      h(
        "div",
        { class: "ticker-row", style: "top: 11px" },
        h("span", { class: "tick-icon" }, icon(ICONS.spark, 12, 1.7)),
        h("span", { class: "tick-text" }, "Sem atividades ainda"),
      ),
    );
    const jump = h(
      "button",
      { class: "icon-btn jump", title: "Abrir", onclick: () => this.openTarget() },
      icon(ICONS.arrowUpRight, 12),
    );
    const left = h(
      "div",
      { class: "left" },
      h(
        "div",
        { class: "card" },
        h("div", { class: "left-body" }, h("div", { class: "card-body" }, who, ticker)),
        jump,
      ),
    );

    const pills = h("div", { class: "pills" });
    this.rebuildPills(pills);

    const right = h("div", { class: "right" }, h("div", { class: "card" }, pills));

    const el = h("div", { class: "view overview" }, left, right);

    const sync = () => {
      who.replaceChildren();
      const name = State.tasks[0];
      if (name) {
        const dot = h("span", { class: "dot" });
        dot.style.width = "8px";
        dot.style.height = "8px";
        const cat = pillCatalog();
        dot.style.background = (cat[0]?.color) || "#4ade80";
        who.append(
          dot,
          h("span", { class: "name" }, name),
          h("span", { class: "tool" }, "Claude Code"),
          h("span", { class: "count" }, `${State.tasks.length}/${State.tasks.length}`),
        );
      }
      for (const [id, el] of this.pillEls) {
        el.classList.toggle("on", State.runningPills.has(id) || State.activeIntegrations.includes(id));
        el.classList.toggle("working", State.pillState[id] === "working");
      }
    };

    return { el, sync };
  }

  /** Render the overview pills from the (possibly user-extended) catalog. */
  private rebuildPills(container: HTMLElement) {
    container.replaceChildren();
    this.pillEls.clear();
    const catalog = pillCatalog();
    // Agents and the OpenCode Go provider always show; other integrations only when active.
    const visible = catalog.filter(
      (p) => p.kind === "agent" || p.id === "integration_opencode" || State.activeIntegrations.includes(p.id),
    );
    for (const p of visible) {
      const mini = h("i", { class: "mini" });
      mini.style.setProperty("--pc", p.color);
      const btn = h(
        "button",
        { class: "pill", title: p.name, onclick: () => this.focusPill(p.id) },
        mini,
        h("span", { class: "lbl" }, p.name),
      );
      btn.style.setProperty("--pc", p.color);
      this.pillEls.set(p.id, btn);
      container.append(btn);
    }
  }

  private buildGreeting(): ViewHost {
    const el = h(
      "div",
      { class: "view greeting" },
      h(
        "div",
        { class: "card" },
        h(
          "div",
          { class: "stack empty-stack" },
          h(
            "div",
            { class: "text-col" },
            h("div", { class: "title" }, "Oi! Eu sou o Dump."),
            h("div", { class: "sub" }, "Um cantinho no topo da tela para seus agentes de IA."),
          ),
        ),
      ),
    );
    return { el };
  }

  // ── FSM ─────────────────────────────────────────────────────────────────────

  private wireFsm() {
    this.fsm.homeToPetitDelay = State.settings.autoCloseInterval;
    this.fsm.petitToHiddenDelay = State.settings.absenceInterval;
    this.fsm.openOnHover = State.settings.openOnHover;
    this.fsm.onTransition = (_from, to) => {
      switch (to) {
        case "hidden":
          this.setMode("hidden");
          break;
        case "petit":
          this.setMode("compact");
          // A folded island has no open view. Keeping the last one (whatsNew,
          // greeting) would leave the eyes happy forever after closing that card.
          State.view = State.defaultView();
          if (!this.cursorInside) this.fsm.mouseLeft();
          break;
        case "home":
          this.expand(this.openingView());
          if (!this.cursorInside) this.fsm.mouseLeft();
          break;
        case "coucou":
          this.expand("greeting");
          break;
      }
      State.notify();
    };
  }

  /** Launch greeting: the island unfolds, says hello, then folds to compact. */
  launch() {
    this.fsm.launch();
  }

  /** What a click or hover opens on. A waiting permission or question comes first later. */
  private openingView(): IslandViewName {
    return State.defaultView();
  }

  private setMode(mode: IslandMode) {
    const prev = State.mode;
    if (mode === prev) return;
    if (mode === "expanded") Sound.play("open");
    if (prev === "expanded") Sound.play("close");
    State.mode = mode;
    this.updateWindowCollapsed();
    this.animateGeometry(modeOrder(mode) < modeOrder(prev));
    State.notify();
  }

  private expand(view: IslandViewName) {
    State.view = view;
    if (State.mode !== "expanded") {
      this.setMode("expanded");
    } else {
      this.animateGeometry(false);
    }
    State.lastActivity = performance.now();
    if (view === "greeting") {
      if (this.greetingTimer != null) window.clearTimeout(this.greetingTimer);
      this.greetingTimer = window.setTimeout(() => {
        this.greetingTimer = null;
        this.fsm.greetComplete();
      }, GREETING_MS);
    }
    State.notify();
  }

  /** Switch the view inside the open island (header tabs). */
  private setView(view: IslandViewName) {
    if (State.mode !== "expanded" || State.view === view) return;
    const grew = VIEW_LAYOUTS[view].height >= VIEW_LAYOUTS[State.view].height;
    State.view = view;
    State.lastActivity = performance.now();
    this.animateGeometry(!grew);
    State.notify();
  }

  /** Jump to the previous/next environment (side arrows or ←/→ keys); wraps around. */
  private stepEnvironment(dir: -1 | 1) {
    if (State.mode !== "expanded") return;
    const next = stepEnvironment(State.view, dir, State.tasks.length > 0);
    if (!next) return;
    Sound.play("blip");
    this.setView(next.view);
    if (next.view === "opencodeGo") void this.loadOpencodeGo(false);
    else if (next.view === "quick") void this.loadQuickDirs();
  }

  /**
   * Keep the open island from auto-folding while the chat box has text (typing
   * with the cursor elsewhere must not close it). When the text goes away and
   * the pointer is outside, restart the normal auto-close countdown.
   */
  private syncTypingHold() {
    const hasText = !!this.promptInput && this.promptInput.value.length > 0;
    const hold =
      hasText ||
      !!State.pendingAction ||
      this.voiceConversation ||
      this.voiceBusy ||
      this.voice.phase !== "idle";
    if (hold === this.fsm.holdOpen) return;
    this.fsm.setHoldOpen(hold);
    if (!hold && this.fsm.state === "home" && !this.cursorInside) {
      this.fsm.mouseLeft();
    }
  }

  /** Fold back to the compact island now (close button, Escape). Also drops the typed text. */
  private collapse() {
    this.stopVoice();
    if (this.promptInput && this.promptInput.value.length > 0) this.promptInput.value = "";
    if (State.pendingAction && !this.actionBusy) {
      State.pendingAction = null;
      State.whatsappLookup = null;
      this.appendAssistant("Cancelado — nada foi enviado nem aberto.");
      Sound.play("close");
    }
    this.syncTypingHold();
    this.fsm.pinned = false;
    this.fsm.forcePetit();
  }

  private appendAssistant(text: string) {
    State.chatHistory.push({ role: "assistant", text });
    if (State.chatHistory.length > 60) State.chatHistory.splice(0, State.chatHistory.length - 60);
    saveChatHistory(State.chatHistory);
  }

  /** Resolve the WhatsApp contact in the background before asking to confirm. */
  private async lookupWhatsAppContact(actionId: number, query: string) {
    State.whatsappLookup = {
      actionId,
      query,
      status: "searching",
      candidates: [],
      selected: null,
      error: "",
    };
    State.notify();
    let candidates: WaContactCandidate[] = [];
    let error = "";
    try {
      candidates = await Bridge.whatsappSearchContacts(query);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const cur = State.whatsappLookup;
    if (!cur || cur.actionId !== actionId) return;
    if (error) {
      State.whatsappLookup = { ...cur, status: "error", error, candidates: [], selected: null };
      Sound.play("warning");
    } else {
      const selected = candidates.length === 1 ? candidates[0] : null;
      State.whatsappLookup = { ...cur, status: "done", candidates, selected, error: "" };
      Sound.play(candidates.length === 0 ? "warning" : "blip");
    }
    if (State.pendingAction?.id === actionId) {
      if (State.mode === "expanded" && State.view === "confirm") this.animateGeometry(false);
      State.notify();
    }
  }

  /** User picked one of several matching contacts: show that contact for confirmation. */
  private pickWhatsAppCandidate(chatId: string) {
    const lk = State.whatsappLookup;
    if (!lk) return;
    const c = lk.candidates.find((x) => x.chatId === chatId);
    if (!c) return;
    State.whatsappLookup = { ...lk, selected: c };
    Sound.play("blip");
    if (State.mode === "expanded" && State.view === "confirm") this.animateGeometry(true);
    State.notify();
  }

  /** User confirmed the pending WhatsApp / Gmail / Calendar action: run it now. */
  private async confirmPendingAction(fromVoice = false) {
    const p = State.pendingAction;
    if (!p || this.actionBusy || this.opencodeStreaming) return;
    if (p.action.kind === "whatsapp" && !p.action.phone && p.action.contact) {
      const lk = State.whatsappLookup && State.whatsappLookup.actionId === p.id ? State.whatsappLookup : null;
      if (lk && (lk.status !== "done" || !lk.selected)) return;
    }
    this.actionBusy = true;
    this.opencodeStreaming = true;
    this.voiceConfirmId = null;
    this.voiceConfirmListening = false;
    this.voiceConfirmPartial = "";
    // Clicking a button while the voice prompt is speaking/listening must not
    // leave a recognition running that would later be treated as a new command.
    this.voice.cancel();
    this.voice.stopSpeaking();
    Sound.play("send");
    State.notify();
    let reply = "";
    try {
      reply = await this.runChatAction(p.action);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reply = `Não consegui executar a ação: ${msg}`;
    }
    this.appendAssistant(reply);
    this.actionBusy = false;
    this.opencodeStreaming = false;
    if (State.pendingAction?.id === p.id) State.pendingAction = null;
    State.whatsappLookup = null;
    this.syncTypingHold();
    if (State.mode === "expanded") this.setView("prompt");
    State.notify();
    this.promptInput?.focus();
    if (fromVoice) {
      const resume = this.voiceActionWasConversation;
      this.voiceActionWasConversation = false;
      if (resume) this.voiceConversation = true;
      this.voiceBusy = false;
      void this.speakVoiceReply(reply, resume);
    }
  }

  /** User declined the pending action: close the card and say nothing happened. */
  private cancelPendingAction(fromVoice = false) {
    if (!State.pendingAction || this.actionBusy) return;
    this.voiceConfirmId = null;
    this.voiceConfirmListening = false;
    this.voiceConfirmPartial = "";
    this.voice.cancel();
    this.voice.stopSpeaking();
    State.pendingAction = null;
    State.whatsappLookup = null;
    this.appendAssistant("Cancelado — nada foi enviado nem aberto.");
    Sound.play("blip");
    this.syncTypingHold();
    if (State.mode === "expanded") this.setView("prompt");
    State.notify();
    this.promptInput?.focus();
    if (fromVoice) {
      const resume = this.voiceActionWasConversation;
      this.voiceActionWasConversation = false;
      if (resume) this.voiceConversation = true;
      this.voiceBusy = false;
      void this.speakVoiceReply("Cancelado. Nada foi enviado.", resume);
    }
  }

  /** Open the "what's new" card (tray entry or one-time after an update). */
  showWhatsNew() {
    if (State.mode !== "expanded") this.fsm.forceHome();
    this.setView("whatsNew");
    try {
      localStorage.setItem(WHATS_NEW_KEY, APP_VERSION);
    } catch {
      // ignore
    }
  }

  /** True when the current build's highlights haven't been shown yet. */
  shouldShowWhatsNew(): boolean {
    try {
      return localStorage.getItem(WHATS_NEW_KEY) !== APP_VERSION;
    } catch {
      return true;
    }
  }

  /** Open the GitHub contributions card (overview GitHub pill or browser preview). */
  showGithub() {
    if (State.mode !== "expanded") this.fsm.forceHome();
    this.setView("github");
  }

  showWeather() {
    if (State.mode !== "expanded") this.fsm.forceHome();
    this.setView("weather");
  }

  /** Open the full player (cover, progress, controls, volume). */
  showMusic() {
    if (State.mode !== "expanded") this.fsm.forceHome();
    this.setView("music");
  }

  /** Open the plan approval card (browser preview). */
  showPlan() {
    if (State.mode !== "expanded") this.fsm.forceHome();
    this.setView("plan");
  }

  /** Open the weekly recap card (tray entry, Monday auto-show or browser preview). */
  showRecap() {
    if (State.mode !== "expanded") this.fsm.forceHome();
    this.setView("recap");
    try {
      localStorage.setItem(RECAP_AUTO_KEY, dayKey(Math.floor(currentWeekStart().getTime() / 1000)));
    } catch {
      // ignore
    }
  }

  /** True on Monday from 8am when this week's recap hasn't been shown yet. */
  shouldAutoShowRecap(now = new Date()): boolean {
    if (now.getDay() !== 1 || now.getHours() < 8) return false;
    try {
      return localStorage.getItem(RECAP_AUTO_KEY) !== dayKey(Math.floor(currentWeekStart(now).getTime() / 1000));
    } catch {
      return true;
    }
  }

  /** Open the settings card (tray entry or browser preview). */
  showSettings() {
    if (State.mode !== "expanded") this.fsm.forceHome();
    this.setView("settings");
  }

  /** Open the update card (tray entry, available release on launch or browser preview). */
  showUpdate() {
    if (State.mode !== "expanded") this.fsm.forceHome();
    this.setView("update");
  }

  /** Open the quick actions card (tray entry or browser preview). */
  showQuick() {
    if (State.mode !== "expanded") this.fsm.forceHome();
    this.setView("quick");
    void this.loadQuickDirs();
  }

  /** Open the OpenCode Go usage & limits card (header tab, side arrows or browser preview). */
  showOpencodeGo() {
    if (State.mode !== "expanded") this.fsm.forceHome();
    this.setView("opencodeGo");
    void this.loadOpencodeGo(false);
  }

  /** Browser preview: mock usage numbers so #opencodeGo can be checked without the app. */
  showOpencodeGoPreview() {
    this.goUsage = mockGoUsage();
    this.goLoadedAt = Date.now();
    this.goRefreshError = null;
    this.goLoading = false;
    this.showOpencodeGo();
  }

  /** Browser preview: the "no key" state (#opencodeGoEmpty). */
  showOpencodeGoEmptyPreview() {
    this.goUsage = failedGoUsage(
      "Nenhuma chave do OpenCode Go encontrada. Salve sua API key em Configurações.",
      "no-token",
    );
    this.goLoadedAt = Date.now();
    this.goRefreshError = null;
    this.goLoading = false;
    this.showOpencodeGo();
  }

  /** Fetch the sanitized Go usage from Rust, keeping the last good numbers on a failed refresh. */
  private async loadOpencodeGo(force = false) {
    if (!Bridge.available) {
      this.dirty = true;
      this.ensureRunning();
      return;
    }
    if (this.goLoading) return;
    const fresh = !!this.goUsage?.ok && Date.now() - this.goLoadedAt < GO_FRESH_MS;
    if (!force && fresh) return;
    this.goLoading = true;
    this.goRefreshError = null;
    this.dirty = true;
    this.ensureRunning();
    let next: OpencodeGoUsage | null = null;
    try {
      next = await Bridge.opencodeGoUsage();
    } catch (err) {
      console.error("opencode_go_usage failed", err);
    }
    this.goLoading = false;
    this.goLoadedAt = Date.now();
    if (next?.ok) {
      this.goUsage = next;
      this.goRefreshError = null;
    } else if (this.goUsage?.ok) {
      // Keep the stale meters visible; the footer explains why they were not refreshed.
      this.goRefreshError = next?.error || "Não consegui atualizar os usos agora.";
    } else {
      this.goUsage = next ?? failedGoUsage("Não foi possível consultar o OpenCode Go.", "other");
    }
    this.dirty = true;
    this.ensureRunning();
  }

  /** While the card is open: repaint countdowns and refresh stale data once a minute. */
  private tickOpencodeGo() {
    this.dirty = true;
    this.ensureRunning();
    if (!this.goLoading && Date.now() - this.goLoadedAt >= GO_REFRESH_MS) void this.loadOpencodeGo(false);
  }

  private async openGoConsole() {
    if (!Bridge.available) {
      window.open(GO_CONSOLE_URL, "_blank", "noopener");
      return;
    }
    try {
      await Bridge.quickOpen(GO_CONSOLE_URL);
    } catch (err) {
      console.error("open OpenCode Go console failed", err);
    }
  }

  private async loadQuickDirs() {
    if (this.quickDirs) return;
    const dirs = await Bridge.quickDirs();
    if (dirs) this.quickDirs = dirs;
  }

  private quickError(err: unknown): string {
    if (typeof err === "string") return err;
    if (err instanceof Error) return err.message;
    return String(err);
  }

  /** Browser preview: pretend a newer release is available. */
  showUpdatePreview() {
    this.updateStatus = {
      phase: "available",
      latest: {
        version: "0.2.0",
        url: "https://github.com/owner/repo/releases/tag/v0.2.0",
        notes: "- Novo card de atualizações\n- Ajustes de animação\n- Correções de estabilidade",
        published_at: new Date().toISOString(),
      },
      error: "",
      checkedAt: Date.now(),
    };
    this.showUpdate();
    State.notify();
  }

  /**
   * Ask GitHub for the latest release. When `autoShow` is true the card only
   * opens if a newer version exists (launch-time check).
   */
  async checkForUpdate(autoShow = false) {
    const repo = State.settings.updateRepo.trim();
    if (!repo) {
      if (autoShow) return;
      this.updateStatus = {
        phase: "error",
        latest: null,
        error: "configure o repositório (owner/repo) nas configurações",
        checkedAt: Date.now(),
      };
      State.notify();
      return;
    }
    this.updateStatus = { ...this.updateStatus, phase: "checking" };
    State.notify();
    try {
      if (!Bridge.available) throw new Error("verificação disponível só no app");
      const latest = (await Bridge.checkUpdate(repo)) as UpdateRelease | null;
      if (latest && isNewer(latest.version, APP_VERSION)) {
        this.updateStatus = { phase: "available", latest, error: "", checkedAt: Date.now() };
        if (autoShow) this.expand("update");
      } else {
        this.updateStatus = { phase: "uptodate", latest: null, error: "", checkedAt: Date.now() };
      }
    } catch (err) {
      this.updateStatus = {
        phase: "error",
        latest: null,
        error: err instanceof Error ? err.message : String(err),
        checkedAt: Date.now(),
      };
    }
    State.notify();
  }

  private async updateAction() {
    const s = this.updateStatus;
    if (s.phase === "checking") return;
    if (s.phase === "available" && s.latest) {
      try {
        await Bridge.openReleaseUrl(s.latest.url);
      } catch (err) {
        this.updateStatus = {
          phase: "error",
          latest: null,
          error: err instanceof Error ? err.message : String(err),
          checkedAt: Date.now(),
        };
        State.notify();
      }
      return;
    }
    await this.checkForUpdate(false);
  }

  // ── Hooks (agent events) ───────────────────────────────────────────────────

  private handleHookEvent(e: { id: string; payload: Record<string, unknown> }) {
    const p = e.payload || {};
    const eventName = String(p.hook_event_name || p.hookEventName || "");

    const pillId = this.routePill(p);
    if (!pillId) return; // ignored

    // Mark the pill as live and record a step.
    State.runningPills.add(pillId);
    const step = this.localizedStep(eventName, p);
    if (step) {
      if (!State.pillSteps[pillId]) State.pillSteps[pillId] = [];
      State.pillSteps[pillId].push(step);
      if (State.pillSteps[pillId].length > 50) State.pillSteps[pillId].shift();
    }

    // Per-pill bot state.
    State.pillState[pillId] = this.stateForEvent(eventName, p);

    const project = String(p.cwd || "")
      .split(/[\\/]/)
      .filter(Boolean)
      .pop() || "projeto";

    // Sync tasks list (running pill ids) for the overview "who".
    State.tasks = [...State.runningPills];

    // Weekly recap: collect per-session counters until the turn ends (Stop).
    const nowSec = Math.floor(Date.now() / 1000);
    let recap = this.recapSessions.get(pillId);
    if (!recap) {
      recap = { start: nowSec, project, files: new Set(), commands: 0, questions: 0, allowed: 0, denied: 0 };
      this.recapSessions.set(pillId, recap);
    }

    // Permission request → approval card (AskUserQuestion → question card, ExitPlanMode → plan card).
    if (eventName === "PermissionRequest") {
      const tool = String(p.tool_name || "Tool");
      if (tool === "ExitPlanMode") {
        const title = this.planTitle(p.tool_input);
        const raw = String((p.tool_input as any)?.plan ?? "").trim();
        State.pendingPlan = {
          id: e.id,
          sessionId: String(p.session_id || p.conversation_id || "unknown"),
          pillId,
          projectName: project,
          title,
          plan: raw || title,
        };
        this.expand("plan");
      } else if (tool !== "AskUserQuestion") {
        if (tool === "Bash") recap.commands++;
        const fp = String((p.tool_input as any)?.file_path ?? (p.tool_input as any)?.path ?? "");
        if (fp) recap.files.add(fp);
        const command = String((p.tool_input as any)?.command ?? tool);
        State.pendingApproval = {
          id: e.id,
          sessionId: String(p.session_id || p.conversation_id || "unknown"),
          pillId,
          tool,
          command,
          projectName: project,
          queueCount: 1,
        };
        this.expand("approval");
      }
    }

    // AskUserQuestion (via --ask) → question card.
    if (p.coucou_kind === "ask_user_question") {
      recap.questions++;
      const q = this.parseQuestion(p.tool_input);
      State.pendingQuestion = {
        id: e.id,
        sessionId: String(p.session_id || p.conversation_id || "unknown"),
        pillId,
        question: q.question,
        header: q.header,
        options: q.options,
        multiSelect: q.multiSelect,
        projectName: project,
      };
      this.expand("question");
    }

    // Turn ended.
    if (eventName === "Stop") {
      State.pillState[pillId] = "finished";
      this.pulseHappy();
      const r = this.recapSessions.get(pillId);
      if (r) {
        this.recapSessions.delete(pillId);
        saveRecapTurn({
          agent: pillId,
          project: r.project,
          start: r.start,
          end: Math.max(nowSec, r.start + 1),
          filesChanged: r.files.size,
          linesAdded: 0,
          linesRemoved: 0,
          commandsRun: r.commands,
          questions: r.questions,
        });
      }
      // Expand to show the finished state briefly (auto-collapse via FSM later).
      if (State.mode !== "expanded") this.fsm.forceHome();
    }
    if (eventName === "StopFailure") {
      State.pillState[pillId] = "error";
      if (State.mode !== "expanded") this.fsm.forceHome();
    }
    if (eventName === "SessionEnd") {
      State.runningPills.delete(pillId);
      delete State.pillSteps[pillId];
      delete State.pillState[pillId];
      this.recapSessions.delete(pillId);
      State.tasks = [...State.runningPills];
      if (State.pendingApproval?.pillId === pillId) State.pendingApproval = null;
      if (State.pendingPlan?.pillId === pillId) State.pendingPlan = null;
      if (State.pendingQuestion?.pillId === pillId) State.pendingQuestion = null;
    }

    // Expand compact island on a fresh session so the user sees activity.
    if (eventName === "SessionStart" && State.mode !== "expanded") {
      this.fsm.reveal();
    }
    if ((eventName === "UserPromptSubmit" || eventName === "Notification") && State.mode === "hidden") {
      this.fsm.reveal();
    }

    State.notify();
  }

  private routePill(p: Record<string, unknown>): string | null {
    const coucouAgent = String(p.coucou_agent || "").trim();
    if (coucouAgent === "codex") return "agent_codex";
    if (coucouAgent === "opencode") return "integration_opencode";
    if (coucouAgent && /^[a-z0-9-]{1,24}$/.test(coucouAgent) && coucouAgent !== "claude") {
      return `agent_${coucouAgent}`;
    }
    const bundle = String(p.bundle_id || "").toLowerCase();
    const term = String(p.term_program || "").toLowerCase();
    if (bundle === "com.todesktop.230313mzl4w4u92") return "agent_cursor";
    const isVsCode = term.includes("vscode") || bundle.includes("vscode");
    if (isVsCode) return "integration_claude";
    const knownTerminals = ["warp", "terminal", "iterm", "alacritty", "kitty", "wezterm", "hyper", "console", "cmd", "powershell"];
    if (knownTerminals.some((t) => term.includes(t) || bundle.includes(t))) return "integration_claude";
    // Events without a coucou_agent come from Claude Code itself.
    if (!coucouAgent) return "integration_claude";
    return null;
  }

  private stateForEvent(eventName: string, p: Record<string, unknown>): string {
    switch (eventName) {
      case "UserPromptSubmit":
        return "thinking";
      case "Stop":
        return "finished";
      case "StopFailure":
      case "PostToolUseFailure":
        return "error";
      case "Interrupt":
      case "SessionEnd":
        return "idle";
      case "Notification": {
        const msg = String(p.message || "").toLowerCase();
        if (msg.includes("rate limit")) return "ratelimit";
        if (msg.trim().endsWith("?")) return "question";
        return "working";
      }
      case "PermissionRequest":
        return "approval";
      default:
        return "working";
    }
  }

  private localizedStep(eventName: string, p: Record<string, unknown>): string | null {
    const tool = String(p.tool_name || "");
    const input = (p.tool_input as Record<string, unknown>) || {};
    switch (eventName) {
      case "SessionStart":
        return "sessão iniciada";
      case "UserPromptSubmit":
        return `prompt: ${String(p.message || "").slice(0, 50)}`.trim();
      case "PreToolUse":
        if (tool === "AskUserQuestion") return null;
        return this.stepForTool(tool, input);
      case "PostToolUse":
        return this.stepForTool(tool, input);
      case "PostToolUseFailure":
        return `${tool || "tool"} ✗ falhou`;
      case "SubagentStart":
        return "+ subagente";
      case "SubagentStop":
        return "✓ subagente concluído";
      case "Notification":
        return String(p.message || "").slice(0, 60) || null;
      case "Stop":
        return "concluído";
      case "StopFailure":
        return "falhou";
      default:
        return null;
    }
  }

  private stepForTool(tool: string, input: Record<string, unknown>): string {
    const cmd = input.command;
    if (typeof cmd === "string" && cmd.trim()) return `${tool} ${cmd.slice(0, 40)}`.trim();
    const fp = input.file_path || input.path || input.target_file;
    if (typeof fp === "string" && fp.trim()) {
      const name = String(fp).split(/[\\/]/).pop() || fp;
      return `${tool} ${name}`;
    }
    return tool || "ação";
  }

  private planTitle(input: unknown): string {
    const text = String((input as any)?.plan || (input as any)?.command || "").trim();
    const first = text.split(/\n/).map((s) => s.trim()).find((s) => s.length > 0) || "Plano";
    return first.slice(0, 80);
  }

  private parseQuestion(input: unknown): { question: string; header?: string; options: { label: string; description?: string }[]; multiSelect: boolean } {
    const obj = (input as Record<string, unknown>) || {};
    const q = (Array.isArray(obj.questions) ? obj.questions[0] : obj) as Record<string, unknown>;
    const options = Array.isArray(q.options)
      ? (q.options as any[]).map((o) => ({
          label: String(o.label ?? o.value ?? o),
          description: o.description ? String(o.description) : undefined,
        }))
      : [];
    return {
      question: String(q.question ?? q.text ?? "Pergunta"),
      header: q.header ? String(q.header) : undefined,
      options,
      multiSelect: !!q.multiSelect,
    };
  }

  private async decideApproval(decision: "allow" | "deny" | "always") {
    const a = State.pendingApproval;
    if (!a) return;
    Sound.play(decision === "deny" ? "deny" : "approve");
    await Bridge.sendApprovalDecision(a.id, decision);
    State.pendingApproval = null;
    State.view = State.defaultView();
    this.animateGeometry(false);
    State.notify();
  }

  private async decidePlan(decision: "allow" | "deny") {
    const plan = State.pendingPlan;
    if (!plan) return;
    Sound.play(decision === "deny" ? "deny" : "approve");
    await Bridge.sendApprovalDecision(plan.id, decision);
    State.pendingPlan = null;
    State.view = State.defaultView();
    this.animateGeometry(false);
    State.notify();
  }

  private async answerQuestion(id: string, label: string) {
    const q = State.pendingQuestion;
    if (!q || q.id !== id) return;
    await Bridge.sendQuestionAnswers(id, { [q.question]: label });
    State.pendingQuestion = null;
    State.view = State.defaultView();
    State.notify();
  }

  private async replyInTerminal() {
    const q = State.pendingQuestion;
    if (!q) return;
    await Bridge.sendQuestionAnswers(q.id, null);
    State.pendingQuestion = null;
    State.view = State.defaultView();
    State.notify();
  }

  private foldApproval() {
    if (!State.pendingApproval && !State.pendingPlan && !State.pendingQuestion) return;
    if (State.mode !== "expanded") return;
    State.isPinned = true;
    this.fsm.pinned = true;
    this.fsm.forcePetit();
  }

  private buildUpload(): ViewHost {
    const zone = h("div", { class: "upload-zone" },
      h("div", { class: "upload-title" }, "Solte seus arquivos aqui"),
      h("div", { class: "upload-chips" },
        h("span", { class: "chip" }, "PDF"),
        h("span", { class: "chip" }, "Imagens"),
        h("span", { class: "chip" }, "Código"),
        h("span", { class: "chip" }, "Docs"),
      ),
    );
    const el = h("div", { class: "view upload" },
      h("div", { class: "card" },
        h("div", { class: "upload-body" }, zone),
      ),
    );
    return { el };
  }

  private buildUploading(): ViewHost {
    const percent = h("span", { class: "upload-percent" }, "0%");
    const title = h("div", { class: "title" }, "Enviando arquivo");
    const bar = h("div", { class: "upload-bar" },
      h("div", { class: "upload-bar-fill" }),
    );
    const el = h("div", { class: "view uploading" },
      h("div", { class: "card" },
        h("div", { class: "upload-body" },
          title,
          percent,
          bar,
        ),
      ),
    );
    const sync = () => {
      const p = Math.max(0, Math.min(1, State.uploadProgress));
      percent.textContent = `${Math.round(p * 100)}%`;
      const fill = el.querySelector(".upload-bar-fill") as HTMLElement | null;
      if (fill) fill.style.width = `${p * 100}%`;
    };
    return { el, sync };
  }

  private buildChoose(): ViewHost {
    const title = h("div", { class: "title" }, "arquivo pronto.");
    const askBtn = h("button", { class: "btn primary", onclick: () => this.setView("prompt") }, h("span", null, "Perguntar sobre ele"));
    const mailBtn = h("button", { class: "btn secondary", onclick: () => this.setView("prompt") }, h("span", null, "Enviar por email"));
    const el = h("div", { class: "view choose" },
      h("div", { class: "card" },
        h("div", { class: "stack empty-stack" },
          h("div", { class: "text-col" }, title, h("div", { class: "sub" }, "Escolha o que fazer com o arquivo.")),
          h("div", { class: "grow" }),
          h("div", { class: "actions" }, askBtn, mailBtn),
        ),
      ),
    );
    const sync = () => {
      const n = State.droppedFiles.length || (State.droppedFile ? 1 : 0);
      title.textContent = n > 1 ? `${n} arquivos prontos.` : "arquivo pronto.";
    };
    return { el, sync };
  }

  private buildPrompt(): ViewHost {
    const self = this;
    return buildPromptView({
      captureScreen: () => this.captureScreen(),
      runGuide: (input) => void this.runGuide(input),
      toggleMic: () => this.toggleMic(),
      sendPrompt: (input) => void this.sendPrompt(input),
      toggleConversation: () => this.toggleConversation(),
      newConversation: () => this.newConversation(),
      setPromptInput: (input) => { this.promptInput = input; },
      syncTypingHold: () => this.syncTypingHold(),
      clearScreenShot: () => { this.screenShot = null; },
      get screenShot() { return self.screenShot; },
      get opencodeSessionId() { return self.opencodeSessionId; },
      get opencodeStreaming() { return self.opencodeStreaming; },
      get capturingScreen() { return self.capturingScreen; },
      get voicePhase() { return self.voice.phase; },
      get voiceConversation() { return self.voiceConversation; },
      get activity() { return self.opencodeTurn?.activity; },
    });
  }

  /** Reset the chat log and the local OpenCode session (fresh conversation). */
  private newConversation() {
    if (this.opencodeStreaming) return;
    State.chatHistory = [];
    this.opencodeSessionId = "";
    this.screenShot = null;
    State.chatAlert = null;
    State.pendingAction = null;
    State.whatsappLookup = null;
    this.syncTypingHold();
    try {
      localStorage.removeItem(OPENCODE_SESSION_KEY);
    } catch {
      // ignore
    }
    saveChatHistory([]);
    State.notify();
  }

  /**
   * Models available for selection right now. In direct mode, once a Go model
   * was refused by the local OpenCode (no OpenCode Go subscription/login), Go
   * models are hidden unless the caller explicitly allows trying them.
   */
  private modelPool(now = Date.now(), allowGo = true): ChatModel[] {
    const available = modelsAvailable(now);
    const direct = State.settings.opencodeMode !== "api";
    const goBlocked = direct && (this.directGoUsable === false || (!allowGo && this.directGoUsable !== true));
    return goBlocked ? available.filter((m) => !isGoModel(m)) : available;
  }

  /**
   * Pick a replacement model after a failed attempt: gone from rotation on a
   * limit error (6h cooldown), or swapped when the local OpenCode says the
   * model is unavailable (e.g. OpenCode Go not active on this PC).
   */
  private replacementFor(
    failed: ChatModel,
    error: string,
    needsVision: boolean,
    text: string,
  ): { model: ChatModel; kind: "limit" | "unavailable" } | null {
    const now = Date.now();
    const unavailable = isModelUnavailableError(error);
    if (!unavailable) markModelCoolingDown(failed.id, now);
    const direct = State.settings.opencodeMode !== "api";
    if (direct && isGoModel(failed)) {
      // Go unavailable, or its monthly limit ran out: stop auto-picking Go
      // models for this session so later turns go straight to the free model.
      if (unavailable || /opencode go/i.test(error)) this.directGoUsable = false;
    }
    // Replacements never gamble on untested Go models in direct mode.
    const pool = this.modelPool(now, false).filter((m) => m.id !== failed.id);
    if (pool.length === 0) return null;
    if (unavailable) {
      if (needsVision) {
        const vision = pickVisionModel(null, now, pool);
        return vision ? { model: vision, kind: "unavailable" } : null;
      }
      const hasFile = State.promptContext?.kind === "file";
      return { model: autoModelFor(text, hasFile, pool).model, kind: "unavailable" };
    }
    let fallback = fallbackModel(failed.id, now, pool);
    if (!fallback) return null;
    // A screenshot needs eyes: prefer another available vision model.
    if (needsVision && !fallback.vision) {
      fallback = pickVisionModel(null, now, pool) ?? fallback;
    }
    return { model: fallback, kind: "limit" };
  }

  /** Pick the chat model: manual pick, or automatic rotation by request difficulty. */
  private resolveModel(
    text: string,
    needsVision = false,
  ): { model: ChatModel; auto: boolean; level: RequestLevel | null; reason: string } {
    const visionReason = "a tarefa envolve enxergar a tela (captura anexada)";
    const setting = State.settings.chatModel || AUTO_MODEL;
    const manual = setting !== AUTO_MODEL ? modelById(setting) : undefined;
    const now = Date.now();
    if (manual) {
      if (needsVision && !manual.vision) {
        const vm = pickVisionModel(null, now, this.modelPool(now));
        if (vm) return { model: vm, auto: true, level: null, reason: visionReason };
      }
      return { model: manual, auto: false, level: null, reason: "" };
    }
    if (needsVision) {
      const vm = pickVisionModel(null, now, this.modelPool(now));
      if (vm) return { model: vm, auto: true, level: "standard", reason: visionReason };
    }
    const hasFile = State.promptContext?.kind === "file";
    const choice = autoModelFor(text, hasFile, this.modelPool(now));
    return { model: choice.model, auto: true, level: choice.level, reason: choice.reason };
  }

  /** Surface a failed chat attempt as a visible error alert (never silent). */
  private reportOutcome(outcome: { ok: boolean; error: string }, model: ChatModel) {
    if (outcome.ok) return;
    const prefix = isLimitError(outcome.error)
      ? "Limite atingido"
      : isModelUnavailableError(outcome.error)
        ? "Modelo indisponível"
        : "Falha no chat";
    State.chatAlert = {
      kind: "error",
      text: `${prefix} (${model.name}): ${outcome.error.slice(0, 140)}`,
      at: Date.now(),
    };
    Sound.play("error");
  }

  /**
   * Pilot Phase A: capture the screen and attach it to the next message.
   * Seeing only — nothing is clicked or typed on the machine.
   */
  private async captureScreen() {
    if (this.capturingScreen || this.opencodeStreaming) return;
    this.capturingScreen = true;
    State.notify();
    try {
      const shot = await Bridge.pilotCaptureScreen();
      if (shot) {
        this.screenShot = { dataUrl: shot.data_url, path: shot.path, width: shot.width, height: shot.height };
        State.chatAlert = null;
        Sound.play("blip");
      } else if (!Bridge.available) {
        State.chatAlert = {
          kind: "warn",
          text: "Captura de tela só funciona no app instalado — aqui no navegador não dá.",
          at: Date.now(),
        };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      State.chatAlert = { kind: "error", text: `Não consegui capturar a tela: ${msg.slice(0, 140)}`, at: Date.now() };
      Sound.play("error");
    } finally {
      this.capturingScreen = false;
      State.notify();
    }
  }

  /**
   * Guide zoom pass: for each guessed target (max 2) crop + upscale the region
   * around it and ask the model for the exact point inside the zoomed image.
   * Verified targets replace the coarse guess; rejected guesses are dropped.
   */
  private async refineGuideCommands(
    goal: string,
    modelId: string,
    shot: { path: string; width: number; height: number },
    commands: GuideCommand[],
  ): Promise<GuideCommand[]> {
    const targets = guideTargets(commands, 2);
    if (targets.length === 0) return commands;
    const cropW = Math.max(160, Math.round(shot.width * 0.175));
    const cropH = Math.max(90, Math.round((cropW * 9) / 16));
    const results = await Promise.all(
      targets.map(async (t) => {
        try {
          const z = await Bridge.pilotZoomCrop(shot.path, t.x, t.y, cropW, cropH);
          if (!z) return { found: false };
          const zp = pilotZoomPrompt(shot.width, shot.height, { x: z.x, y: z.y, w: z.crop_w, h: z.crop_h }, z.width, z.height);
          let replyText = "";
          if (State.settings.opencodeMode === "api") {
            const apiKey = await Bridge.getSecret("opencode-go-api-key");
            if (!apiKey) return { found: false };
            const baseUrl = (await Bridge.getSecret("opencode-go-base-url")) || "https://opencode.ai/inference/go/openai/v1";
            replyText = await streamChat({
              apiKey,
              baseUrl,
              model: modelId,
              messages: [
                { role: "system", content: zp },
                {
                  role: "user",
                  content: [
                    { type: "text", text: `Objetivo do usuário: ${goal}` },
                    { type: "image_url", image_url: { url: z.data_url } },
                  ],
                },
              ],
              onDelta: () => {},
            });
          } else {
            const reply = await Bridge.pilotGuideDirect(`${zp}\n\nObjetivo do usuário: ${goal}`, modelId, z.path);
            replyText = reply.text;
          }
          const parsed = parseZoomReply(replyText);
          if (!parsed.found || parsed.x == null || parsed.y == null) return { found: false };
          const full = unzoomPoint(
            { x: z.x, y: z.y, cropW: z.crop_w, cropH: z.crop_h, width: z.width, height: z.height },
            parsed.x,
            parsed.y,
          );
          return { found: true, x: full.x, y: full.y };
        } catch (err) {
          console.error("guide zoom refine failed", err);
          return { found: false };
        }
      }),
    );
    return applyZoomRefinements(commands, targets, results);
  }

  /**
   * Pilot Phase B (Modo Guia / sombra): look at the screen, ask a vision model
   * for drawing commands, and show them on the click-through overlay.
   * Nothing is clicked or typed on the machine.
   * `preset` is used by the automatic router (a typed "onde clico…?" ask);
   * otherwise the goal is read from the input.
   */
  private async runGuide(input: HTMLInputElement, preset?: string) {
    if (this.opencodeStreaming || this.capturingScreen) return;
    const goal = (preset ?? input.value).trim();
    if (!goal) {
      State.chatAlert = {
        kind: "warn",
        text: 'Digite o que você quer fazer na tela e clique em Guia (ex.: "onde clico para abrir as configurações?").',
        at: Date.now(),
      };
      State.notify();
      input.focus();
      return;
    }
    input.value = "";
    State.chatHistory.push({ role: "user", text: `Guia: ${goal}` });
    Sound.play("send");
    const assistant = { role: "assistant", text: "" };
    State.chatHistory.push(assistant);
    if (State.chatHistory.length > 60) State.chatHistory.splice(0, State.chatHistory.length - 60);
    saveChatHistory(State.chatHistory);

    const pick = this.resolveModel(`${goal} guia tela`, true);
    let model = pick.model;
    State.chatAlert = null;
    if (model.limited || model.tier !== "free") {
      const label =
        model.tier === "paid" ? "Modelo pago" : model.tier === "free" ? "Modelo grátis com limite" : "Modelo com limite";
      const how = pick.auto ? ` (auto: ${pick.reason})` : "";
      State.chatAlert = {
        kind: "warn",
        text: `${label}: ${model.name}${how} — ${model.note}.`,
        at: Date.now(),
      };
      Sound.play("warning");
    }

    this.opencodeStreaming = true;
    this.opencodeTurn = assistant;
    this.opencodeStreamPaint = 0;
    State.runningPills.add("integration_opencode");
    State.pillState["integration_opencode"] = "working";
    State.tasks = [...State.runningPills];
    State.notify();

    try {
      if (!Bridge.available) throw new Error("disponível apenas no app instalado");
      const shot = await Bridge.pilotCaptureScreen();
      if (!shot) throw new Error("não consegui capturar a tela");
      const prompt = pilotSystemPrompt(shot.width, shot.height);
      const attemptGuide = async (m: ChatModel): Promise<string> => {
        if (State.settings.opencodeMode === "api") {
          const apiKey = await Bridge.getSecret("opencode-go-api-key");
          if (!apiKey) throw new Error("configure a chave da API OpenCode Go ou mude a conexão para Direto");
          const baseUrl = (await Bridge.getSecret("opencode-go-base-url")) || "https://opencode.ai/inference/go/openai/v1";
          let lastPaint = 0;
          return streamChat({
            apiKey,
            baseUrl,
            model: m.id,
            messages: [
              { role: "system", content: prompt },
              {
                role: "user",
                content: [
                  { type: "text", text: `Objetivo do usuário: ${goal}` },
                  { type: "image_url", image_url: { url: shot.data_url } },
                ],
              },
            ],
            onDelta: (delta) => {
              assistant.text += delta;
              const now = performance.now();
              if (now - lastPaint > 80) {
                lastPaint = now;
                State.notify();
              }
            },
          });
        }
        // Direct mode: the local OpenCode CLI runs through a dedicated agent
        // with ALL tools denied (Rust builds the inline config), so the vision
        // model can only look at the screenshot and answer — it never acts.
        const reply = await Bridge.pilotGuideDirect(
          `${prompt}\n\nObjetivo do usuário: ${goal}`,
          m.id,
          shot.path,
        );
        return reply.text;
      };
      let raw = "";
      try {
        raw = await attemptGuide(model);
        if (State.settings.opencodeMode !== "api" && isGoModel(model)) this.directGoUsable = true;
      } catch (err) {
        const firstMsg = err instanceof Error ? err.message : String(err);
        const limit = isLimitError(firstMsg);
        const replacement = limit || isModelUnavailableError(firstMsg)
          ? this.replacementFor(model, firstMsg, true, `${goal} guia tela`)
          : null;
        if (!replacement) throw err;
        const failed = model;
        model = replacement.model;
        assistant.text = "";
        State.chatAlert = {
          kind: limit ? "error" : "warn",
          text: limit
            ? `Limite de ${failed.name} estourado — tentei o guia com ${model.name} (${tierLabel(model.tier, model.limited)}). ${failed.name} fica fora da rotação por 6h.`
            : `${failed.name} não está disponível no seu OpenCode — usei ${model.name} (${tierLabel(model.tier, model.limited)}) no guia.`,
          at: Date.now(),
        };
        State.notify();
        raw = await attemptGuide(model);
        if (State.settings.opencodeMode !== "api" && isGoModel(model)) this.directGoUsable = true;
      }
      let commands = parseGuideCommands(raw);
      if (commands.length > 0 && guideTargets(commands, 2).length > 0) {
        assistant.text = "Conferindo o ponto exato na tela…";
        State.notify();
        commands = await this.refineGuideCommands(goal, model.id, shot, commands);
      }
      if (commands.length === 0) {
        assistant.text = `Não consegui extrair comandos de guia da resposta do modelo:\n${raw.slice(0, 240)}`;
        State.chatAlert = {
          kind: "error",
          text: `Guia sem comandos válidos (${model.name}) — nada foi desenhado.`,
          at: Date.now(),
        };
        Sound.play("error");
      } else {
        const marks = normalizeGuideCommands(commands, shot.width, shot.height);
        const spoken = commands
          .filter((c): c is { kind: "say" | "done"; text: string } => c.kind === "say" || c.kind === "done")
          .map((c) => c.text)
          .join("\n");
        const drawn = commands.filter((c) => c.kind !== "say" && c.kind !== "done").length;
        assistant.text = `${spoken || "Guia pronto."}${drawn ? `\n(${drawn} marcação(ões) na tela — nada foi clicado.)` : ""}`;
        await Bridge.pilotOverlayShow(marks);
        Sound.play("approve");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      assistant.text = `Não consegui rodar o modo guia: ${msg.slice(0, 200)}`;
      State.chatAlert = {
        kind: "error",
        text: `Modo guia falhou (${model.name}): ${msg.slice(0, 140)}`,
        at: Date.now(),
      };
      Sound.play("error");
    } finally {
      this.opencodeTurn = null;
      this.opencodeStreaming = false;
      State.runningPills.add("integration_opencode");
      State.pillState["integration_opencode"] = "finished";
      this.pulseHappy();
      State.tasks = [...State.runningPills];
      if (!State.activeIntegrations.includes("integration_opencode")) {
        State.activeIntegrations.push("integration_opencode");
      }
      saveChatHistory(State.chatHistory);
      State.notify();
      input.focus();
    }
  }

  // ── Free voice: dictation + hands-free conversation ───────────────────────

  /** Start listening. `conversation` keeps the loop going after each reply. */
  private startVoice(conversation: boolean) {
    if (this.opencodeStreaming) return;
    if (!recognitionAvailable()) {
      State.chatAlert = {
        kind: "error",
        text: "Reconhecimento de voz não está disponível neste WebView. No Windows, atualize o WebView2 (Edge) e tente de novo.",
        at: Date.now(),
      };
      Sound.play("error");
      State.notify();
      return;
    }
    // Free the microphone from the idle wake-word listener before listening.
    this.wake?.stop();
    // Voice always lives in the chat card, so open it before listening.
    if (State.mode !== "expanded") this.expand("prompt");
    else if (State.view !== "prompt") this.setView("prompt");
    this.voiceConversation = conversation;
    this.voiceConfirmId = null;
    this.voiceConfirmListening = false;
    this.voiceConfirmPartial = "";
    this.voiceActionWasConversation = false;
    this.voiceBaseText = this.promptInput?.value.trim() ?? "";
    this.voice.setLanguage(State.settings.voiceLanguage || "pt-BR");
    this.voice.setEngine(
      State.settings.voiceEngine || "kokoro",
      State.settings.kokoroVoice || "pm_alex",
      normalizeKokoroSpeed(State.settings.voiceSpeed),
    );
    this.voice.stopSpeaking();
    if ((State.settings.voiceEngine || "kokoro") !== "system" && kokoroAvailable()) {
      void kokoroWarmup();
    }
    State.chatAlert = null;
    const ok = this.voice.start();
    if (!ok) this.voiceConversation = false;
    this.syncTypingHold();
    State.notify();
  }

  /** Stop listening/speaking and leave conversation mode. */
  private stopVoice() {
    this.voiceConversation = false;
    this.voiceBusy = false;
    this.voiceConfirmId = null;
    this.voiceConfirmListening = false;
    this.voiceConfirmPartial = "";
    this.voiceActionWasConversation = false;
    this.voice.cancel();
    this.voice.stopSpeaking();
    this.voiceBaseText = "";
    this.syncTypingHold();
    State.notify();
    this.syncWakeWord();
  }

  /** Mic button: one voice command (tap again to finish and send; tap while speaking to shush). */
  private toggleMic() {
    const phase = this.voice.phase;
    if (phase === "listening") {
      // Finish this utterance now; the final transcript is sent by onVoiceFinal.
      if (this.voiceConversation) this.voiceConversation = false;
      this.voice.stop();
      State.notify();
      return;
    }
    if (phase === "speaking") {
      this.voice.stopSpeaking();
      if (!this.voiceConversation) return;
    }
    if (this.voiceConversation) {
      this.stopVoice();
      return;
    }
    this.startVoice(false);
  }

  /** "Conversar" pill: hands-free loop until tapped again, Escape, or a hard error. */
  private toggleConversation() {
    if (this.voiceConversation || this.voice.phase !== "idle") {
      this.stopVoice();
      return;
    }
    this.startVoice(true);
  }

  /** Compact pill shortcut: open the chat and start the hands-free conversation. */
  private startConversationFromPill() {
    if (this.opencodeStreaming) return;
    if (this.voiceConversation || this.voice.phase !== "idle") {
      this.stopVoice();
      return;
    }
    if (this.fsm.state !== "home") this.fsm.forceHome();
    else if (State.mode !== "expanded") this.expand("prompt");
    Sound.resume();
    this.startVoice(true);
  }

  /** True when the idle wake-word listener may own the microphone. */
  private canWakeNow(): boolean {
    return (
      State.settings.wakeWordEnabled !== false &&
      State.view !== "greeting" &&
      !this.voiceConversation &&
      !this.voiceBusy &&
      this.voice.phase === "idle" &&
      this.voiceConfirmId === null &&
      !this.opencodeStreaming &&
      !State.pendingAction &&
      !State.pendingApproval &&
      !State.pendingQuestion &&
      !State.pendingPlan
    );
  }

  /** Keep the wake-word listener armed exactly while the app is idle. */
  private syncWakeWord() {
    if (!this.wake) return;
    this.wake.setLanguage(State.settings.voiceLanguage || "pt-BR");
    if (this.canWakeNow()) this.wake.start();
    else this.wake.stop();
  }

  /** Heard "Dump": bring the chat up and start the conversation (or send the command said after it). */
  private onWakeWord(remainder: string) {
    if (!this.canWakeNow()) return;
    const command = remainder.trim();
    // Leave hidden/compact through a real FSM transition so folding works later.
    if (this.fsm.state !== "home") this.fsm.forceHome();
    else if (State.mode !== "expanded") this.expand("prompt");
    if (State.view !== "prompt") this.setView("prompt");
    Sound.resume();
    State.lastActivity = performance.now();
    if (command && this.promptInput) {
      this.voiceConversation = true;
      this.voiceConfirmId = null;
      this.voiceConfirmListening = false;
      this.voiceConfirmPartial = "";
      this.voiceActionWasConversation = false;
      this.voiceBaseText = "";
      this.voiceBusy = true;
      this.voice.setLanguage(State.settings.voiceLanguage || "pt-BR");
      this.voice.setEngine(
        State.settings.voiceEngine || "kokoro",
        State.settings.kokoroVoice || "pm_alex",
        normalizeKokoroSpeed(State.settings.voiceSpeed),
      );
      this.voice.stopSpeaking();
      if ((State.settings.voiceEngine || "kokoro") !== "system" && kokoroAvailable()) {
        void kokoroWarmup();
      }
      State.chatAlert = null;
      this.promptInput.value = command;
      this.syncTypingHold();
      State.notify();
      void this.sendPrompt(this.promptInput, true);
      return;
    }
    this.startVoice(true);
  }

  private onVoicePartial(text: string) {
    if (this.voiceConfirmListening) {
      this.voiceConfirmPartial = text;
      State.notify();
      return;
    }
    if (!this.promptInput) return;
    const base = this.voiceBaseText;
    this.promptInput.value = base ? `${base} ${text}` : text;
    this.syncTypingHold();
    // Repaint the active view (the log hides while the composer has text).
    State.notify();
  }

  private onVoiceFinal(text: string) {
    if (this.voiceConfirmListening) {
      this.voiceConfirmListening = false;
      this.voiceConfirmPartial = "";
      this.voice.cancel();
      this.handleVoiceConfirmReply(text);
      return;
    }
    if (!this.promptInput) {
      this.voiceConversation = false;
      State.notify();
      return;
    }
    const base = this.voiceBaseText;
    this.promptInput.value = base ? `${base} ${text}` : text;
    this.voiceBaseText = "";
    this.voiceBusy = true;
    void this.sendPrompt(this.promptInput, true);
  }

  /** Recognition ended without a final transcript: keep the active loop listening. */
  private onVoiceSilentEnd() {
    if (this.voiceConfirmId != null) {
      this.voiceConfirmListening = false;
      this.voiceConfirmPartial = "";
      if (
        State.pendingAction?.id === this.voiceConfirmId &&
        State.mode === "expanded" &&
        State.view === "confirm" &&
        !this.opencodeStreaming
      ) {
        this.scheduleNextConfirmListen();
      }
      State.notify();
      return;
    }
    if (!this.voiceConversation || this.opencodeStreaming) return;
    // Drop any unfinished interim text so it does not leak into the next turn.
    if (this.promptInput) this.promptInput.value = this.voiceBaseText;
    this.syncTypingHold();
    State.notify();
    this.scheduleNextListen();
  }

  private onVoiceError(message: string, code: string) {
    if (!message || code === "aborted") return;
    if (code === "no-speech") {
      if (this.voiceConfirmId != null && !this.opencodeStreaming) {
        const id = this.voiceConfirmId;
        window.setTimeout(() => {
          if (
            this.voiceConfirmId === id &&
            State.pendingAction?.id === id &&
            State.mode === "expanded" &&
            State.view === "confirm" &&
            !this.opencodeStreaming &&
            this.voice.phase === "idle"
          ) {
            this.startVoiceConfirm();
          }
        }, 350);
        return;
      }
      // Silence: keep a conversation alive by listening again shortly.
      if (this.voiceConversation && !this.opencodeStreaming) {
        window.setTimeout(() => {
          if (this.voiceConversation && this.voice.phase === "idle" && !this.opencodeStreaming) {
            this.startVoice(true);
          }
        }, 350);
        return;
      }
    } else {
      // Hard failures (no mic, blocked, no network, bad language) end the loop.
      this.voiceConversation = false;
      this.voiceBusy = false;
      this.voiceConfirmId = null;
      this.voiceConfirmListening = false;
      this.voiceConfirmPartial = "";
      this.voiceActionWasConversation = false;
    }
    if (this.promptInput) this.promptInput.value = this.voiceBaseText;
    this.voiceBaseText = "";
    State.chatAlert = { kind: "error", text: message, at: Date.now() };
    Sound.play("error");
    this.syncTypingHold();
    State.notify();
  }

  private scheduleNextListen() {
    window.setTimeout(() => {
      if (this.voiceConversation && this.voice.phase === "idle" && !this.opencodeStreaming) {
        this.startVoice(true);
      }
    }, 260);
  }

  private scheduleNextConfirmListen() {
    const id = this.voiceConfirmId;
    if (id == null) return;
    window.setTimeout(() => {
      if (
        this.voiceConfirmId === id &&
        State.pendingAction?.id === id &&
        State.mode === "expanded" &&
        State.view === "confirm" &&
        !this.opencodeStreaming &&
        this.voice.phase === "idle"
      ) {
        this.startVoiceConfirm();
      }
    }, 260);
  }

  /** Start listening for "confirmo"/"cancelar" while keeping the confirm card open. */
  private startVoiceConfirm() {
    const id = this.voiceConfirmId;
    if (id == null || State.pendingAction?.id !== id) return;
    if (State.mode !== "expanded" || State.view !== "confirm" || this.opencodeStreaming) return;
    if (!recognitionAvailable()) {
      this.voiceConfirmListening = false;
      State.notify();
      return;
    }
    this.wake?.stop();
    this.voiceConversation = false;
    this.voiceBaseText = "";
    this.voice.setLanguage(State.settings.voiceLanguage || "pt-BR");
    this.voice.setEngine(
      State.settings.voiceEngine || "kokoro",
      State.settings.kokoroVoice || "pm_alex",
      normalizeKokoroSpeed(State.settings.voiceSpeed),
    );
    this.voiceConfirmListening = true;
    this.voiceConfirmPartial = "";
    const ok = this.voice.start();
    if (!ok) this.voiceConfirmListening = false;
    this.syncTypingHold();
    State.notify();
  }

  /** Ask aloud for a yes/no on the voice-originated action, then listen for it. */
  private async beginVoiceConfirmation(actionId: number) {
    if (this.voiceConfirmId !== actionId || State.pendingAction?.id !== actionId) return;
    this.wake?.stop();
    this.voice.setEngine(
      State.settings.voiceEngine || "kokoro",
      State.settings.kokoroVoice || "pm_alex",
      normalizeKokoroSpeed(State.settings.voiceSpeed),
    );
    await this.speakConfirmAndListen("Diga confirmo para enviar ou cancelar.");
  }

  /** Speak a short confirmation prompt/retry, then listen again while the action is pending. */
  private async speakConfirmAndListen(text: string) {
    const id = this.voiceConfirmId;
    if (id == null || State.pendingAction?.id !== id) return;
    this.voiceConfirmListening = false;
    this.voiceConfirmPartial = "";
    State.notify();
    this.wake?.stop();
    await this.voice.speak(text);
    if (this.voiceConfirmId !== id || State.pendingAction?.id !== id) return;
    if (State.mode !== "expanded" || State.view !== "confirm" || this.opencodeStreaming) return;
    if (!recognitionAvailable()) {
      State.notify();
      return;
    }
    this.scheduleNextConfirmListen();
  }

  /** Why Confirmar is still locked, if it is (same rules as the card button). */
  private pendingConfirmBlocker(): "" | "searching" | "error" | "empty" | "multiple" {
    const p = State.pendingAction;
    if (!p || p.action.kind !== "whatsapp" || p.action.phone || !p.action.contact) return "";
    const l = State.whatsappLookup && State.whatsappLookup.actionId === p.id ? State.whatsappLookup : null;
    if (!l) return "";
    if (l.status === "searching") return "searching";
    if (l.status === "error") return "error";
    if (l.candidates.length === 0) return "empty";
    if (l.candidates.length > 1 && !l.selected) return "multiple";
    return "";
  }

  /** Spoken "confirmo"/"cancelar" while the action card is open. */
  private handleVoiceConfirmReply(text: string) {
    const id = this.voiceConfirmId;
    this.voiceConfirmListening = false;
    this.voiceConfirmPartial = "";
    if (id == null || State.pendingAction?.id !== id) {
      State.notify();
      return;
    }
    const intent = detectVoiceConfirmation(text);
    if (intent === "cancel") {
      this.voiceConfirmId = null;
      this.cancelPendingAction(true);
      return;
    }
    if (intent === "confirm") {
      const blocker = this.pendingConfirmBlocker();
      if (blocker === "searching") {
        void this.speakConfirmAndListen("Só um instante, ainda estou procurando o contato.");
        return;
      }
      if (blocker === "multiple") {
        this.voiceConfirmId = null;
        State.notify();
        void this.voice.speak("Tem mais de um contato. Escolha na tela.");
        return;
      }
      if (blocker === "error" || blocker === "empty") {
        this.voiceConfirmId = null;
        State.notify();
        void this.voice.speak("Não achei o contato. Nada foi enviado.");
        return;
      }
      this.voiceConfirmId = null;
      State.notify();
      void this.confirmPendingAction(true);
      return;
    }
    void this.speakConfirmAndListen("Não entendi. Diga confirmo para enviar ou cancelar.");
  }

  /** Speak an assistant reply, then keep the loop alive in conversation mode. */
  private async speakVoiceReply(text: string, continueConversation: boolean, closing = false) {
    if (State.settings.voiceReplies === false || !text.trim()) {
      if (closing) this.finishClosingConversation();
      else if (continueConversation) this.scheduleNextListen();
      return;
    }
    this.wake?.stop();
    this.voice.setEngine(
      State.settings.voiceEngine || "kokoro",
      State.settings.kokoroVoice || "pm_alex",
      normalizeKokoroSpeed(State.settings.voiceSpeed),
    );
    await this.voice.speak(text);
    if (closing) {
      // The user thanked or said goodbye: the reply is done, end the loop.
      this.finishClosingConversation();
      return;
    }
    if (!continueConversation) return;
    if (!this.voiceConversation || this.opencodeStreaming) return;
    if (State.mode !== "expanded" || State.view !== "prompt") {
      this.voiceConversation = false;
      State.notify();
      return;
    }
    this.scheduleNextListen();
  }

  /** Closing turn finished speaking: leave conversation mode and rearm the wake word. */
  private finishClosingConversation() {
    this.voiceConversation = false;
    this.voiceBusy = false;
    this.voiceBaseText = "";
    this.syncTypingHold();
    State.notify();
    this.syncWakeWord();
  }

  private async sendPrompt(input: HTMLInputElement, fromVoice = false) {
    const text = input.value.trim();
    const closingVoiceTurn = fromVoice && isVoiceClosing(text);
    if (!text || this.opencodeStreaming) {
      if (fromVoice) this.voiceBusy = false;
      return;
    }
    if (!fromVoice && (this.voiceConversation || this.voice.phase !== "idle")) {
      // Typing instead of talking cancels the voice loop cleanly.
      this.stopVoice();
    }
    // Integrations straight from the chat: prepare the WhatsApp message,
    // Gmail compose or Google Calendar event and answer right here (OpenCode
    // isn't called; nothing is sent or saved without the user confirming).
    const action = detectChatAction(text);
    // "onde clico…?", "como faço pra abrir as configurações…?" — screen-guide
    // questions go straight to Modo Guia (marks on the overlay, nothing clicked)
    // instead of the general chat agent.
    if (!action && looksLikeGuideQuestion(text)) {
      input.value = "";
      if (fromVoice) {
        const wasConversation = this.voiceConversation;
        this.voiceBusy = false;
        this.voiceConversation = false;
        if (wasConversation) void this.voice.speak("Vou te mostrar na tela.");
      }
      this.syncTypingHold();
      await this.runGuide(input, text);
      return;
    }
    input.value = "";
    State.chatHistory.push({ role: "user", text });
    Sound.play("send");
    if (action) {
      // Integration request (WhatsApp / Gmail / Calendar): never run straight
      // away. Show the in-app confirmation card (Mochi style) and only open
      // the external app after the user clicks Confirmar.
      if (State.chatHistory.length > 60) State.chatHistory.splice(0, State.chatHistory.length - 60);
      saveChatHistory(State.chatHistory);
      State.chatAlert = null;
      const pendingId = this.actionSeq++;
      State.pendingAction = { id: pendingId, action };
      State.whatsappLookup = null;
      if (fromVoice) {
        // Keep the safety step, but allow spoken "confirmo"/"cancelar" on the
        // card (the buttons keep working too). Remember if "Conversar" was on
        // so the loop can resume once the action finishes.
        this.voiceActionWasConversation = this.voiceConversation;
        this.voiceBusy = false;
        this.voiceConversation = false;
        this.voiceConfirmId = pendingId;
        this.voiceConfirmListening = false;
        this.voiceConfirmPartial = "";
        this.voice.cancel();
      } else {
        this.voiceConfirmId = null;
        this.voiceConfirmListening = false;
        this.voiceConfirmPartial = "";
        this.voiceActionWasConversation = false;
      }
      this.syncTypingHold();
      if (State.mode === "expanded") this.setView("confirm");
      else this.expand("confirm");
      State.notify();
      // Resolve the WhatsApp contact before asking to confirm: the card first
      // finds the contact (with photo), then asks "é esse contato?".
      if (action.kind === "whatsapp" && !action.phone && action.contact) {
        void this.lookupWhatsAppContact(pendingId, action.contact);
      }
      if (fromVoice) {
        void this.beginVoiceConfirmation(pendingId);
      }
      return;
    }
    // Music from the chat or the wake word ("pula a música", "aumenta o
    // volume"): run it right away and answer in one line, no confirmation.
    const mediaCmd = detectMediaCommand(text);
    if (mediaCmd) {
      if (fromVoice) this.voiceBusy = false;
      const reply = await this.runMediaCommand(mediaCmd);
      State.chatHistory.push({ role: "assistant", text: reply });
      if (State.chatHistory.length > 60) State.chatHistory.splice(0, State.chatHistory.length - 60);
      saveChatHistory(State.chatHistory);
      State.notify();
      if (fromVoice) {
        const resume = this.voiceConversation && State.mode === "expanded" && State.view === "prompt";
        void this.speakVoiceReply(reply, resume);
      }
      return;
    }
    if (fromVoice) this.voiceBusy = true;
    const assistant = { role: "assistant", text: "" };
    State.chatHistory.push(assistant);
    if (State.chatHistory.length > 60) State.chatHistory.splice(0, State.chatHistory.length - 60);
    saveChatHistory(State.chatHistory);

    // Model choice: the free model (which also has a usage limit) handles
    // short/quick asks; harder asks rotate to a stronger model. Every model
    // with a limit — free included — is announced as an alert, never silent.
    const shot = this.screenShot;
    const pick = this.resolveModel(text, !!shot);
    let model = pick.model;
    State.chatAlert = null;
    if (model.limited || model.tier !== "free") {
      const label =
        model.tier === "paid" ? "Modelo pago" : model.tier === "free" ? "Modelo grátis com limite" : "Modelo com limite";
      const how = pick.auto ? ` (auto: ${pick.reason})` : "";
      State.chatAlert = {
        kind: "warn",
        text: `${label}: ${model.name}${how} — ${model.note}.`,
        at: Date.now(),
      };
      Sound.play("warning");
    }

    this.opencodeStreaming = true;
    this.opencodeTurn = assistant;
    this.opencodeStreamPaint = 0;
    // OpenCode is working right now: the pill and mini-bots reflect it live.
    State.runningPills.add("integration_opencode");
    State.pillState["integration_opencode"] = "working";
    State.tasks = [...State.runningPills];
    State.notify();

    try {
      const useApi = State.settings.opencodeMode === "api";
      // Voice brevity is enforced when speaking (speechText caps the spoken part);
      // never append internal instructions to the user's prompt.
      const attempt = (m: ChatModel) =>
        useApi
          ? this.streamViaOpenCodeGo(assistant, m, shot?.dataUrl ?? null)
          : this.chatViaOpenCodeDirect(text, assistant, m, shot?.path ?? null);
      let outcome = await attempt(model);
      const wasLimit = !outcome.ok && isLimitError(outcome.error);
      const wasUnavailable = !outcome.ok && isModelUnavailableError(outcome.error);
      if (wasLimit || wasUnavailable) {
        // Any exhausted/unavailable model — free tier included — goes on
        // cooldown or is swapped, and the turn retries on the next available
        // model with a visible alert. Never silent.
        const failed = model;
        const replacement = this.replacementFor(failed, outcome.error, !!shot, text);
        Sound.play("error");
        assistant.text = "";
        if (replacement) {
          const fallback = replacement.model;
          model = fallback;
          outcome = await attempt(model);
          if (outcome.ok && !useApi && isGoModel(model)) this.directGoUsable = true;
          if (outcome.ok) {
            if (wasLimit) {
              const failedLabel = failed.tier === "free" ? `${failed.name} (grátis)` : failed.name;
              State.chatAlert = {
                kind: "error",
                text: `Limite de ${failedLabel} estourado — respondi com ${fallback.name} (${tierLabel(fallback.tier, fallback.limited)}). ${failed.name} fica fora da rotação por 6h.`,
                at: Date.now(),
              };
            } else {
              State.chatAlert = {
                kind: "warn",
                text: `${failed.name} não está disponível no seu OpenCode — usei ${fallback.name} (${tierLabel(fallback.tier, fallback.limited)}).`,
                at: Date.now(),
              };
            }
          }
        } else if (wasLimit) {
          State.chatAlert = {
            kind: "error",
            text: `Limite de ${failed.name} estourado — nenhum outro modelo disponível agora (todos em cooldown por 6h).`,
            at: Date.now(),
          };
        }
      } else if (outcome.ok && !useApi && isGoModel(model)) {
        this.directGoUsable = true;
      }
      this.reportOutcome(outcome, model);
    } finally {
      this.opencodeTurn = null;
      this.opencodeStreaming = false;
      this.screenShot = null;
      State.runningPills.add("integration_opencode");
      State.pillState["integration_opencode"] = "finished";
      this.pulseHappy();
      State.tasks = [...State.runningPills];
      if (!State.activeIntegrations.includes("integration_opencode")) {
        State.activeIntegrations.push("integration_opencode");
      }
      if (assistant.role === "assistant") assistant.text = stripModelArtifacts(assistant.text);
      saveChatHistory(State.chatHistory);
      State.notify();
      input.focus();
      if (fromVoice) {
        this.voiceBusy = false;
        if (closingVoiceTurn) {
          // Thank-you / goodbye: speak the reply, then end the conversation.
          void this.speakVoiceReply(assistant.text, false, true);
        } else {
          const continueConversation =
            this.voiceConversation && State.mode === "expanded" && State.view === "prompt";
          if (!continueConversation) this.voiceConversation = false;
          // Read the answer aloud; in conversation mode, listen again afterwards.
          void this.speakVoiceReply(assistant.text, continueConversation);
        }
      }
    }
  }

  /** Run a music command and describe it in one line. */
  private async runMediaCommand(cmd: MediaIntent): Promise<string> {
    const before = Media.state;
    const run: Record<MediaIntent, () => Promise<boolean>> = {
      playPause: () => Media.control("playPause"),
      next: () => Media.control("next"),
      previous: () => Media.control("previous"),
      stop: () => Media.control("stop"),
      volumeUp: () => Media.volume("up"),
      volumeDown: () => Media.volume("down"),
      mute: () => Media.volume("mute"),
    };
    const ok = await run[cmd]();
    if (!ok) {
      const volumeCmd = cmd === "volumeUp" || cmd === "volumeDown" || cmd === "mute";
      return volumeCmd ? "Não consegui ajustar o volume agora." : "Não achei nenhum player tocando agora.";
    }
    Sound.play("blip");
    switch (cmd) {
      case "next":
        return "Pulei para a próxima.";
      case "previous":
        return "Voltei para a anterior.";
      case "stop":
        return "Parei a música.";
      case "volumeUp":
        return "Aumentei o volume.";
      case "volumeDown":
        return "Diminuí o volume.";
      case "mute":
        return before?.muted ? "Desmutei o som." : "Silenciei o som.";
      default:
        return before?.playing ? "Pausei a música." : "Toquei a música.";
    }
  }

  /** API mode: OpenAI-compatible streaming through the OpenCode Go gateway. */
  private async streamViaOpenCodeGo(
    assistant: { role: string; text: string },
    model: ChatModel,
    imageDataUrl: string | null = null,
  ): Promise<{ ok: boolean; error: string }> {
    const apiKey = await Bridge.getSecret("opencode-go-api-key");
    if (!apiKey) {
      assistant.text = "Configure a chave da API OpenCode Go em Configurações ou mude a conexão para Direto.";
      return { ok: false, error: "sem chave da API OpenCode Go" };
    }
    const baseUrl = (await Bridge.getSecret("opencode-go-base-url")) || "https://opencode.ai/inference/go/openai/v1";
    const messages: ChatMessage[] = State.chatHistory.slice(0, -1).map((m) => ({
      role: m.role as "user" | "assistant" | "system",
      content: m.role === "assistant" ? stripModelArtifacts(m.text) : m.text,
    }));
    if (imageDataUrl && messages.length > 0) {
      const last = messages.length - 1;
      if (messages[last].role === "user") {
        messages[last] = {
          role: "user",
          content: [
            { type: "text", text: String(messages[last].content) },
            { type: "image_url", image_url: { url: imageDataUrl } },
          ],
        };
      }
    }
    let lastPaint = 0;
    try {
      await streamChat({
        apiKey,
        baseUrl,
        model: model.id,
        messages,
        onDelta: (delta) => {
          assistant.text += delta;
          const now = performance.now();
          if (now - lastPaint > 80) {
            lastPaint = now;
            State.notify();
          }
        },
      });
      return { ok: true, error: "" };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      assistant.text = `[erro: ${msg.slice(0, 200)}]`;
      return { ok: false, error: msg };
    }
  }

  /** Direct mode: one turn on the local OpenCode CLI (its own login and models, no API key). */
  private async chatViaOpenCodeDirect(
    text: string,
    assistant: { role: string; text: string },
    model: ChatModel,
    imagePath: string | null = null,
  ): Promise<{ ok: boolean; error: string }> {
    try {
      if (!Bridge.available) throw new Error("disponível apenas no app instalado");
      const reply = await Bridge.opencodeChat(this.opencodeSessionId || null, text, model.id, imagePath);
      if (reply.session_id) {
        this.opencodeSessionId = reply.session_id;
        try {
          localStorage.setItem(OPENCODE_SESSION_KEY, reply.session_id);
        } catch {
          // ignore
        }
      }
      assistant.text = stripModelArtifacts(reply.text || "") || "(sem resposta)";
      return { ok: true, error: "" };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      assistant.text = `Não consegui falar com o OpenCode: ${msg.slice(0, 200)}`;
      return { ok: false, error: msg };
    }
  }

  /** Append a streamed OpenCode delta to the live turn (repaint throttled). */
  private onOpenCodeDelta(delta: string) {
    const turn = this.opencodeTurn;
    if (!turn || !this.opencodeStreaming || !delta) return;
    turn.text += delta;
    const now = performance.now();
    if (now - this.opencodeStreamPaint > 60) {
      this.opencodeStreamPaint = now;
      State.notify();
    }
  }

  /** Show what OpenCode is doing now: only the first line, next to the dots. */
  private onOpenCodeActivity(text: string) {
    const turn = this.opencodeTurn;
    if (!turn || !this.opencodeStreaming) return;
    const line = text.split("\n").map((s) => s.trim()).find(Boolean) ?? "";
    if (!line || line === turn.activity) return;
    turn.activity = line;
    State.notify();
  }

  /** Run a chat integration action (WhatsApp / Gmail / Calendar) and describe what happened. */
  private async runChatAction(action: ChatAction): Promise<string> {
    try {
      if (action.kind === "whatsapp") {
        const target = action.phone
          ? ` para ${formatPhoneDigits(action.phone)}`
          : action.contact
            ? ` para ${action.contact}`
            : "";
        const canSendDirect = Boolean(action.message.trim() && (action.phone || action.contact));
        if (canSendDirect) {
          // A mensagem sai pelo próprio WhatsApp, em segundo plano — sem abrir
          // janela, sem tirar o foco e sem mexer no mouse/teclado.
          const picked = State.whatsappLookup?.selected;
          let res: Awaited<ReturnType<typeof Bridge.whatsappSendDirect>> | null = null;
          let directErr = "";
          for (let attempt = 0; attempt < 2 && !res; attempt++) {
            try {
              res = await Bridge.whatsappSendDirect(
                action.message,
                action.phone || undefined,
                action.contact || undefined,
                picked?.chatId || undefined,
              );
            } catch (err) {
              directErr = err instanceof Error ? err.message : String(err);
              // Only retry failures that clearly happened before anything was sent.
              const preSend =
                /ponte de envio|Não consegui falar com o WhatsApp|ainda está carregando|sem conexão com a internet/i.test(
                  directErr,
                );
              if (attempt === 0 && preSend) {
                await new Promise((resolve) => window.setTimeout(resolve, 1200));
                continue;
              }
              break;
            }
          }
          if (!res) {
            // WhatsApp closed, still loading or contact gone: open WhatsApp with
            // the message ready instead of dead-ending in a "não consegui" reply.
            const canFallback =
              /ponte de envio|Não consegui falar com o WhatsApp|ainda está carregando|sem conexão com a internet|Não achei o contato|Não achei uma conversa|Mais de um contato|conversa escolhida não está mais disponível/i.test(
                directErr,
              );
            if (canFallback) {
              const mode = await Bridge.quickWhatsApp(action.message, action.phone || undefined);
              Sound.play("warning");
              State.chatAlert = {
                kind: "warn",
                text:
                  mode === "app"
                    ? "Não consegui enviar em segundo plano — abri o WhatsApp com a mensagem pronta. Escolha o contato e toque em enviar."
                    : "Não consegui enviar em segundo plano — abri o wa.me no navegador com a mensagem pronta.",
                at: Date.now(),
              };
              return mode === "app"
                ? `Não consegui enviar em segundo plano (${directErr.slice(0, 120)}). Abri o WhatsApp com a mensagem pronta — escolha o contato e toque em enviar.`
                : `Não consegui enviar em segundo plano (${directErr.slice(0, 120)}). Abri o wa.me no navegador com a mensagem pronta.`;
            }
            throw new Error(directErr || "O WhatsApp não confirmou o envio.");
          }
          const who =
            res.recipient || (action.phone ? formatPhoneDigits(action.phone) : action.contact || "o contato");
          const pendingNote = res.ack != null && res.ack >= 1 ? "" : " (entrega ainda pendente)";
          Sound.play("send");
          this.okAlert(`Mensagem enviada para ${who} no WhatsApp, em segundo plano.${pendingNote}`);
          return `Enviei "${action.message}" para ${who} no WhatsApp, em segundo plano.${pendingNote}`;
        }
        const how = action.message
          ? action.phone
            ? "com a mensagem pronta — falta só tocar em enviar no app."
            : "com a mensagem pronta — escolha o contato e toque em enviar."
          : action.phone
            ? "com a conversa aberta — escreva e toque em enviar."
            : "para você escolher o contato, escrever e enviar.";
        const mode = await Bridge.quickWhatsApp(action.message, action.phone || undefined);
        if (mode === "app") {
          Sound.play("send");
          State.chatAlert = {
            kind: "warn",
            text: action.message
              ? "WhatsApp aberto com a mensagem pronta — toque em enviar no aplicativo."
              : "WhatsApp aberto — nada foi enviado ainda.",
            at: Date.now(),
          };
          return `Abri o WhatsApp${target} ${how}`;
        }
        Sound.play("warning");
        State.chatAlert = {
          kind: "warn",
          text: "WhatsApp não encontrado neste PC — abri o wa.me no navegador.",
          at: Date.now(),
        };
        return `WhatsApp não encontrado — abri o wa.me no navegador${target} ${how}`;
      }
      if (action.kind === "email") {
        await Bridge.quickOpen(gmailComposeUrl(action));
        Sound.play("send");
        State.chatAlert = {
          kind: "warn",
          text: "E-mail pré-preenchido no Gmail — nada foi enviado ainda; confirme no navegador.",
          at: Date.now(),
        };
        const subject = action.subject ? ` (assunto: ${action.subject})` : "";
        return `Abri o Gmail com o e-mail para ${action.to}${subject} — revise e clique em enviar.`;
      }
      let calRes: { saved: boolean; detail: string } | null = null;
      try {
        calRes = await Bridge.calendarCreate(calendarTemplateUrl(action), action.title);
      } catch (err) {
        calRes = { saved: false, detail: err instanceof Error ? err.message : String(err) };
      }
      if (calRes.saved) {
        Sound.play("send");
        this.okAlert(`Evento "${action.title}" salvo no Google Calendar para ${action.whenLabel}.`);
        return `Pronto! Salvei o evento "${action.title}" no Google Calendar para ${action.whenLabel}.`;
      }
      Sound.play("warning");
      State.chatAlert = {
        kind: "warn",
        text: `${calRes.detail} Confira a página do evento no navegador e clique em Salvar.`,
        at: Date.now(),
      };
      return `Não consegui salvar o evento "${action.title}" sozinho: ${calRes.detail} Se a página abriu, confira e clique em Salvar.`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      Sound.play("error");
      State.chatAlert = { kind: "error", text: `Falha na ação de ${action.kind}: ${msg}`, at: Date.now() };
      return `Não consegui executar a ação: ${msg}`;
    }
  }

  private buildWhatsNew(): ViewHost {
    return buildWhatsNewView({ collapse: () => this.collapse() });
  }

  private buildGithub(): ViewHost {
    return buildGithubView({ collapse: () => this.collapse() });
  }

  /** Clima: condições de agora, próximas horas e a semana. */
  private buildWeather(): ViewHost {
    return buildWeatherView({ collapse: () => this.collapse() });
  }

  /** Keeps the tab icon and temperature in sync with the cached report. */
  private paintWeatherTab() {
    const report = State.weather;
    const look = weatherLook(report?.now.code ?? 3, report?.now.isDay ?? true);
    const unit = State.settings.weatherUnit === "f" ? "f" : "c";
    this.weatherIconSlot.replaceChildren(icon(WEATHER_ICONS[report ? look.key : "cloud"], 15, 2));
    this.weatherTempSlot.textContent = report ? formatTemp(report.now.temperature, unit) : "";
    this.weatherBtn.title = report ? `Clima em ${report.place.name}: ${look.label}` : "Clima — escolha uma cidade";
  }

  /** Refreshes the forecast every 15 minutes, and once at boot. */
  private async refreshWeather() {
    if (State.weather && !isStale(State.weather)) return;
    let place = null;
    try {
      place = State.settings.weatherPlace ? JSON.parse(State.settings.weatherPlace) : null;
    } catch {
      place = null;
    }
    if (!place) return;
    const report = await Bridge.weatherReport(place);
    if (!report) return;
    State.weather = report;
    this.paintWeatherTab();
    State.notify();
  }

  /** The full player: cover, track, progress (click to seek), controls, volume. */
  private buildMusic(): ViewHost {
    return buildMusicView({ collapse: () => this.collapse() });
  }

  /** OpenCode Go: 5-hour, weekly and monthly limits + 7-day consumption. */
  private buildOpencodeGo(): ViewHost {
    const self = this;
    return buildOpencodeGoView({
      loadOpencodeGo: (force) => void this.loadOpencodeGo(force),
      openGoConsole: () => void this.openGoConsole(),
      showSettings: () => this.showSettings(),
      get usage() { return self.goUsage; },
      get loading() { return self.goLoading; },
      get refreshError() { return self.goRefreshError; },
    });
  }

  private buildPlan(): ViewHost {
    const who = h("div", { class: "who" });
    const title = h("div", { class: "title" }, "");
    const planText = h("div", { class: "plan-text" });
    const scroll = h("div", { class: "plan-scroll" }, planText);
    const deny = h("button", { class: "btn secondary", onclick: () => this.decidePlan("deny") }, h("span", null, "Negar"));
    const allow = h(
      "button",
      { class: "btn primary", onclick: () => this.decidePlan("allow") },
      h("span", null, "Aprovar plano"),
    );
    const body = h(
      "div",
      { class: "stack plan-stack" },
      who,
      title,
      scroll,
      h("div", { class: "actions" }, deny, allow),
    );
    const card = h("div", { class: "card" }, body);
    const el = h("div", { class: "view plan" }, card);
    let renderedId = "";
    const sync = () => {
      const plan = State.pendingPlan;
      if ((plan?.id ?? "") === renderedId) return;
      renderedId = plan?.id ?? "";
      who.replaceChildren();
      if (!plan) return;
      const dot = h("span", { class: "dot" });
      dot.style.width = "8px";
      dot.style.height = "8px";
      dot.style.background = "#60a5fa";
      who.append(dot, h("span", { class: "n" }, plan.pillId), h("span", null, `quer aprovar um plano · ${plan.projectName}`));
      title.textContent = plan.title;
      planText.textContent = plan.plan;
      scroll.scrollTop = 0;
    };
    return { el, sync };
  }

  private buildRecap(): ViewHost {
    return buildRecapView({ collapse: () => this.collapse() });
  }

  private buildUpdate(): ViewHost {
    const self = this;
    return buildUpdateView({
      updateAction: () => void this.updateAction(),
      collapse: () => this.collapse(),
      get status() { return self.updateStatus; },
    });
  }

  private buildQuick(): ViewHost {
    const title = h("div", { class: "title" }, "Ações rápidas");
    const status = h("div", { class: "quick-status" }, "");
    const composer = h("input", {
      class: "quick-input",
      type: "text",
      placeholder: "Caminho, site ou app… ex.: youtube.com",
      spellcheck: "false",
    }) as HTMLInputElement;

    const run = (fn: () => Promise<void>, okText = "Abrindo…") => {
      status.textContent = "";
      void (async () => {
        try {
          await fn();
          status.textContent = okText;
        } catch (err) {
          status.textContent = this.quickError(err);
        }
      })();
    };

    const openFolder = (pick: (d: QuickDirs) => string, label: string) => {
      run(async () => {
        await this.loadQuickDirs();
        const target = this.quickDirs ? pick(this.quickDirs) : "";
        if (!target) throw new Error(`Pasta ${label} não encontrada.`);
        await Bridge.quickOpen(target);
      });
    };

    const item = (label: string, onclick: () => void) =>
      h("button", { class: "quick-item", title: label, onclick }, h("span", null, label));

    const grid = h(
      "div",
      { class: "quick-grid" },
      item("Downloads", () => openFolder((d) => d.downloads, "Downloads")),
      item("Documentos", () => openFolder((d) => d.documents, "Documentos")),
      item("Desktop", () => openFolder((d) => d.desktop, "Desktop")),
      item("Meu PC", () => openFolder((d) => d.home, "pessoal")),
      item("Calculadora", () => run(() => Bridge.quickOpen("calc.exe"))),
      item("Notepad", () => run(() => Bridge.quickOpen("notepad.exe"))),
      item("WhatsApp", () => {
        status.textContent = "";
        const msg = composer.value.trim();
        void (async () => {
          try {
            const mode = await Bridge.quickWhatsApp(msg);
            status.textContent =
              mode === "browser"
                ? "WhatsApp não encontrado — abrindo no navegador…"
                : "Abrindo WhatsApp…";
          } catch (err) {
            status.textContent = this.quickError(err);
          }
        })();
      }),
      item("E-mail", () => run(() => Bridge.quickOpen("mailto:"))),
    );

    const openComposer = () => {
      const target = normalizeQuickTarget(composer.value);
      if (!target) {
        status.textContent = "Digite um caminho, site ou app.";
        composer.focus();
        return;
      }
      run(async () => {
        await Bridge.quickOpen(target);
        composer.select();
      });
    };

    const openBtn = h("button", { class: "btn primary", onclick: openComposer }, h("span", null, "Abrir"));
    const pasteBtn = h(
      "button",
      {
        class: "btn secondary",
        onclick: () => {
          status.textContent = "";
          void (async () => {
            try {
              const text = (await Bridge.quickClipboard()).trim();
              const oneLine = text.replace(/\s*\r?\n\s*/g, " ");
              composer.value = oneLine;
              if (isOpenableTarget(oneLine)) {
                status.textContent = "Abrindo…";
                await Bridge.quickOpen(normalizeQuickTarget(oneLine));
              } else {
                status.textContent = "Colado — confira e clique em Abrir.";
                composer.focus();
                composer.select();
              }
            } catch (err) {
              status.textContent = this.quickError(err);
            }
          })();
        },
      },
      h("span", null, "Colar"),
    );
    composer.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        openComposer();
      }
    });
    const composerRow = h("div", { class: "quick-composer" }, composer, openBtn, pasteBtn);
    const close = h("button", { class: "btn secondary", onclick: () => this.collapse() }, h("span", null, "Fechar"));

    const body = h(
      "div",
      { class: "stack quick-stack" },
      title,
      grid,
      composerRow,
      status,
      h("div", { class: "actions" }, close),
    );
    const card = h("div", { class: "card" }, body);
    const el = h("div", { class: "view quick" }, card);
    return { el, sync() {} };
  }

  /**
   * In-app confirmation for chat integration actions (WhatsApp message, Gmail
   * compose, Calendar event). Full app/Mochi styling: glowing eyes on the left,
   * dark glass card with the kind's wash, details preview and Confirmar /
   * Cancelar pill buttons. Nothing external opens until Confirmar.
   */
  private buildConfirm(): ViewHost {
    const dot = h("span", { class: "dot" });
    const whoKind = h("span", { class: "confirm-who" }, "pede sua confirmação");
    const who = h("div", { class: "who" }, dot, h("span", { class: "n" }, "Dump"), whoKind);
    const title = h("div", { class: "title" }, "");
    const rows = h("div", { class: "confirm-rows" });
    const note = h("div", { class: "confirm-note" }, "");
    const voiceHint = h("div", { class: "confirm-voice" }, "");
    const cancel = h(
      "button",
      { class: "btn secondary", onclick: () => this.cancelPendingAction() },
      h("span", null, "Cancelar"),
    );
    const okLabel = h("span", null, "Confirmar");
    const ok = h("button", { class: "btn primary", onclick: () => void this.confirmPendingAction() }, okLabel);
    const body = h(
      "div",
      { class: "stack confirm-stack" },
      who,
      title,
      rows,
      note,
      voiceHint,
      h("div", { class: "actions" }, cancel, ok),
    );
    const card = h("div", { class: "card" }, body);
    const el = h("div", { class: "view confirm" }, card);

    const row = (label: string, value: string) =>
      h(
        "div",
        { class: "confirm-row" },
        h("span", { class: "confirm-k" }, label),
        h("span", { class: "confirm-v" }, value),
      );
    const msgRow = (label: string, value: string, muted = false) =>
      h(
        "div",
        { class: "confirm-row confirm-row-msg" },
        h("span", { class: "confirm-k" }, label),
        h("div", { class: `confirm-msg${muted ? " muted" : ""}` }, value),
      );
    const quote = (s: string) => `“${s}”`;
    const avatar = (c: WaContactCandidate) => {
      if (c.avatar) return h("img", { class: "wa-avatar", src: c.avatar, alt: "" }) as HTMLImageElement;
      const initial = (c.name || "?").replace(/^@+/, "").trim().charAt(0).toUpperCase() || "?";
      return h("span", { class: "wa-avatar wa-avatar-fallback" }, initial);
    };
    const contactMeta = (c: WaContactCandidate) => {
      const parts: string[] = [];
      if (c.subtitle) parts.push(c.subtitle);
      if (c.phone) parts.push(formatPhoneDigits(c.phone));
      return parts.join(" · ");
    };
    const contactRow = (label: string, c: WaContactCandidate) => {
      const meta = contactMeta(c);
      return h(
        "div",
        { class: "confirm-row confirm-row-contact" },
        h("span", { class: "confirm-k" }, label),
        h(
          "div",
          { class: "wa-contact" },
          avatar(c),
          h(
            "div",
            { class: "wa-contact-text" },
            h("span", { class: "wa-contact-name" }, c.name),
            meta ? h("span", { class: "wa-contact-meta" }, meta) : "",
          ),
        ),
      );
    };
    const candidateButton = (c: WaContactCandidate) => {
      const meta = contactMeta(c);
      return h(
        "button",
        { class: "wa-cand", type: "button", onclick: () => this.pickWhatsAppCandidate(c.chatId) },
        avatar(c),
        h(
          "span",
          { class: "wa-contact-text" },
          h("span", { class: "wa-contact-name" }, c.name),
          meta ? h("span", { class: "wa-contact-meta" }, meta) : "",
        ),
      );
    };

    let renderedKey = "";
    const sync = () => {
      const p = State.pendingAction;
      const busy = this.actionBusy || this.opencodeStreaming;
      const lk =
        p &&
        p.action.kind === "whatsapp" &&
        !p.action.phone &&
        State.whatsappLookup &&
        State.whatsappLookup.actionId === p.id
          ? State.whatsappLookup
          : null;
      const key = p
        ? `${p.id}|${lk ? lk.status : "none"}|${lk ? lk.candidates.length : 0}|${lk?.selected?.chatId || ""}|${lk?.error || ""}|${p.action.kind}`
        : "none";
      if (key !== renderedKey) {
        renderedKey = key;
        rows.replaceChildren();
        dot.style.width = "8px";
        dot.style.height = "8px";
        rows.style.display = p ? "" : "none";
        title.style.display = p ? "" : "none";
        note.style.display = p ? "" : "none";
        rows.classList.remove("picking");
        if (p) {
          const a = p.action;
          if (a.kind === "whatsapp") {
            dot.style.background = "#22c55e";
            whoKind.textContent = "pede sua confirmação · WhatsApp";
            const query = a.contact || "";
            const selected = lk?.selected || null;
            if (lk && lk.status === "searching") {
              title.textContent = "Procurando contato no WhatsApp…";
              rows.append(row("Contato", query), a.message ? msgRow("Mensagem", quote(a.message)) : "");
              note.textContent =
                "Só um instante — procurando o contato no WhatsApp antes de pedir sua confirmação.";
            } else if (lk && lk.status === "error") {
              title.textContent = "Não consegui procurar o contato";
              rows.append(row("Contato", query), a.message ? msgRow("Mensagem", quote(a.message)) : "");
              note.textContent = `${lk.error} Nada foi enviado.`;
            } else if (lk && lk.status === "done" && lk.candidates.length === 0) {
              title.textContent = "Contato não encontrado";
              rows.append(row("Contato", query));
              note.textContent = `Não achei nenhum contato com “${query}” no WhatsApp. Nada foi enviado — confira o nome ou tente pelo número.`;
            } else if (lk && lk.status === "done" && lk.candidates.length > 1 && !selected) {
              title.textContent = "Qual desses é o contato?";
              whoKind.textContent = `encontrou ${lk.candidates.length} contatos · WhatsApp`;
              rows.classList.add("picking");
              for (const c of lk.candidates) rows.append(candidateButton(c));
              note.textContent = `Escolha o contato certo para “${query}”. Nada foi enviado ainda.`;
            } else if (lk && lk.status === "done" && selected) {
              title.textContent = "Enviar mensagem no WhatsApp?";
              rows.append(contactRow("Para", selected));
              rows.append(
                a.message
                  ? msgRow("Mensagem", quote(a.message))
                  : msgRow("Mensagem", "Sem texto — o WhatsApp abre para você escrever.", true),
              );
              note.textContent = a.message.trim()
                ? "Confirme que é esse contato. Nada foi enviado ainda: ao confirmar, o Dump envia direto pelo WhatsApp, em segundo plano — sem abrir nem tirar o foco do que você está fazendo."
                : "Confirme que é esse contato. Nada foi enviado ainda: ao confirmar, o WhatsApp abre essa conversa para você escrever e enviar.";
            } else {
              // Phone number (or a bare contact without WhatsApp resolution): old flow.
              const to = a.phone ? formatPhoneDigits(a.phone) : query;
              title.textContent = "Enviar mensagem no WhatsApp?";
              rows.append(row("Para", to || "Contato a escolher"));
              rows.append(
                a.message
                  ? msgRow("Mensagem", quote(a.message))
                  : msgRow("Mensagem", "Sem texto — o WhatsApp abre para você escrever.", true),
              );
              const direct = Boolean(a.message.trim() && (a.phone || a.contact));
              note.textContent = direct
                ? "Nada foi enviado ainda. Ao confirmar, o Dump envia essa mensagem direto pelo WhatsApp, em segundo plano — sem abrir nem tirar o foco do que você está fazendo."
                : a.message
                  ? "Nada foi enviado ainda. Ao confirmar, o WhatsApp abre com a mensagem pronta para você escolher o contato e tocar em enviar."
                  : a.phone
                    ? "Nada foi enviado ainda. Ao confirmar, o WhatsApp abre essa conversa para você escrever e enviar."
                    : "Nada foi enviado ainda. Ao confirmar, o WhatsApp abre para você escolher o contato, escrever e enviar.";
            }
          } else if (a.kind === "email") {
            dot.style.background = "#f5a524";
            title.textContent = "Enviar e-mail pelo Gmail?";
            whoKind.textContent = "pede sua confirmação · Gmail";
            rows.append(row("Para", a.to), row("Assunto", a.subject || "(sem assunto)"));
            rows.append(
              a.body ? msgRow("Mensagem", quote(a.body)) : msgRow("Mensagem", "Sem corpo — você escreve no Gmail.", true),
            );
            note.textContent =
              "Nada foi enviado ainda. Ao confirmar, o Gmail abre com o e-mail preenchido para você revisar e clicar em Enviar.";
          } else {
            dot.style.background = "#60a5fa";
            title.textContent = "Criar evento no Google Calendar?";
            whoKind.textContent = "pede sua confirmação · Calendar";
            rows.append(row("Evento", a.title), row("Quando", a.whenLabel));
            if (a.details) rows.append(msgRow("Detalhes", quote(a.details)));
            note.textContent =
              "Nada foi agendado ainda. Ao confirmar, o Dump abre o Google Calendar com o evento preenchido e clica em Salvar para você.";
          }
        }
      }
      // Confirmar only unlocks once the WhatsApp contact is resolved and picked.
      let canConfirm = !!p;
      let label = "Confirmar";
      if (p && p.action.kind === "whatsapp" && !p.action.phone && p.action.contact) {
        const l = State.whatsappLookup && State.whatsappLookup.actionId === p.id ? State.whatsappLookup : null;
        if (l) {
          if (l.status === "searching") {
            canConfirm = false;
            label = "Procurando…";
          } else if (l.status === "error") {
            canConfirm = false;
            label = "Indisponível";
          } else if (l.candidates.length === 0) {
            canConfirm = false;
            label = "Sem contato";
          } else if (l.candidates.length > 1 && !l.selected) {
            canConfirm = false;
            label = "Escolha o contato";
          }
        }
      }
      ok.disabled = busy || !canConfirm;
      cancel.disabled = busy || !p;
      const directWhats =
        !!p && p.action.kind === "whatsapp" && Boolean(p.action.message.trim() && (p.action.phone || p.action.contact));
      okLabel.textContent = busy
        ? directWhats
          ? "Enviando…"
          : p?.action.kind === "calendar"
            ? "Salvando…"
            : "Abrindo…"
        : label;

      // Spoken confirmation hint: only for actions that came from voice.
      const awaitingVoice = !!p && this.voiceConfirmId === p.id;
      voiceHint.style.display = awaitingVoice ? "" : "none";
      if (awaitingVoice) {
        if (!recognitionAvailable()) {
          voiceHint.textContent = "Confirme na tela: Confirmar ou Cancelar.";
        } else if (this.voice.phase === "speaking") {
          voiceHint.textContent = "Falando…";
        } else if (this.voiceConfirmListening) {
          voiceHint.textContent = this.voiceConfirmPartial
            ? `Ouvindo: “${this.voiceConfirmPartial}”`
            : "Ouvindo… diga “confirmo” para enviar ou “cancelar”.";
        } else {
          voiceHint.textContent = "Diga “confirmo” para enviar ou “cancelar”.";
        }
      }
    };
    return { el, sync };
  }

  private buildApproval(): ViewHost {
    const who = h("div", { class: "who" });
    const title = h("div", { class: "title" }, "");
    const detail = h("div", { class: "sub" }, "");
    const deny = h("button", { class: "btn secondary", onclick: () => this.decideApproval("deny") }, h("span", null, "Negar"));
    const allow = h("button", { class: "btn primary", onclick: () => this.decideApproval("allow") }, h("span", null, "Permitir"));
    const always = h("button", { class: "btn secondary", onclick: () => this.decideApproval("always") }, h("span", null, "Sempre"));
    const body = h("div", { class: "stack approval-stack" }, who, title, detail, h("div", { class: "actions" }, deny, allow, always));
    const card = h("div", { class: "card" }, body);
    const el = h("div", { class: "view approval" }, card);
    const sync = () => {
      const a = State.pendingApproval;
      who.replaceChildren();
      if (!a) return;
      const dot = h("span", { class: "dot" });
      dot.style.width = "8px";
      dot.style.height = "8px";
      dot.style.background = "#f5a524";
      who.append(dot, h("span", { class: "n" }, a.pillId), h("span", null, "pede permissão"));
      title.textContent = a.tool;
      detail.textContent = a.command;
    };
    return { el, sync };
  }

  private buildQuestion(): ViewHost {
    const who = h("div", { class: "who" });
    const title = h("div", { class: "title" }, "");
    const qtext = h("div", { class: "sub" }, "");
    const optionsEl = h("div", { class: "actions options" });
    const terminal = h("button", { class: "btn secondary", onclick: () => this.replyInTerminal() }, h("span", null, "Responder no terminal"));
    const body = h("div", { class: "stack question-stack" }, who, title, qtext, optionsEl, h("div", { class: "actions" }, terminal));
    const card = h("div", { class: "card" }, body);
    const el = h("div", { class: "view question" }, card);
    const sync = () => {
      const q = State.pendingQuestion;
      who.replaceChildren();
      optionsEl.replaceChildren();
      if (!q) return;
      const dot = h("span", { class: "dot" });
      dot.style.width = "8px";
      dot.style.height = "8px";
      dot.style.background = "#22d3ee";
      who.append(dot, h("span", { class: "n" }, q.pillId), h("span", null, "pergunta"));
      title.textContent = q.header || "Pergunta";
      qtext.textContent = q.question;
      for (const opt of q.options) {
        optionsEl.append(
          h("button", { class: "btn secondary", onclick: () => this.answerQuestion(q.id, opt.label) }, h("span", null, opt.label)),
        );
      }
    };
    return { el, sync };
  }

  private buildSettings(): ViewHost {
    return buildSettingsView({ voice: this.voice, syncWakeWord: () => this.syncWakeWord(), fsm: this.fsm });
  }

  // ── Geometry / window ───────────────────────────────────────────────────────

  private targetSize(): { w: number; h: number; r: number } {
    const { w, h: baseH } = islandSize(State.mode, State.view);
    let h = baseH;
    // Picking between several WhatsApp contacts needs a few more pixels for the
    // list (still inside the 320px panel); back to the normal height once picked.
    if (State.mode === "expanded" && State.view === "confirm") {
      const lk = State.whatsappLookup;
      const p = State.pendingAction;
      if (lk && p && lk.actionId === p.id && lk.status === "done" && lk.candidates.length > 1 && !lk.selected) {
        h = 314;
      }
    }
    const r = State.mode === "expanded" ? EXPANDED_CORNER : ROUNDED_CORNER;
    return { w, h, r };
  }

  private animateGeometry(shrinking: boolean) {
    const { w, h, r } = this.targetSize();
    if (shrinking) {
      this.width.curveTowards(w);
      this.height.curveTowards(h);
      this.radius.curveTowards(r);
    } else {
      this.width.springTo(w);
      this.height.springTo(h);
      this.radius.springTo(r);
    }
    this.ensureRunning();
  }

  private applyGeometry() {
    const w = this.width.value;
    const hh = this.height.value;
    const r = this.radius.value;
    this.islandEl.style.width = `${w}px`;
    this.islandEl.style.height = `${hh}px`;
    this.islandEl.style.borderRadius = `0 0 ${r}px ${r}px`;

    // Compact island: 2x2 mini-bot grid left of the talk button, and the
    // talk button itself right where the old status dot used to sit.
    this.miniGrid.style.left = `${w - 176}px`;
    this.miniGrid.style.top = `${hh / 2 - 14.5}px`;

    // Hit rect in panel (720-wide) coordinates. Rust ignores it while folded.
    // While the environment arrows are visible, include the side gutters so
    // their clicks land and hovering them keeps the island open. While
    // expanded, reach a little below the box so the drag handle pill hanging
    // there is clickable and hoverable too.
    const baseX = (PANEL_W - w) / 2;
    const envNav = State.mode === "expanded" && environmentIndex(State.view) >= 0;
    const gutter = envNav ? 40 : 0;
    const rect = {
      x: Math.max(0, baseX - gutter),
      y: 0,
      w: Math.min(PANEL_W, w + gutter * 2),
      h: hh + (State.mode === "expanded" ? DRAG_HANDLE_ZONE : 0),
    };
    const p = this.pushedRect;
    if (Math.abs(p.x - rect.x) > 0.5 || Math.abs(p.w - rect.w) > 0.5 || Math.abs(p.h - rect.h) > 0.5) {
      this.pushedRect = rect;
      void Bridge.setIslandRect(rect.x, rect.y, rect.w, rect.h);
    }
  }

  /**
   * Folded (hidden) the native window shrinks to the tiny wake strip once the
   * retract animation is over; going back out unfolds it before the island grows.
   */
  private updateWindowCollapsed() {
    if (this.collapseTimer != null) {
      window.clearTimeout(this.collapseTimer);
      this.collapseTimer = null;
    }
    if (State.mode === "hidden") {
      this.collapseTimer = window.setTimeout(() => {
        this.collapseTimer = null;
        if (State.mode !== "hidden") return;
        this.collapsed = true;
        void Bridge.setCollapsed(true, WAKE_STRIP_W, WAKE_STRIP_H);
      }, COLLAPSE_DELAY_MS);
    } else if (this.collapsed) {
      this.collapsed = false;
      void Bridge.setCollapsed(false);
    }
  }

  // ── Input ───────────────────────────────────────────────────────────────────

  private wireInput() {
    // If the browser blocked microphone start until a gesture, retry the wake word then.
    window.addEventListener("pointerdown", () => this.wake?.retryFromGesture(), true);
    window.addEventListener("keydown", () => this.wake?.retryFromGesture(), true);
    // Compact island click opens the view; clicks inside the open island count as interaction.
    this.islandEl.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      Sound.resume();
      State.lastActivity = performance.now();
      this.fsm.userInteracted();
      // Expanded: only the handle hanging below the box drags. Compact: the whole pill.
      const target = e.target as Element | null;
      const onHandle = (State.mode !== "expanded" || !!target?.closest?.("[data-island-drag]")) && State.mode !== "hidden";
      if (onHandle && Bridge.available) {
        e.preventDefault();
        this.goo.anchor(e.clientX, e.clientY);
        this.goo.press();
        if (State.mode !== "expanded") this.compactPress = { x: e.clientX, y: e.clientY, moved: false };
        void Bridge.islandDragBegin();
      }
      // A press on Mochi may become a drag out to the desktop.
      if (State.mode === "expanded" && this.isBotHit(e.clientX, e.clientY)) {
        this.botPress = { x: e.clientX, y: e.clientY };
      }
      // Compact click expands on release in the app (so a drag doesn't open it);
      // plain browser previews keep the instant press behaviour.
      if (State.mode !== "expanded" && !Bridge.available) this.fsm.click();
    });

    // Dragging Mochi out of the island puts him on the desktop.
    window.addEventListener("mousemove", (e) => {
      if (this.compactPress) {
        const cp = this.compactPress;
        if (Math.hypot(e.clientX - cp.x, e.clientY - cp.y) > 3) cp.moved = true;
      }
      if (this.desktop.carrying) {
        this.desktop.carry(e.clientX, e.clientY);
        return;
      }
      const press = this.botPress;
      if (!press) return;
      if (!(e.buttons & 1)) {
        this.botPress = null;
        return;
      }
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 3) return;
      this.botPress = null;
      if (!this.desktop.canPickUp()) return;
      this.desktop.pickUp(press.x, press.y);
    });
    window.addEventListener("mouseup", () => {
      this.goo.release();
      const cp = this.compactPress;
      this.compactPress = null;
      if (cp && !cp.moved && State.mode !== "expanded" && this.dragPhase !== "dragging") {
        this.fsm.click();
      }
      this.botPress = null;
      if (this.desktop.carrying) {
        // Best-effort: end carry at last cursor.
        this.desktop.carryEnd(State.lastCursor.x, State.lastCursor.y);
      }
    });

    // Double-click: Mochi on the desktop goes home; the drag handle recentres the island.
    this.islandEl.addEventListener("dblclick", (e) => {
      if (this.isBotHit(e.clientX, e.clientY) && State.mochiOnDesktop) {
        void this.desktop.flyHome(true);
        return;
      }
      const target = e.target as Element | null;
      if (Bridge.available && State.mode === "expanded" && target?.closest?.("[data-island-drag]")) {
        void Bridge.islandCenter();
        Sound.play("blip");
      }
    });

    // Escape folds the open island (a waiting card will pin it later) —
    // unless voice is active, in which case it just stops listening/speaking.
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && State.mode === "expanded") {
        if (this.voiceConversation || this.voice.phase !== "idle") {
          this.stopVoice();
          return;
        }
        if (State.pendingApproval || State.pendingPlan || State.pendingQuestion) this.foldApproval();
        else this.collapse();
      }
      // ←/→ page through the environments while the side arrows are visible.
      if (
        (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
        State.mode === "expanded" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        environmentIndex(State.view) >= 0
      ) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName ?? "";
        const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!target?.isContentEditable;
        if (!typing) {
          e.preventDefault();
          this.stepEnvironment(e.key === "ArrowLeft" ? -1 : 1);
        }
      }
      if (e.ctrlKey && e.shiftKey && (e.key === "D" || e.key === "d")) {
        e.preventDefault();
        void Bridge.demoAddTask("Claude");
      }
      if (e.ctrlKey && e.shiftKey && (e.key === "X" || e.key === "x")) {
        e.preventDefault();
        void Bridge.demoClearTasks();
      }
    });

    // The wake strip is the whole page while the window is folded to 240x6.
    this.wakeStrip.addEventListener("mouseenter", () => this.wakeFromClosed());

    if (Bridge.available) {
      void Bridge.onCursor((e) => this.onCursor(e.x, e.y, e.inside));
      void Bridge.onWake(() => this.onWake());
    } else {
      // Plain-browser dev (vite without Tauri): drive hover from DOM events.
      window.addEventListener("mousemove", (e) => {
        const off = (window.innerWidth - PANEL_W) / 2;
        State.lastCursor = { x: e.clientX - off, y: e.clientY };
      });
      this.islandEl.addEventListener("mouseenter", () => {
        if (!this.cursorInside) this.onCursor(State.lastCursor.x, State.lastCursor.y, true);
      });
      this.islandEl.addEventListener("mouseleave", () => this.onCursor(-10_000, -10_000, false));
    }
  }

  private wireDragDrop() {
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;

    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      State.fileDragOver = true;
      if (State.mode === "hidden") this.fsm.reveal();
      this.ensureRunning();
      State.notify();
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      if (!State.fileDragOver) {
        State.fileDragOver = true;
        if (State.mode === "hidden") this.fsm.reveal();
      }
      this.ensureRunning();
      State.notify();
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (this.dragLeaveTimer != null) window.clearTimeout(this.dragLeaveTimer);
      this.dragLeaveTimer = window.setTimeout(() => {
        this.dragLeaveTimer = null;
        if (State.fileDragOver) {
          State.fileDragOver = false;
          State.notify();
        }
      }, 800);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      if (this.dragLeaveTimer != null) {
        window.clearTimeout(this.dragLeaveTimer);
        this.dragLeaveTimer = null;
      }
      State.fileDragOver = false;
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) {
        State.notify();
        return;
      }
      const paths: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i] as File & { path?: string };
        paths.push(f.path || f.name);
      }
      this.swallowPaths(paths);
    };

    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);

    if (Bridge.available) {
      void Bridge.onFileDrop((paths) => {
        if (!paths || paths.length === 0) return;
        State.fileDragOver = false;
        this.swallowPaths(paths);
      });
    }
  }

  private swallowPaths(paths: string[]) {
    if (!paths || paths.length === 0) return;
    State.droppedFiles = paths;
    const primary = paths[0];
    const name = primary.split(/[\\/]/).pop() || "file";
    State.droppedFile = { name, path: primary };
    State.promptContext = { kind: "file", name, path: primary };
    State.chatHistory = [];
    State.uploadProgress = 0;
    this.uploadTens = 0;
    this.uploadDone = false;
    if (this.uploadFinishTimer != null) {
      window.clearTimeout(this.uploadFinishTimer);
      this.uploadFinishTimer = null;
    }
    State.uploadStartTime = performance.now();
    State.uploadDuration = 1200 + Math.random() * 900;
    this.gulpUntil = performance.now() + 330;
    this.setView("uploading");
    this.ensureRunning();

    void Bridge.ingestFile(primary)
      .then((file) => {
        if (!file || State.droppedFile?.path !== primary) return;
        State.droppedFile = { name: file.name, path: file.path };
        State.promptContext = { kind: "file", name: file.name, path: file.path };
        State.notify();
      })
      .catch((err) => {
        console.error("ingest failed", err);
      });
  }

  private stepSequence() {
    const since = performance.now() - State.uploadStartTime;
    const dur = State.uploadDuration;
    const PRE_PROGRESS = 500;
    const p = Math.max(0, Math.min(1, (since - PRE_PROGRESS) / dur));
    State.uploadProgress = p;
    const tens = Math.floor(p * 10);
    if (tens > this.uploadTens && tens < 10) {
      this.uploadTens = tens;
      Sound.play("tick");
    }
    if (!this.uploadDone && since >= PRE_PROGRESS + dur) {
      this.uploadDone = true;
      // approve sound placeholder
    }
    if (since >= PRE_PROGRESS + dur + 1000 && State.view === "uploading") {
      this.uploadFinishTimer = null;
      this.setView("choose");
    }
  }

  private wakeFromClosed() {
    Sound.resume();
    Sound.play("wake");
    this.collapsed = false;
    this.cursorInside = true;
    this.fsm.mouseEntered();
  }

  /** Rust unfolded the window because the pointer touched the wake strip. */
  private onWake() {
    this.collapsed = false;
    this.cursorInside = true;
    this.fsm.mouseEntered();
  }

  /** Pointer in panel coordinates (720x352) plus whether it is on the island (with margin). */
  private onCursor(x: number, y: number, inside: boolean) {
    State.lastCursor = { x, y };
    if (inside) State.lastActivity = performance.now();
    const was = this.cursorInside;
    this.cursorInside = inside;
    if (inside && !was) {
      this.fsm.mouseEntered();
    } else if (!inside && was) {
      this.fsm.mouseLeft();
    }
    this.ensureRunning();
  }

  /** Reveal the compact island from hidden. */
  reveal() {
    if (State.mode === "hidden") this.fsm.reveal();
  }

  private isBotHit(x: number, y: number): boolean {
    if (State.mochiOnDesktop) return false;
    const rect = { x: (PANEL_W - this.width.value) / 2, y: 0, w: this.width.value, h: this.height.value };
    const cx = rect.x + this.botCx.value;
    const cy = rect.y + this.botCy.value;
    const r = this.botSize.value / 2;
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  }

  private toggleSound() {
    State.soundEnabled = !State.soundEnabled;
    Sound.setEnabled(State.soundEnabled);
    State.notify();
  }

  private ask() {
    // Open the chat prompt view ("Perguntar" button on the home card).
    this.setView("prompt");
  }

  private openTarget() {
    // Opening the focused agent/session arrives with the hooks milestone.
  }

  private focusPill(name: string) {
    // Integrations with a detail card open it; agents still wait for the hooks milestone.
    if (name === "integration_github") this.showGithub();
    if (name === "integration_opencode") this.setView("prompt");
  }

  private syncMiniGrid() {
    // OpenCode is always active once you chat, so its mini-bot would sit next
    // to the clock forever and read as a notification badge. Keep the compact
    // pill clean: only real background tasks (agents/integrations) show here.
    const ids = State.tasks.filter((id) => id !== "integration_opencode").slice(0, 4);
    const show = State.mode === "compact" && ids.length > 0;
    this.miniGrid.style.opacity = show ? "1" : "0";
    if (!show) {
      this.miniGrid.replaceChildren();
      this.miniGridKey = "";
      return;
    }
    const key = ids.join("|");
    if (key === this.miniGridKey) return;
    this.miniGridKey = key;
    this.miniGrid.replaceChildren();

    const catalog = pillCatalog();
    ids.forEach((id, i) => {
      const pill = catalog.find((p) => p.id === id);
      const color = pill?.color ?? "#9398a1";

      const canvas = document.createElement("canvas");
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const size = 13;
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
      canvas.style.width = `${size}px`;
      canvas.style.height = `${size}px`;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, size, size);
        const body = ctx.createRadialGradient(size * 0.38, size * 0.32, 0.5, size * 0.5, size * 0.5, size * 0.46);
        body.addColorStop(0, color);
        body.addColorStop(1, color);
        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.arc(size * 0.5, size * 0.5, size * 0.42, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
        ctx.beginPath();
        ctx.arc(size * 0.34, size * 0.3, size * 0.16, 0, Math.PI * 2);
        ctx.fill();
      }

      const slot = h("span", { class: "mini-slot" });
      slot.style.width = `${size}px`;
      slot.style.height = `${size}px`;
      slot.style.opacity = "0";
      slot.append(canvas);
      this.miniGrid.append(slot);
      window.setTimeout(() => {
        slot.style.opacity = "1";
      }, i * 35);
    });
  }

  private miniGridKey = "";

  // ── Clock ───────────────────────────────────────────────────────────────────

  private updateClock() {
    const now = new Date();
    const text = now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    if (this.clockEl.textContent !== text) this.clockEl.textContent = text;
  }

  // ── Frame loop ──────────────────────────────────────────────────────────────

  private ensureRunning() {
    if (this.running) return;
    this.running = true;
    this.lastFrame = performance.now();
    requestAnimationFrame(this.frame);
  }

  private frame = (nowMs: number) => {
    const dt = Math.min(0.05, (nowMs - this.lastFrame) / 1000);
    this.lastFrame = nowMs;

    this.width.step(dt, nowMs);
    this.height.step(dt, nowMs);
    this.radius.step(dt, nowMs);
    this.applyGeometry();

    if (this.dirty) {
      this.dirty = false;
      this.syncDom();
    }

    this.updateBotTargets();
    this.botCx.step(dt);
    this.botCy.step(dt);
    this.botSize.step(dt);
    this.drawBot(nowMs);
    this.updateCountdown(nowMs);


    if (State.view === "uploading") this.stepSequence();

    const settling = this.width.animating || this.height.animating || this.radius.animating;
    const botMoving = !this.botCx.settled || !this.botCy.settled || !this.botSize.settled;
    const visible = State.mode !== "hidden";
    // Hidden: only finish the retract, then the loop sleeps. Zero frames while folded.
    if (visible || settling || botMoving) {
      requestAnimationFrame(this.frame);
    } else {
      this.running = false;
    }
  };

  /** Native drag thread feedback: lift/settle visuals driven by CSS variables. */
  private onIslandDrag(d: DragPayload) {
    const root = document.documentElement;
    this.dragPhase = d.phase;
    const dragging = d.phase === "dragging";
    const settling = d.phase === "settling";
    root.classList.toggle("island-dragging", dragging);
    root.classList.toggle("island-settling", settling);
    const pull = Math.min(1, Math.max(0, d.overscroll / 64));
    this.islandEl.style.setProperty("--drag-pull", pull.toFixed(3));
    this.islandEl.style.setProperty(
      "--drag-vel",
      Math.max(-1, Math.min(1, d.velocity / 1800)).toFixed(3),
    );
    this.goo.onDrag(d);
    if (dragging && this.dragPhasePrev !== "dragging") Sound.play("blip");
    this.dragPhasePrev = d.phase;
    if (dragging || settling) State.lastActivity = performance.now();
  }

  private syncDom() {
    this.syncTypingHold();
    const expanded = State.mode === "expanded";
    this.islandEl.classList.toggle("compact", State.mode === "compact");
    this.dragHandle.classList.toggle("on", expanded);
    this.contentEl.style.opacity = expanded ? "1" : "0";
    this.contentEl.style.pointerEvents = expanded ? "auto" : "none";

    this.tabHome.classList.toggle("on", State.view === "overview" || State.view === "empty");
    this.quickBtn.classList.toggle("on", State.view === "quick");
    this.goBtn.classList.toggle("on", State.view === "opencodeGo");
    this.weatherBtn.classList.toggle("on", State.view === "weather");
    this.paintWeatherTab();
    this.settingsBtn.classList.toggle("on", State.view === "settings");

    // Multi-environment pager: side arrows appear only on expanded pages that
    // belong to the environment list (modal cards keep the screen to themselves).
    const envIndex = environmentIndex(State.view);
    const envNav = expanded && envIndex >= 0;
    this.islandEl.classList.toggle("env-nav", envNav);
    this.envPrev.classList.toggle("on", envNav);
    this.envNext.classList.toggle("on", envNav);
    if (envNav) {
      const prevTitle = `Ambiente anterior: ${environmentAt(envIndex - 1).label}`;
      const nextTitle = `Próximo ambiente: ${environmentAt(envIndex + 1).label}`;
      if (this.envPrev.title !== prevTitle) {
        this.envPrev.title = prevTitle;
        this.envPrev.setAttribute("aria-label", prevTitle);
      }
      if (this.envNext.title !== nextTitle) {
        this.envNext.title = nextTitle;
        this.envNext.setAttribute("aria-label", nextTitle);
      }
    }
    this.soundBtn.replaceChildren(icon(State.soundEnabled ? ICONS.soundOn : ICONS.soundOff, 18, 1.6));
    this.soundBtn.title = State.soundEnabled ? "Silenciar" : "Ativar sons";
    this.soundBtn.classList.toggle("on", State.soundEnabled);

    for (const [name, v] of this.views) {
      const on = name === State.view;
      v.el.classList.toggle("on", on);
      if (on) v.sync?.();
    }

    // Music: buttons only (no track name), in the pill's corner while compact
    // and at the top of the island while expanded.
    const media = Media.state;
    const mediaOn = !!media?.running;
    const mediaCompact = State.mode === "compact" && mediaOn;
    this.islandEl.classList.toggle("media-on", mediaCompact);
    this.headerMedia.classList.toggle("on", State.mode === "expanded");
    this.headerMedia.classList.toggle("has-media", mediaOn);
    // Track name in the expanded header (the compact pill stays buttons-only).
    const mediaTitle = media?.title?.trim() ?? "";
    const mediaArtist = media?.artist?.trim() ?? "";
    this.headerMediaText.textContent = mediaTitle ? (mediaArtist ? `${mediaTitle} · ${mediaArtist}` : mediaTitle) : "";
    const playing = !!media?.playing;
    this.compactPlayBtn.replaceChildren(icon(playing ? ICONS.pause : ICONS.play, 11, 1.7));
    this.headerPlayBtn.replaceChildren(icon(playing ? ICONS.pause : ICONS.play, 13, 1.7));
    this.compactPlayBtn.title = playing ? "Pausar" : "Tocar";
    this.headerPlayBtn.title = this.compactPlayBtn.title;
    this.clockEl.style.opacity = State.mode === "compact" && !mediaCompact ? "1" : "0";

    const compactLabel = this.compactVoiceBtn.querySelector("span");
    if (compactLabel) {
      compactLabel.textContent =
        this.voice.phase === "listening"
          ? "Ouvindo…"
          : this.voice.phase === "speaking"
            ? "Falando…"
            : "Conversar";
    }
    this.compactVoiceBtn.classList.toggle("on", this.voiceConversation || this.voice.phase !== "idle");
    this.compactVoiceBtn.classList.toggle("listening", this.voice.phase === "listening");
    this.compactVoiceBtn.classList.toggle("speaking", this.voice.phase === "speaking");
    this.compactVoiceBtn.title =
      State.settings.wakeWordEnabled !== false
        ? "Conversar por voz — ou diga “Dump” para ativar"
        : "Conversar por voz";

    this.syncMiniGrid();
    this.syncWakeWord();
  }

  private updateBotTargets() {
    const p = botPosition(State.mode, State.view, this.height.value);
    this.botCx.target = p.cx;
    this.botCy.target = p.cy;
    this.botSize.target = p.diameter;
    this.botVisible = p.opacity > 0;
  }

  /** What the eyes should show right now. */
  private currentMood() {
    return moodFor({
      paused: State.paused,
      dragOver: State.fileDragOver,
      voice: this.voice.phase,
      alert: State.chatAlert?.kind ?? null,
      alertAgeMs: State.chatAlert ? Date.now() - State.chatAlert.at : undefined,
      view: State.view,
      expanded: State.mode === "expanded",
      pillState: dominantPillState(State.pillState),
      idleMs: performance.now() - State.lastActivity,
      finishedMs: State.finishedAt > 0 ? performance.now() - State.finishedAt : undefined,
    });
  }

  /** Success alert whose happy eyes fade after a moment instead of lingering. */
  private okAlert(text: string) {
    const at = Date.now();
    State.chatAlert = { kind: "ok", text, at };
    window.setTimeout(() => {
      if (State.chatAlert?.kind === "ok" && State.chatAlert.at === at) State.notify();
    }, HAPPY_PULSE_MS + 40);
  }

  /** Happy arcs for a moment when a turn ends, then back to the neutral eyes. */
  private pulseHappy() {
    State.finishedAt = performance.now();
    const at = State.finishedAt;
    window.setTimeout(() => {
      if (State.finishedAt === at) State.notify();
    }, HAPPY_PULSE_MS + 40);
  }

  private drawBot(nowMs: number) {
    const d = this.botSize.value;
    const tint = botTint();
    const mood = this.currentMood();
    const visible = this.botVisible && d > 0.5;
    const islandX = (PANEL_W - this.width.value) / 2;

    this.bot.draw({
      cx: this.botCx.value,
      cy: this.botCy.value,
      diameter: d,
      opacity: visible ? 1 : 0,
      tint,
      mood,
      pointerX: State.lastCursor.x - islandX,
      pointerY: State.lastCursor.y,
      now: nowMs / 1000,
      fileDragOver: State.fileDragOver,
      gulp: performance.now() < this.gulpUntil,
    });

    const expanded = State.mode === "expanded";
    if (expanded && State.view !== "greeting") {
      const gs = d * 2.2;
      this.botGlow.style.display = "block";
      this.botGlow.style.width = `${gs}px`;
      this.botGlow.style.height = `${gs}px`;
      this.botGlow.style.left = `${this.botCx.value - gs / 2}px`;
      this.botGlow.style.top = `${this.botCy.value - gs / 2}px`;
      this.botGlow.style.background = `radial-gradient(circle, ${tint} 0%, transparent 62%)`;
      this.botGlow.style.opacity = "0.2";
    } else {
      this.botGlow.style.opacity = "0";
    }
  }

  private updateCountdown(nowMs: number) {
    const dueAt = this.fsm.homeCollapseDueAt;
    if (State.mode !== "expanded" || this.fsm.pinned || dueAt == null) {
      this.countdown.style.width = "0px";
      return;
    }
    const autoClose = this.fsm.homeToPetitDelay;
    const windowS = Math.min(10, autoClose * 0.6);
    const remaining = (dueAt - nowMs) / 1000;
    this.countdown.style.width =
      remaining < windowS ? `${Math.max(0, clamp(remaining / windowS, 0, 1) * 160)}px` : "0px";
  }
}
