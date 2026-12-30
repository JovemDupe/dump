// Minimal bridge to the Rust side. Every call is a no-op when the page is
// opened in a plain browser (vite dev without Tauri).

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { MediaCommand, MediaState, VolumeCommand } from "./media";
import type { QuickDirs } from "./quick";
import type { OpencodeGoUsage } from "./opencodeGo";
import type { PilotMark } from "./pilot";
import type { WeatherPlace, WeatherReport } from "./weather";

export interface CursorEvent {
  /** Pointer position in panel coordinates (0..720, 0..352), CSS px. */
  x: number;
  y: number;
  /** True while the pointer is inside the active hit region (+ margin). */
  inside: boolean;
}

export interface HookEvent {
  /** Request id used to answer approvals/questions. */
  id: string;
  /** Raw hook payload from the agent. */
  payload: Record<string, unknown>;
}

export interface OpenCodeInfo {
  available: boolean;
  version: string;
  path: string;
}

export interface OpenCodeReply {
  session_id: string;
  text: string;
}

export interface PilotCapture {
  data_url: string;
  path: string;
  width: number;
  height: number;
  bytes: number;
}

export interface PilotZoom {
  path: string;
  data_url: string;
  x: number;
  y: number;
  crop_w: number;
  crop_h: number;
  width: number;
  height: number;
}

export interface DragPayload {
  phase: "pressed" | "dragging" | "settling" | "settled" | "cancelled";
  offset: number;
  maxOffset: number;
  velocity: number;
  overscroll: number;
  edge: "" | "left" | "right";
}

export interface IslandOffsetInfo {
  offset: number;
  maxOffset: number;
  phase: string;
  dragging: boolean;
}

export interface WhatsAppDirectResult {
  recipient: string;
  chatId: string;
  messageId: string | null;
  ack: number | null;
  via: string | null;
  confirmedInChat: boolean;
}

/** Result of opening a Google Calendar event and confirming "Salvar" automatically. */
export interface CalendarCreateResult {
  saved: boolean;
  detail: string;
}

