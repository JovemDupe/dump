// Chat view: composer, context chips, alerts, conversation log, meta line.
import { ICONS, h, icon } from "../../core/dom";
import { State } from "../../core/state";
import { AUTO_MODEL, CHAT_MODELS, modelById, tierLabel } from "../../core/models";
import { recognitionAvailable, type VoicePhase } from "../../core/voice";
import { stripModelArtifacts } from "../../core/text";
import type { ViewHost } from "./types";

/** What the chat view needs from the island shell. */
export interface PromptContext {
  // Actions wired to the shell.
  captureScreen(): void;
  runGuide(input: HTMLInputElement): void;
  toggleMic(): void;
  sendPrompt(input: HTMLInputElement): void;
  toggleConversation(): void;
  newConversation(): void;
  setPromptInput(input: HTMLInputElement): void;
  syncTypingHold(): void;
  clearScreenShot(): void;
  // Live state: sync() re-reads it after every change.
  readonly screenShot: { dataUrl: string; path: string; width: number; height: number } | null;
  readonly opencodeSessionId: string;
  readonly opencodeStreaming: boolean;
  readonly capturingScreen: boolean;
  readonly voicePhase: VoicePhase;
  readonly voiceConversation: boolean;
  readonly activity: string | undefined;
}

export function buildPromptView(host: PromptContext): ViewHost {
    // ── Context chips (attached file / screen capture) ──────────────────────
    const ctxChips = h("div", { class: "ctx-chips" });
    const fileChip = h(
      "span",
      { class: "ctx-chip" },
      h("span", { class: "ctx-chip-label" }, ""),
      h(
        "button",
        {
          class: "ctx-chip-x",
          type: "button",
          title: "Remover anexo",
          onclick: () => {
            State.promptContext = null;
            State.notify();
          },
        },
        "×",
      ),
    );
    const fileChipLabel = fileChip.querySelector(".ctx-chip-label") as HTMLElement;
    const screenChip = h(
      "span",
      { class: "ctx-chip" },
      icon(ICONS.screen, 11),
      h("span", { class: "ctx-chip-label" }, ""),
      h(
        "button",
        {
          class: "ctx-chip-x",
          type: "button",
          title: "Remover captura",
          onclick: () => {
            host.clearScreenShot();
            State.notify();
          },
        },
        "×",
      ),
    );
    const screenChipLabel = screenChip.querySelector(".ctx-chip-label") as HTMLElement;

    // Visible alerts (limited/paid model in use, limit exceeded, failures).
    const alertText = h("span", { class: "chat-alert-text" }, "");
    const alertClose = h(
      "button",
      {
        class: "chat-alert-x",
        title: "Fechar aviso",
        onclick: () => {
          State.chatAlert = null;
          State.notify();
        },
      },
      "×",
    );
    const alertIcon = h("span", { class: "chat-alert-icon" }, "!");
    const alertEl = h(
      "div",
      { class: "chat-alert", role: "status" },
      alertIcon,
      alertText,
      alertClose,
    );

    const log = h("div", { class: "chat-log" });

    // ── Composer: one field with the quiet tools inside it ──────────────────
    const screenBtn = h(
      "button",
      {
        class: "composer-btn prompt-screen",
        type: "button",
        title: "Captura a tela atual e anexa ao próximo pedido (escolhe um modelo que enxerga imagens)",
        "aria-label": "Capturar tela",
        onclick: () => void host.captureScreen(),
      },
      icon(ICONS.screen, 15),
    );
    // Pilot Phase B: Modo Guia — points at things on the screen, never clicks.
    const guideBtn = h(
      "button",
      {
        class: "composer-btn composer-guide prompt-guide",
        type: "button",
        title:
          "Modo Guia: olha a tela, aponta onde clicar e desenha as marcações — sem clicar em nada. Digite o objetivo (ex.: onde clico pra abrir as configurações?) e clique aqui (ou envie: perguntas de \"onde clico\" entram no Guia sozinhas).",
        onclick: () => void host.runGuide(input),
      },
      icon(ICONS.spark, 13),
      h("span", null, "Guia"),
    );
    const input = h("input", {
      type: "text",
      placeholder: "Pergunte algo ou onde clicar…",
      class: "composer-input prompt-input",
      autocomplete: "off",
    }) as HTMLInputElement;
    host.setPromptInput(input);
    input.addEventListener("input", () => host.syncTypingHold());
    // Free voice: one tap listens, the transcript is sent as a chat command.
    const micBtn = h(
      "button",
      {
        class: "composer-btn composer-mic prompt-mic",
        type: "button",
        title: "Falar com o Dump (voz grátis do sistema — sem chave de API)",
        "aria-label": "Falar com o Dump",
        onclick: () => host.toggleMic(),
      },
      icon(ICONS.mic, 15),
    );
    const send = h(
      "button",
      {
        class: "composer-send",
        type: "button",
        title: "Enviar",
        "aria-label": "Enviar",
        onclick: () => void host.sendPrompt(input),
      },
      icon(ICONS.arrowUp, 15, 2.4),
    );
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void host.sendPrompt(input);
      }
    });
    const composer = h("div", { class: "composer" }, input, micBtn, screenBtn, guideBtn, send);

    // ── Meta line: who answers (left) · conversation + model (right) ────────
    const modeTag = h("span", { class: "prompt-mode" }, "");
    const sessionTag = h("span", { class: "prompt-session" }, "");
    const workTag = h("span", { class: "prompt-work" }, h("i", { class: "prompt-work-dot" }), "trabalhando");
    // Hands-free loop: listen → send → read the answer aloud → listen again.
    const voiceBtn = h(
      "button",
      {
        class: "prompt-voice",
        type: "button",
        title: "Conversar por voz: ouve, responde em voz alta e volta a ouvir (grátis, sem chave)",
        onclick: () => host.toggleConversation(),
      },
      icon(ICONS.mic, 11),
      h("span", null, "Conversar"),
    );
    const newBtn = h(
      "button",
      {
        class: "prompt-new",
        type: "button",
        title: "Começar uma conversa nova",
        onclick: () => host.newConversation(),
      },
      "Nova conversa",
    );
    // Model picker: "Automático" rotates by request difficulty; or pin one model.
    const modelSel = h("select", { class: "prompt-model", title: "Modelo do chat" }) as HTMLSelectElement;
    modelSel.append(h("option", { value: AUTO_MODEL }, "Automático"));
    const groups: Record<string, HTMLOptGroupElement> = {};
    for (const m of CHAT_MODELS) {
      let group = groups[m.tier];
      if (!group) {
        group = document.createElement("optgroup");
        group.label =
          m.tier === "free"
            ? m.limited
              ? "Grátis (com limite de uso)"
              : "Grátis (sem limite)"
            : m.tier === "limited"
              ? "Com limite (OpenCode Go)"
              : "Pago";
        groups[m.tier] = group;
        modelSel.append(group);
      }
      group.append(h("option", { value: m.id }, m.name));
    }
    modelSel.addEventListener("change", () => {
      State.settings.chatModel = modelSel.value;
      State.notify();
    });
    const metaLeft = h("div", { class: "prompt-meta-left" }, voiceBtn, modeTag, sessionTag, workTag);
    const metaRight = h("div", { class: "prompt-meta-right" }, newBtn, modelSel);
    const meta = h("div", { class: "prompt-meta" }, metaLeft, metaRight);

    const body = h("div", { class: "stack prompt-stack" }, alertEl, ctxChips, log, composer, meta);
    const el = h("div", { class: "view prompt" }, h("div", { class: "card" }, body));
    const sync = () => {
      const direct = State.settings.opencodeMode !== "api";
      const ctx = State.promptContext;
      const hasFile = ctx?.kind === "file";
      ctxChips.replaceChildren();
      if (hasFile && ctx) {
        fileChipLabel.textContent = ctx.name;
        ctxChips.append(fileChip);
      }
      if (host.screenShot) {
        screenChipLabel.textContent = `Tela ${host.screenShot.width}×${host.screenShot.height}`;
        ctxChips.append(screenChip);
      }
      ctxChips.style.display = ctxChips.childElementCount ? "" : "none";

      modeTag.textContent = direct ? "OpenCode local" : "OpenCode Go (API)";
      modeTag.title = direct
        ? "Usando o OpenCode instalado neste PC, sem chave de API"
        : "Usando a chave da API OpenCode Go";
      const sid = direct ? host.opencodeSessionId : "";
      sessionTag.textContent = sid ? `#${sid.slice(-6)}` : "";
      sessionTag.title = sid ? `Sessão OpenCode ${sid}` : "";
      sessionTag.style.display = sid ? "" : "none";
      workTag.style.display = host.opencodeStreaming ? "" : "none";
      newBtn.style.display = State.chatHistory.length > 0 && !host.opencodeStreaming ? "" : "none";
      // Pilot Phase A: screen capture attaches to the next ask.
      screenBtn.classList.toggle("on", !!host.screenShot);
      screenBtn.disabled = host.capturingScreen || host.opencodeStreaming;
      screenBtn.title = host.capturingScreen
        ? "Capturando tela…"
        : host.screenShot
          ? "Captura anexada — clique para trocar"
          : "Captura a tela atual e anexa ao próximo pedido (escolhe um modelo que enxerga imagens)";
      guideBtn.disabled = host.capturingScreen || host.opencodeStreaming;

      // Free voice controls: mic (one command) and "Conversar" (hands-free loop).
      const voicePhase = host.voicePhase;
      const voiceSupported = recognitionAvailable();
      micBtn.disabled = host.opencodeStreaming && voicePhase === "idle";
      micBtn.classList.toggle("on", voicePhase === "listening" || voicePhase === "speaking");
      micBtn.classList.toggle("listening", voicePhase === "listening");
      micBtn.classList.toggle("speaking", voicePhase === "speaking");
      micBtn.replaceChildren(icon(voicePhase === "listening" ? ICONS.stop : ICONS.mic, 15));
      micBtn.title =
        voicePhase === "listening"
          ? "Parar de ouvir e enviar o que foi dito"
          : voicePhase === "speaking"
            ? "Parar de falar"
            : voiceSupported
              ? "Falar com o Dump (voz grátis do sistema — sem chave de API)"
              : "Reconhecimento de voz indisponível neste WebView";
      voiceBtn.disabled = host.opencodeStreaming && voicePhase === "idle";
      voiceBtn.classList.toggle("on", host.voiceConversation);
      voiceBtn.classList.toggle("listening", host.voiceConversation && voicePhase === "listening");
      const voiceLabel = voiceBtn.querySelector("span");
      if (voiceLabel) {
        voiceLabel.textContent = host.voiceConversation
          ? voicePhase === "listening"
            ? "Ouvindo…"
            : voicePhase === "speaking"
              ? "Falando…"
              : "Conversar"
          : "Conversar";
      }
      voiceBtn.title = host.voiceConversation
        ? "Parar a conversa por voz"
        : "Conversar por voz: ouve, responde em voz alta e volta a ouvir (grátis, sem chave)";

      const setting = State.settings.chatModel || AUTO_MODEL;
      const manual = setting !== AUTO_MODEL ? modelById(setting) : undefined;
      modelSel.value = manual ? manual.id : AUTO_MODEL;
      modelSel.disabled = host.opencodeStreaming;
      modelSel.title = manual
        ? `${manual.name} — ${tierLabel(manual.tier, manual.limited)}. ${manual.note}`
        : "Automático: usa o OpenCode Go (Beam Contributor / SubQ Savant 1.4) quando disponível no seu OpenCode; sem OpenCode Go, usa o modelo grátis DeepSeek V4.1 Flash (texto e imagens, com limite diário).";

      const alert = State.chatAlert;
      alertEl.style.display = alert ? "" : "none";
      if (alert) {
        alertEl.classList.toggle("error", alert.kind === "error");
        alertEl.classList.toggle("ok", alert.kind === "ok");
        alertIcon.textContent = alert.kind === "ok" ? "✓" : "!";
        alertText.textContent = alert.text;
      }

      log.replaceChildren();
      const emptyChat = State.chatHistory.length === 0;
      log.classList.toggle("empty", emptyChat);
      if (emptyChat) {
        log.append(
          h(
            "div",
            { class: "chat-empty" },
            direct ? "O que você quer fazer?" : "O que você quer perguntar?",
          ),
        );
        // With an alert or attachment chips on screen the card is already dense:
        // keep the empty state to one calm line so nothing gets squeezed out.
        if (!alert && !host.screenShot && ctxChips.childElementCount === 0) {
          log.append(
            h(
              "div",
              { class: "chat-empty-sub" },
              "Peça direto — mensagens, e-mails, agenda — ou pergunte onde clicar.",
            ),
          );
        }
      }
      for (const m of State.chatHistory) {
        const row = h("div", { class: `chat-msg ${m.role}` });
        row.append(h("span", { class: "role" }, m.role === "user" ? "Você" : "Dump"));
        const shown = m.role === "assistant" ? stripModelArtifacts(m.text) : m.text;
        if (shown) row.append(document.createTextNode(shown));
        log.append(row);
      }
      if (host.opencodeStreaming) {
        // One "working" line, always the last row: the old code painted it on
        // every assistant bubble, so past replies looked busy too.
        const thinking = h("div", { class: "chat-thinking" });
        thinking.append(h("span", { class: "role" }, "Dump"));
        thinking.append(h("span", { class: "chat-activity" }, host.activity || "Pensando"));
        thinking.append(h("span", { class: "typing" }, h("i"), h("i"), h("i")));
        log.append(thinking);
      }
      log.scrollTop = log.scrollHeight;
      // Input stays enabled while waiting so you can type the next message;
      // only the send button locks until the current turn finishes.
      send.disabled = host.opencodeStreaming;
      input.placeholder =
        voicePhase === "listening"
          ? "Ouvindo… fale agora"
          : host.opencodeStreaming
            ? direct
              ? "OpenCode respondendo…"
              : "OpenCode Go respondendo…"
            : "Pergunte algo ou onde clicar…";
    };
    return { el, sync };
}
