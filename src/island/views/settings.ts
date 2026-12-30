// Settings view: OpenCode connection, island/voice preferences and integrations.
import { h } from "../../core/dom";
import { Bridge } from "../../core/bridge";
import { State } from "../../core/state";
import { Sound } from "../../core/sound";
import {
  KOKORO_MAX_SPEED,
  KOKORO_MIN_SPEED,
  KOKORO_VOICES,
  kokoroAvailable,
  kokoroWarmup,
  normalizeKokoroSpeed,
  normalizeKokoroVoice,
} from "../../core/kokoro";
import { recognitionAvailable, type VoiceSession } from "../../core/voice";
import type { IslandStateMachine } from "../fsm";
import type { ViewHost } from "./types";

/** What the settings view needs from the island shell. */
export interface SettingsContext {
  voice: VoiceSession;
  syncWakeWord(): void;
  fsm: IslandStateMachine;
}

export function buildSettingsView(ctx: SettingsContext): ViewHost {
    const stack = h("div", { class: "stack settings-stack" });

    const makeInput = (placeholder: string, secret = true) => {
      const input = h("input", { class: "set-input", type: secret ? "password" : "text", placeholder }) as HTMLInputElement;
      return input;
    };

    const row = (label: string, ...children: (Node | string)[]) =>
      h("div", { class: "set-row" }, h("span", { class: "set-label" }, label), ...children);

    const status = (text: string) => h("span", { class: "set-status" }, text);

    const group = (label: string, children: (Node | string)[], st?: Node | string) =>
      h("div", { class: "set-group" }, row(label, ...children), ...(st ? [st] : []));

    // ── OpenCode (provedor principal de chat: direto no PC ou via API) ──────
    const ocStatus = h("span", { class: "set-pill" }, "Conectado");
    const setOcStatus = (text: string) => {
      ocStatus.textContent = text;
      ocStatus.classList.toggle("off", text !== "Conectado");
    };
    setOcStatus(State.activeIntegrations.includes("integration_opencode") ? "Conectado" : "Não conectado");
    const ocDirectStatus = status("Detectando OpenCode instalado…");
    ocDirectStatus.classList.add("set-row-status");

    const refreshOcInfo = async () => {
      const info = await Bridge.opencodeInfo();
      ocDirectStatus.textContent = info.available
        ? `OpenCode ${info.version || ""} detectado · sem chave de API`.replace("  ", " ")
        : "OpenCode não encontrado neste PC (instale em opencode.ai e reabra o Dump)";
      return info;
    };

    const directBtn = h("button", { class: "btn secondary", onclick: () => {
      State.settings.opencodeMode = "direct";
      paintOcMode();
      State.notify();
    } }, h("span", null, "Direto"));
    const apiBtn = h("button", { class: "btn secondary", onclick: () => {
      State.settings.opencodeMode = "api";
      paintOcMode();
      State.notify();
    } }, h("span", null, "API key"));

    const connectDirect = async () => {
      const info = await refreshOcInfo();
      if (!info.available) {
        // The status row already says what is missing; make the failed click audible.
        Sound.play("error");
        return;
      }
      State.settings.opencodeMode = "direct";
      if (!State.activeIntegrations.includes("integration_opencode")) State.activeIntegrations.push("integration_opencode");
      setOcStatus("Conectado");
      paintOcMode();
      Sound.play("approve");
      State.notify();
    };
    const ocDirectBtn = h("button", { class: "btn primary", onclick: () => void connectDirect() }, h("span", null, "Conectar direto"));
    const directBox = h("div", { class: "set-col" }, row("OpenCode", ocDirectStatus, ocDirectBtn));

    const ocKeyInput = makeInput("API key OpenCode Go");
    const ocUrlInput = makeInput("Base URL (opcional)", false);
    const ocModelInput = makeInput("Modelo (ex.: muse-ember-1.1-free)", false);
    const ocBtn = h("button", { class: "btn primary", onclick: async () => {
      const key = ocKeyInput.value.trim();
      if (!key) {
        setOcStatus("Informe a API key");
        return;
      }
      const url = ocUrlInput.value.trim();
      const model = ocModelInput.value.trim();
      await Bridge.setSecret("opencode-go-api-key", key);
      if (url) await Bridge.setSecret("opencode-go-base-url", url);
      if (model) await Bridge.setSecret("opencode-go-model", model);
      if (!State.activeIntegrations.includes("integration_opencode")) State.activeIntegrations.push("integration_opencode");
      ocKeyInput.value = "";
      ocUrlInput.value = "";
      ocModelInput.value = "";
      setOcStatus("Conectado");
      Sound.play("approve");
      State.notify();
    } }, h("span", null, "Conectar"));
    const apiBox = h(
      "div",
      { class: "set-col" },
      row("API key", ocKeyInput),
      row("Base URL", ocUrlInput),
      row("Modelo", ocModelInput, ocBtn),
    );

    function paintOcMode() {
      const direct = State.settings.opencodeMode !== "api";
      directBtn.classList.toggle("on", direct);
      apiBtn.classList.toggle("on", !direct);
      directBox.style.display = direct ? "flex" : "none";
      apiBox.style.display = direct ? "none" : "flex";
    }
    paintOcMode();
    void refreshOcInfo();

    stack.append(
      h(
        "div",
        { class: "settings-primary" },
        h(
          "div",
          { class: "set-head" },
          h("div", { class: "set-title" }, "OpenCode"),
          ocStatus,
        ),
        h("div", { class: "set-desc" }, "Conecte direto ao OpenCode instalado no seu PC — usa seu login e modelos, sem precisar de chave de API."),
        row("Conexão", directBtn, apiBtn),
        directBox,
        apiBox,
      ),
    );

    stack.append(h("div", { class: "settings-section" }, "Ilha e aparência"));

    // Demo pause toggle
    const demoBtn = h("button", { class: "btn secondary", onclick: async () => {
      State.demoPaused = !State.demoPaused;
      await Bridge.setDemoPaused(State.demoPaused);
      demoStatus.textContent = State.demoPaused ? "Pollers pausados" : "Pollers ativos";
      demoBtn.textContent = State.demoPaused ? "Retomar" : "Pausar";
      State.notify();
    } }, h("span", null, State.demoPaused ? "Retomar" : "Pausar"));
    const demoStatus = status(State.demoPaused ? "Pollers pausados" : "Pollers ativos");
    stack.append(row("Demo", demoBtn, demoStatus));

    // Sound volume — paint live while dragging, but only persist/notify once on
    // release: notifying on every tick wrote localStorage + re-synced pollers and
    // the desktop window, which stuttered the island animation. The status label
    // has a fixed width so the track never resizes under the thumb mid-drag.
    const volMax = 0.2;
    const volSlider = h("input", {
      class: "vol-slider",
      type: "range",
      min: "0",
      max: String(volMax),
      step: "0.005",
      value: String(State.settings.soundVolume),
    }) as HTMLInputElement;
    const volStatus = h("span", { class: "vol-status" }, "");
    const paintVolume = (v: number) => {
      volSlider.style.setProperty("--fill", `${Math.round((v / volMax) * 100)}%`);
      volStatus.textContent = `${Math.round(v * 1000) / 10}%`;
    };
    paintVolume(State.settings.soundVolume);
    volSlider.addEventListener("input", () => {
      const v = Number(volSlider.value);
      State.settings.soundVolume = v;
      Sound.setVolume(v);
      paintVolume(v);
    });
    volSlider.addEventListener("change", () => {
      State.notify();
      Sound.resume();
      Sound.play("blip");
    });
    stack.append(row("Volume", volSlider, volStatus));

    // Reply voice: Kokoro (local neural TTS) or the Windows voices.
    stack.append(h("div", { class: "settings-section" }, "Voz"));
    const voiceStatus = status("");
    const voiceSelect = h(
      "select",
      { class: "set-input" },
      ...KOKORO_VOICES.map((v) => h("option", { value: v.id }, v.label)),
    ) as HTMLSelectElement;
    const applyVoice = () => {
      const engine = (State.settings.voiceEngine || "kokoro") === "system" ? "system" : "kokoro";
      const voice = normalizeKokoroVoice(State.settings.kokoroVoice || "pm_alex");
      const speed = normalizeKokoroSpeed(State.settings.voiceSpeed);
      ctx.voice.setEngine(engine, voice, speed);
      kokoroBtn.classList.toggle("on", engine === "kokoro");
      systemBtn.classList.toggle("on", engine === "system");
      voiceSelect.disabled = engine === "system";
      voiceSelect.value = voice;
      voiceStatus.textContent =
        engine === "system"
          ? "Voz do Windows"
          : kokoroAvailable()
            ? "Kokoro local (24 kHz)"
            : "Kokoro disponível só no app instalado";
    };
    const kokoroBtn = h(
      "button",
      {
        class: "btn secondary",
        onclick: () => {
          State.settings.voiceEngine = "kokoro";
          applyVoice();
          if (kokoroAvailable()) void kokoroWarmup();
          State.notify();
        },
      },
      h("span", null, "Kokoro"),
    );
    const systemBtn = h(
      "button",
      {
        class: "btn secondary",
        onclick: () => {
          State.settings.voiceEngine = "system";
          applyVoice();
          State.notify();
        },
      },
      h("span", null, "Sistema"),
    );
    voiceSelect.addEventListener("change", () => {
      State.settings.kokoroVoice = normalizeKokoroVoice(voiceSelect.value);
      applyVoice();
      State.notify();
    });
    applyVoice();
    stack.append(row("Motor de voz", kokoroBtn, systemBtn));
    stack.append(row("Voz do Kokoro", voiceSelect, voiceStatus));

    // Speaking rate (Kokoro speed multiplier, also applied to the OS voice).
    const speedSlider = h("input", {
      class: "vol-slider",
      type: "range",
      min: String(KOKORO_MIN_SPEED),
      max: String(KOKORO_MAX_SPEED),
      step: "0.05",
      value: String(normalizeKokoroSpeed(State.settings.voiceSpeed)),
    }) as HTMLInputElement;
    const speedStatus = h("span", { class: "vol-status" }, "");
    const paintSpeed = (v: number) => {
      const pct = ((v - KOKORO_MIN_SPEED) / (KOKORO_MAX_SPEED - KOKORO_MIN_SPEED)) * 100;
      speedSlider.style.setProperty("--fill", `${Math.round(pct)}%`);
      speedStatus.textContent = `${v.toFixed(2)}×`;
    };
    paintSpeed(normalizeKokoroSpeed(State.settings.voiceSpeed));
    speedSlider.addEventListener("input", () => {
      const v = normalizeKokoroSpeed(Number(speedSlider.value));
      State.settings.voiceSpeed = v;
      ctx.voice.setEngine(
        State.settings.voiceEngine || "kokoro",
        State.settings.kokoroVoice || "pm_alex",
        v,
      );
      paintSpeed(v);
    });
    speedSlider.addEventListener("change", () => {
      State.notify();
    });
    const voiceTestBtn = h(
      "button",
      {
        class: "btn secondary",
        onclick: () => {
          ctx.voice.setEngine(
            State.settings.voiceEngine || "kokoro",
            State.settings.kokoroVoice || "pm_alex",
            normalizeKokoroSpeed(State.settings.voiceSpeed),
          );
          void ctx.voice.speak("Olá! Eu sou o Dump. Esta é a minha voz.");
        },
      },
      h("span", null, "Testar"),
    );
    stack.append(row("Velocidade da fala", speedSlider, speedStatus));
    stack.append(row("Testar voz", voiceTestBtn));

    // Wake word: say "Dump" to open the chat and start the voice conversation.
    const wakeLabel = h("span", null, "");
    const wakeStatus = status("");
    const wakeBtn = h(
      "button",
      {
        class: "btn secondary",
        onclick: () => {
          State.settings.wakeWordEnabled = State.settings.wakeWordEnabled === false;
          paintWake();
          ctx.syncWakeWord();
          State.notify();
        },
      },
      wakeLabel,
    );
    const paintWake = () => {
      const on = State.settings.wakeWordEnabled !== false;
      wakeBtn.classList.toggle("on", on);
      wakeLabel.textContent = on ? "Ligada" : "Desligada";
      wakeStatus.textContent = on
        ? recognitionAvailable()
          ? "Diga “Dump”"
          : "Sem reconhecimento de voz"
        : "Palavra desligada";
    };
    paintWake();
    stack.append(row("Palavra de ativação", wakeBtn, wakeStatus));

    // Auto-close interval
    const autoCloseStatus = status(`${State.settings.autoCloseInterval}s`);
    const autoCloseBtns = [10, 15, 30, 60].map((s) => {
      const b = h("button", { class: "btn secondary", onclick: () => {
        State.settings.autoCloseInterval = s;
        autoCloseStatus.textContent = `${s}s`;
        State.notify();
      } }, h("span", null, `${s}s`));
      b.classList.toggle("on", State.settings.autoCloseInterval === s);
      return b;
    });
    stack.append(row("Auto-close", ...autoCloseBtns, autoCloseStatus));

    // Absence interval
    const absenceStatus = status(`${State.settings.absenceInterval}s`);
    const absenceBtns = [120, 180, 300, 600].map((s) => {
      const b = h("button", { class: "btn secondary", onclick: () => {
        State.settings.absenceInterval = s;
        ctx.fsm.petitToHiddenDelay = s;
        absenceStatus.textContent = `${s}s`;
        State.notify();
      } }, h("span", null, `${s}s`));
      b.classList.toggle("on", State.settings.absenceInterval === s);
      return b;
    });
    stack.append(row("Ausência", ...absenceBtns, absenceStatus));

    // Open on hover
    const hoverBtn = h("button", { class: "btn secondary", onclick: () => {
      State.settings.openOnHover = !State.settings.openOnHover;
      hoverBtn.textContent = State.settings.openOnHover ? "Ligado" : "Desligado";
      State.notify();
    } }, h("span", null, State.settings.openOnHover ? "Ligado" : "Desligado"));
    stack.append(row("Abrir ao pairar", hoverBtn));

    // Start with the system: registry Run entry on Windows, autostart folder on
    // Linux, LaunchAgent on macOS. The OS is the source of truth, so the button
    // reads the real state instead of a saved preference.
    const autostartBtn = h("button", { class: "btn secondary" }, h("span", null, "…"));
    const autostartStatus = status("");
    const paintAutostart = (on: boolean, failure = false) => {
      autostartBtn.classList.toggle("on", on);
      autostartBtn.firstElementChild!.textContent = on ? "Ligado" : "Desligado";
      autostartStatus.textContent = failure
        ? "Falhou ao gravar"
        : on
          ? "Abre junto com o sistema"
          : "Só quando você abre";
    };
    autostartBtn.addEventListener("click", async () => {
      const current = autostartBtn.classList.contains("on");
      const next = await Bridge.setAutostart(!current);
      paintAutostart(next);
    });
    paintAutostart(false);
    stack.append(row("Abrir com o sistema", autostartBtn, autostartStatus));
    void Bridge.autostartStatus().then((on) => paintAutostart(on));

    // Auto-update repository (owner/repo on GitHub)
    const repoInput = makeInput("owner/repo", false);
    repoInput.value = State.settings.updateRepo;
    const repoStatus = status(State.settings.updateRepo || "não configurado");
    repoInput.addEventListener("change", () => {
      State.settings.updateRepo = repoInput.value.trim();
      repoStatus.textContent = State.settings.updateRepo || "não configurado";
      State.notify();
    });
    stack.append(group("Atualizações", [repoInput], repoStatus));

    // Display selection (populated asynchronously from Tauri monitors)
    const displaySelect = h("select", { class: "set-input set-select" }) as HTMLSelectElement;
    const displayStatus = status(State.settings.islandDisplay);
    const refreshDisplays = async () => {
      displaySelect.replaceChildren();
      const opt = (value: string, label: string) => {
        const o = h("option", { value }, label) as HTMLOptionElement;
        if (value === State.settings.islandDisplay) o.selected = true;
        return o;
      };
      displaySelect.append(opt("primary", "Monitor principal"));
      try {
        const { availableMonitors } = await import("@tauri-apps/api/window");
        const monitors = await availableMonitors();
        monitors.forEach((m, i) => {
          displaySelect.append(opt(`monitor-${i}`, m.name || `Monitor ${i + 1}`));
        });
      } catch {
        // browser dev: no monitor API
      }
      if (displaySelect.value !== State.settings.islandDisplay && displaySelect.options.length) {
        displaySelect.value = State.settings.islandDisplay;
      }
    };
    void refreshDisplays();
    displaySelect.addEventListener("change", () => {
      State.settings.islandDisplay = displaySelect.value;
      displayStatus.textContent = displaySelect.value;
      void Bridge.setIslandDisplay(displaySelect.value);
      State.notify();
    });
    stack.append(group("Monitor", [displaySelect], displayStatus));

    // GitHub: heatmap de contribuições e estatísticas (view própria nos ambientes)
    stack.append(h("div", { class: "settings-section" }, "Integrações"));

    // GitHub
    const githubInput = makeInput("Token GitHub (ghp_…)");
    const githubStatus = status(State.githubLoaded ? "Conectado" : "Não conectado");
    const githubBtn = h("button", { class: "btn primary", onclick: async () => {
      const v = githubInput.value.trim();
      if (!v) return;
      await Bridge.setSecret("github-token", v);
      if (!State.activeIntegrations.includes("integration_github")) State.activeIntegrations.push("integration_github");
      githubInput.value = "";
      githubStatus.textContent = "Salvo — polling…";
      State.notify();
    } }, h("span", null, "Conectar"));
    stack.append(group("GitHub", [githubInput, githubBtn], githubStatus));

    const body = h("div", { class: "card" }, h("div", { class: "left-body" }, h("div", { class: "card-body" }, stack)));
    const el = h("div", { class: "view settings" }, body);
    return { el, sync() {} };
}
