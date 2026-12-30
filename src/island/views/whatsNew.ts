// "Novidades" card: the highlights list shown after an update.
import { h } from "../../core/dom";
import type { ViewContext, ViewHost } from "./types";

export function buildWhatsNewView(ctx: ViewContext): ViewHost {
  const highlights = [
    "Os olhos agora ficam felizes só de vez em quando: o padrão voltou a ser o de dois retângulos abertos",
    "O clima chegou: a aba mostra o ícone e a temperatura, e abre a previsão das próximas horas e dos próximos 7 dias",
    "O Mochi solta do cursor: depois de arrastar ele para fora da ilha, ele para onde você soltou",
    "O aviso de que o Dump está pensando agora aparece só no fim da conversa, com animação",
    "Os olhos ganharam humor: feliz, pensativo, confuso, bravo, com sono e surpreso",
    "Abrir junto com o sistema no Windows, no Linux e no macOS",
  ];
  const list = h("div", { class: "whats-new-list" });
  for (const item of highlights) {
    list.append(h("div", { class: "whats-new-item" }, h("span", { class: "whats-new-bullet" }, "•"), h("span", null, item)));
  }
  const closeBtn = h("button", { class: "btn primary", onclick: () => ctx.collapse() }, h("span", null, "Entendi"));
  const header = h("div", { class: "text-col" },
    h("div", { class: "title" }, "Novidades do Dump"),
    h("div", { class: "sub" }, `Versão ${__APP_VERSION__}. Veja o que mudou.`),
  );
  const body = h("div", { class: "stack whats-new-stack" }, header, list, h("div", { class: "actions" }, closeBtn));
  const card = h("div", { class: "card" }, body);
  const el = h("div", { class: "view whatsNew" }, card);
  return { el, sync() {} };
}
