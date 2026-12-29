// Update card: current version, latest release notes and the check button.
import { h } from "../../core/dom";
import { State } from "../../core/state";
import type { UpdateStatus } from "../../core/update";
import type { ViewHost } from "./types";

/** What the update view needs from the island shell. */
export interface UpdateContext {
  updateAction(): void;
  collapse(): void;
  /** Read live: sync() runs after the check changes it. */
  readonly status: UpdateStatus;
}

export function buildUpdateView(ctx: UpdateContext): ViewHost {
  const title = h("div", { class: "title" }, "Atualizações");
  const line = h("div", { class: "sub update-line" }, "");
  const notes = h("div", { class: "update-notes" });
  const primary = h(
    "button",
    { class: "btn primary", onclick: () => void ctx.updateAction() },
    h("span", null, "Verificar agora"),
  );
  const close = h("button", { class: "btn secondary", onclick: () => ctx.collapse() }, h("span", null, "Fechar"));
  const body = h(
    "div",
    { class: "stack update-stack" },
    title,
    line,
    notes,
    h("div", { class: "actions" }, primary, close),
  );
  const card = h("div", { class: "card" }, body);
  const el = h("div", { class: "view update" }, card);

  const sync = () => {
    const s = ctx.status;
    let text = `Versão atual ${__APP_VERSION__}.`;
    let notesText = "";
    let label = "Verificar agora";
    switch (s.phase) {
      case "checking":
        text = "Verificando atualizações…";
        label = "Verificando…";
        break;
      case "uptodate":
        text = `Você está na versão mais recente (${__APP_VERSION__}).`;
        break;
      case "available":
        text = `Nova versão ${s.latest?.version ?? "?"} disponível (atual ${__APP_VERSION__}).`;
        notesText = s.latest?.notes?.trim() ?? "";
        label = "Baixar atualização";
        break;
      case "error":
        text = `Não foi possível verificar: ${s.error}`;
        break;
      default:
        if (!State.settings.updateRepo.trim()) {
          text = `Versão atual ${__APP_VERSION__}. Configure o repositório (owner/repo) nas configurações.`;
        }
    }
    line.textContent = text;
    notes.textContent = notesText;
    notes.style.display = notesText ? "block" : "none";
    primary.replaceChildren(h("span", null, label));
    primary.disabled = s.phase === "checking";
  };
  return { el, sync };
}