/** A WhatsApp contact candidate resolved through CDP before confirmation. */
export interface WaContactCandidate {
  chatId: string;
  name: string;
  subtitle: string;
  phone: string;
  /** Profile photo as a data URL (empty when the contact has no photo). */
  avatar: string;
  isGroup: boolean;
  score: number;
}

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const Bridge = {
  get available(): boolean {
    return inTauri;
  },

  /** The clickable region of the island, in panel coordinates (CSS px). */
  async setIslandRect(x: number, y: number, w: number, h: number): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("set_island_rect", { x, y, w, h });
    } catch (err) {
      console.error("set_island_rect failed", err);
    }
  },

  /** Park the island on another monitor ("primary" or "monitor-N"). */
  async setIslandDisplay(display: string): Promise<boolean> {
    if (!inTauri) return false;
    try {
      return await invoke<boolean>("set_island_display", { display });
    } catch (err) {
      console.error("set_island_display failed", err);
      return false;
    }
  },

  /** Collapse the window to the tiny wake strip (or bring the full panel back). */
  async setCollapsed(collapsed: boolean, width?: number, height?: number): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("set_collapsed", { collapsed, width, height });
    } catch (err) {
      console.error("set_collapsed failed", err);
    }
  },

  /** Horizontal drag along the top of the monitor (native window follows the pointer). */
  async islandDragBegin(): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("island_drag_begin");
    } catch (err) {
      console.error("island_drag_begin failed", err);
    }
  },

  /** Glide the island smoothly back to the centre of the monitor. */
  async islandCenter(): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("island_center");
    } catch (err) {
      console.error("island_center failed", err);
    }
  },

  async islandOffsetInfo(): Promise<IslandOffsetInfo | null> {
    if (!inTauri) return null;
    try {
      return await invoke<IslandOffsetInfo>("island_offset_info");
    } catch (err) {
      console.error("island_offset_info failed", err);
      return null;
    }
  },

  /** Drag phases + motion data pushed by the Rust drag thread. */
  async onIslandDrag(cb: (e: DragPayload) => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen<DragPayload>("island-drag", (ev) => cb(ev.payload));
  },

  async quit(): Promise<void> {
    if (!inTauri) return;
    await invoke("quit_app");
  },

  async onCursor(cb: (e: CursorEvent) => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen<CursorEvent>("cursor", (ev) => cb(ev.payload));
  },

  /** The cursor entered the wake strip while the app was collapsed. */
  async onWake(cb: () => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen("wake", () => cb());
  },

  async onTrayOpen(cb: () => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen("tray-open", () => cb());
  },
  async onTraySettings(cb: () => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen("tray-settings", () => cb());
  },
  async onTrayMute(cb: () => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen("tray-mute", () => cb());
  },

  async onTrayWhatsNew(cb: () => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen("tray-whats-new", () => cb());
  },

  async onTrayRecap(cb: () => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen("tray-recap", () => cb());
  },

  async onTrayUpdate(cb: () => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen("tray-update", () => cb());
  },

  async onTrayQuick(cb: () => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen("tray-quick", () => cb());
  },

  async onGlobalToggle(cb: () => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen("global-toggle", () => cb());
  },

  async onDemoAdd(cb: (name: string) => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen<string>("demo-add", (ev) => cb(ev.payload));
  },

  async onDemoClear(cb: () => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen("demo-clear", () => cb());
  },

  async demoAddTask(name: string): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("demo_add_task", { name });
    } catch (err) {
      console.error("demo_add_task failed", err);
    }
  },

  async demoClearTasks(): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("demo_clear_tasks");
    } catch (err) {
      console.error("demo_clear_tasks failed", err);
    }
  },

  async onHookEvent(cb: (e: HookEvent) => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen<HookEvent>("hook-event", (ev) => cb(ev.payload));
  },

  async sendApprovalDecision(id: string, decision: string): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("send_approval_decision", { id, decision });
    } catch (err) {
      console.error("send_approval_decision failed", err);
    }
  },

  async sendQuestionAnswers(id: string, answers: unknown): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("send_question_answers", { id, answers });
    } catch (err) {
      console.error("send_question_answers failed", err);
    }
  },

  async previewClaudeHooks(): Promise<Record<string, unknown> | null> {
    if (!inTauri) return null;
    try {
      return await invoke<Record<string, unknown>>("preview_claude_hooks");
    } catch (err) {
      console.error("preview_claude_hooks failed", err);
      return null;
    }
  },

  async writeClaudeHooks(expectedBefore?: string): Promise<Record<string, unknown> | null> {
    if (!inTauri) return null;
    try {
      return await invoke<Record<string, unknown>>("write_claude_hooks", { expectedBefore });
    } catch (err) {
      console.error("write_claude_hooks failed", err);
      return null;
    }
  },

  async uninstallClaudeHooks(expectedBefore?: string): Promise<Record<string, unknown> | null> {
    if (!inTauri) return null;
    try {
      return await invoke<Record<string, unknown>>("uninstall_claude_hooks", { expectedBefore });
    } catch (err) {
      console.error("uninstall_claude_hooks failed", err);
      return null;
    }
  },

  async setSecret(key: string, value: string): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("set_secret", { key, value });
    } catch (err) {
      console.error("set_secret failed", err);
    }
  },

  async getSecret(key: string): Promise<string | null> {
    if (!inTauri) return null;
    try {
      return await invoke<string | null>("get_secret", { key });
    } catch (err) {
      console.error("get_secret failed", err);
      return null;
    }
  },

  async deleteSecret(key: string): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("delete_secret", { key });
    } catch (err) {
      console.error("delete_secret failed", err);
    }
  },

  /** GitHub contribution calendar (GraphQL via Rust — avoids browser CORS). */
  async githubActivity(): Promise<unknown | null> {
    if (!inTauri) return null;
    try {
      return await invoke("github_activity");
    } catch (err) {
      console.error("github_activity failed", err);
      return null;
    }
  },

  /** Latest GitHub release for `repo` ("owner/repo"), or null when there is none. */
  async checkUpdate(repo: string): Promise<unknown | null> {
    if (!inTauri) return null;
    return await invoke<unknown | null>("check_update", { repo });
  },

  /** Open a GitHub release page in the default browser. */
  async openReleaseUrl(url: string): Promise<void> {
    if (!inTauri) return;
    await invoke("open_release_url", { url });
  },

  /** Weather: city search (max 5 results). */
  async weatherSearch(query: string): Promise<WeatherPlace[]> {
    if (!inTauri) return [];
    try {
      return await invoke<WeatherPlace[]>("weather_search", { query });
    } catch (err) {
      console.error("weather_search failed", err);
      return [];
    }
  },

  /** Weather: guess the place from the network address (first run only). */
  async weatherLocate(): Promise<WeatherPlace | null> {
    if (!inTauri) return null;
    try {
      return await invoke<WeatherPlace | null>("weather_locate");
    } catch (err) {
      console.error("weather_locate failed", err);
      return null;
    }
  },

  /** Weather: now, next 12 hours and 7 days for a place. */
  async weatherReport(place: WeatherPlace): Promise<WeatherReport | null> {
    if (!inTauri) return null;
    try {
      return await invoke<WeatherReport>("weather_report", {
        latitude: place.latitude,
        longitude: place.longitude,
        name: place.name,
        region: place.region ?? null,
        country: place.country ?? null,
      });
    } catch (err) {
      console.error("weather_report failed", err);
      return null;
    }
  },

  /** True when the app is registered to start with the system (login). */
  async autostartStatus(): Promise<boolean> {
    if (!inTauri) return false;
    try {
      return await invoke<boolean>("autostart_status");
    } catch (err) {
      console.error("autostart_status failed", err);
      return false;
    }
  },

  /** Turn "start with the system" on or off; returns the state the OS reports. */
  async setAutostart(enabled: boolean): Promise<boolean> {
    if (!inTauri) return false;
    try {
      return await invoke<boolean>("set_autostart", { enabled });
    } catch (err) {
      console.error("set_autostart failed", err);
      return !enabled;
    }
  },

  /** OpenCode Go usage windows and 7-day consumption (sanitized: no token leaves Rust). */
  async opencodeGoUsage(): Promise<OpencodeGoUsage | null> {
    if (!inTauri) return null;
    try {
      return await invoke<OpencodeGoUsage>("opencode_go_usage");
    } catch (err) {
      console.error("opencode_go_usage failed", err);
      return null;
    }
  },

  /** Well-known folders (home, desktop, downloads, documents) for quick actions. */
  async quickDirs(): Promise<QuickDirs | null> {
    if (!inTauri) return null;
    try {
      return await invoke<QuickDirs>("quick_dirs");
    } catch (err) {
      console.error("quick_dirs failed", err);
      return null;
    }
  },

  /** Open a folder, site/app URL or executable with the OS default handler. */
  async quickOpen(target: string): Promise<void> {
    if (!inTauri) throw new Error("disponível só no app");
    await invoke("quick_open", { target });
  },

  /** Read plain text from the Windows clipboard. */
  async quickClipboard(): Promise<string> {
    if (!inTauri) throw new Error("disponível só no app");
    return await invoke<string>("quick_clipboard");
  },

  /** Open WhatsApp: native app first ("app"), browser fallback ("browser"). */
  async quickWhatsApp(text: string, phone?: string): Promise<string> {
    if (!inTauri) throw new Error("disponível só no app");
    return await invoke<string>("quick_whatsapp", { text, phone: phone ?? null });
  },

  /** Send a WhatsApp message right now in the background, through the running app. */
  async whatsappSendDirect(
    message: string,
    phone?: string,
    contact?: string,
    chatId?: string,
  ): Promise<WhatsAppDirectResult> {
    if (!inTauri) throw new Error("disponível só no app");
    return await invoke<WhatsAppDirectResult>("whatsapp_send_direct", {
      message,
      phone: phone ?? null,
      contact: contact ?? null,
      chatId: chatId ?? null,
    });
  },

  /** Resolve contact name/tag candidates in WhatsApp (read-only, no message sent). */
  async whatsappSearchContacts(query: string): Promise<WaContactCandidate[]> {
    if (!inTauri) throw new Error("disponível só no app");
    return await invoke<WaContactCandidate[]>("whatsapp_search_contacts", { query });
  },

  /** Open the prefilled Google Calendar event and click "Salvar" in the browser. */
  async calendarCreate(url: string, title: string): Promise<CalendarCreateResult> {
    if (!inTauri) return { saved: false, detail: "disponível só no app instalado" };
    return await invoke<CalendarCreateResult>("calendar_create", { url, title });
  },

  /** Detect the local OpenCode CLI (direct connection, no API key). */
  async opencodeInfo(): Promise<OpenCodeInfo> {
    if (!inTauri) return { available: false, version: "", path: "" };
    try {
      return await invoke<OpenCodeInfo>("opencode_info");
    } catch (err) {
      console.error("opencode_info failed", err);
      return { available: false, version: "", path: "" };
    }
  },

  /** Run one turn on the local OpenCode CLI; `session` null starts a new session. */
  async opencodeChat(
    session: string | null,
    message: string,
    model?: string | null,
    imagePath?: string | null,
  ): Promise<OpenCodeReply> {
    return await invoke<OpenCodeReply>("opencode_chat", {
      session,
      message,
      model: model ?? null,
      image: imagePath ?? null,
    });
  },

  /**
   * Pilot Phase B (direct mode): guide turn on the local OpenCode CLI through
   * a dedicated agent whose permissions deny every tool. The model can only
   * see the attached screenshot and reply with drawing commands.
   */
  async pilotGuideDirect(message: string, model?: string | null, imagePath?: string | null): Promise<OpenCodeReply> {
    return await invoke<OpenCodeReply>("pilot_guide_direct", {
      message,
      model: model ?? null,
      image: imagePath ?? null,
    });
  },

  /**
   * Pilot Phase A: capture the current screen (downscaled JPEG). Returns a
   * `data:` URL (for API vision) and a file path (for CLI `--file`).
   */
  async pilotCaptureScreen(): Promise<PilotCapture | null> {
    if (!inTauri) return null;
    return await invoke<PilotCapture>("pilot_capture_screen");
  },

  /** Guide zoom pass: crop around (cx, cy) in the capture and upscale it for a precise second look. */
  async pilotZoomCrop(srcPath: string, cx: number, cy: number, cropW: number, cropH: number): Promise<PilotZoom | null> {
    if (!inTauri) return null;
    return await invoke<PilotZoom>("pilot_zoom_crop", { srcPath, cx, cy, cropW, cropH });
  },

  /** Pilot Phase B: show guide marks on the click-through full-screen overlay. */
  async pilotOverlayShow(marks: PilotMark[]): Promise<void> {
    if (!inTauri) throw new Error("disponível só no app");
    await invoke("pilot_overlay_show", { marks });
  },

  /** Pilot Phase B: clear the guide marks and hide the overlay. */
  async pilotOverlayClear(): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("pilot_overlay_clear");
    } catch (err) {
      console.error("pilot_overlay_clear failed", err);
    }
  },

  /** Pilot Phase B: marks pushed by the island (listener lives in overlay.html). */
  async onPilotOverlay(cb: (marks: PilotMark[]) => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen<{ marks?: PilotMark[] }>("pilot-overlay", (ev) => {
      cb(Array.isArray(ev.payload?.marks) ? ev.payload.marks : []);
    });
  },

  /** Pilot Phase B: current marks, pulled by the overlay page right after it loads. */
  async pilotOverlayMarks(): Promise<PilotMark[]> {
    if (!inTauri) return [];
    try {
      const marks = await invoke<PilotMark[]>("pilot_overlay_marks");
      return Array.isArray(marks) ? marks : [];
    } catch {
      return [];
    }
  },

  /** Streaming deltas from the local OpenCode CLI while a turn is running. */
  async onOpencodeStream(cb: (delta: string) => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen<{ kind?: string; text?: string }>("opencode-stream", (ev) => {
      if (ev.payload?.kind === "delta" && typeof ev.payload.text === "string") cb(ev.payload.text);
    });
  },

  /** What OpenCode is doing right now (tool/step), one short line at a time. */
  async onOpencodeActivity(cb: (text: string) => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen<{ kind?: string; text?: string }>("opencode-stream", (ev) => {
      if (ev.payload?.kind === "activity" && typeof ev.payload.text === "string") cb(ev.payload.text);
    });
  },

  async onFileDrop(cb: (paths: string[]) => void): Promise<(() => void) | null> {
    if (!inTauri) return null;
    try {
      const { getCurrentWebview } = await import("@tauri-apps/api/webview");
      const webview = getCurrentWebview();
      const unlisten = await webview.onDragDropEvent((event) => {
        const payload = event.payload as { type: string; paths?: string[] };
        if (payload.type === "drop" && Array.isArray(payload.paths)) {
          cb(payload.paths);
        }
      });
      return unlisten;
    } catch (err) {
      console.error("onDragDropEvent failed", err);
      return null;
    }
  },

  async ingestFile(path: string): Promise<{ name: string; path: string } | null> {
    if (!inTauri) return { name: path.split(/[\\/]/).pop() || "file", path };
    try {
      return await invoke<{ name: string; path: string }>("ingest_file", { path });
    } catch (err) {
      console.error("ingest_file failed", err);
      return null;
    }
  },
  async setDemoPaused(paused: boolean): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("set_demo_paused", { paused });
    } catch (err) {
      console.error("set_demo_paused failed", err);
    }
  },

  async getDemoPaused(): Promise<boolean> {
    if (!inTauri) return false;
    try {
      return await invoke<boolean>("get_demo_paused");
    } catch (err) {
      console.error("get_demo_paused failed", err);
      return false;
    }
  },

  // ── Desktop Mochi ────────────────────────────────────────────────────────
  async desktopInfo(): Promise<{ mode: string; on_desktop: boolean } | null> {
    if (!inTauri) return { mode: "off", on_desktop: false };
    try {
      return await invoke<{ mode: string; on_desktop: boolean }>("desktop_mochi_info");
    } catch (err) {
      console.error("desktop_mochi_info failed", err);
      return null;
    }
  },
  async desktopFlyOut(anywhere = false): Promise<boolean> {
    if (!inTauri) return false;
    try {
      return await invoke<boolean>("desktop_mochi_fly_out", { anywhere });
    } catch (err) {
      console.error("desktop_mochi_fly_out failed", err);
      return false;
    }
  },
  async desktopFlyHome(forget = false): Promise<boolean> {
    if (!inTauri) return true;
    try {
      return await invoke<boolean>("desktop_mochi_fly_home", { forget });
    } catch (err) {
      console.error("desktop_mochi_fly_home failed", err);
      return true;
    }
  },
  async desktopPickUp(x: number, y: number): Promise<boolean> {
    if (!inTauri) return false;
    try {
      return await invoke<boolean>("desktop_mochi_pick_up", { x, y });
    } catch (err) {
      console.error("desktop_mochi_pick_up failed", err);
      return false;
    }
  },
  async desktopCarry(x: number, y: number): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("desktop_mochi_carry", { x, y });
    } catch (err) {
      console.error("desktop_mochi_carry failed", err);
    }
  },
  async desktopCarryEnd(x: number, y: number): Promise<void> {
    if (!inTauri) return;
    try {
      await invoke("desktop_mochi_carry_end", { x, y });
    } catch (err) {
      console.error("desktop_mochi_carry_end failed", err);
    }
  },
  // ── Música (sessão de mídia do sistema, via SMTC) ───────────────────────
  async mediaState(): Promise<MediaState | null> {
    if (!inTauri) return null;
    try {
      return await invoke<MediaState>("media_state");
    } catch (err) {
      console.error("media_state failed", err);
      return null;
    }
  },
  async mediaControl(action: MediaCommand, value?: number): Promise<boolean> {
    if (!inTauri) return false;
    try {
      return await invoke<boolean>("media_control", { action, value });
    } catch (err) {
      console.error("media_control failed", err);
      return false;
    }
  },
  async mediaVolume(action: VolumeCommand, value?: number): Promise<boolean> {
    if (!inTauri) return false;
    try {
      return await invoke<boolean>("media_volume", { action, value });
    } catch (err) {
      console.error("media_volume failed", err);
      return false;
    }
  },
  async emitToWindow(label: string, event: string, payload: unknown): Promise<void> {
    if (!inTauri) return;
    try {
      const { emitTo } = await import("@tauri-apps/api/event");
      await emitTo(label, event, payload);
    } catch (err) {
      console.error("emitTo failed", err);
    }
  },
  async onEvent<T = unknown>(event: string, cb: (payload: T) => void): Promise<UnlistenFn | null> {
    if (!inTauri) return null;
    return listen<T>(event, (ev) => cb(ev.payload));
  },
};
