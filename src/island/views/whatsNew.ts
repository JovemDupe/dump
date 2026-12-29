// "Novidades" card: the highlights list shown after an update.
import { h } from "../../core/dom";
import type { ViewContext, ViewHost } from "./types";

export function buildWhatsNewView(ctx: ViewContext): ViewHost {
  const highlights = [
    "Controles de mídia na ilha (player, volume e atalhos globais Ctrl+Alt)",
    "OpenCode Go: usos e limites direto na ilha",
    "Ambientes múltiplos com setas laterais na ilha expandida",
    "Chat mostra o que o OpenCode está fazendo durante o streaming",
    "Integrações: OpenCode e GitHub (contribuições)",
    "Hooks para Claude Code / OpenCode (aprovações e perguntas na ilha)",
    "WhatsApp direto com busca de contato e envio em segundo plano",
    "Upload de arquivos por arrastar e soltar com progresso",
    "Mochi no desktop, arrasto com gelatina e modo claro/escuro automático",
    "Testes automatizados do parser de comandos e da geometria da ilha",
  ];
  const list = h("div", { class: "whats-new-list" });
  for (const item of highlights) {
    list.append(h("div", { class: "whats-new-item" }, h("span", { class: "whats-new-bullet" }, "•"), h("span", null, item)));
  }
  const closeBtn = h("button", { class: "btn primary", onclick: () => ctx.collapse() }, h("span", null, "Entendi"));
  const header = h("div", { class: "text-col" },
    h("div", { class: "title" }, "Novidades do Dump"),
    h("div", { class: "sub" }, `Versão ${__APP_VERSION__} — veja o que mudou.`),
  );
  const body = h("div", { class: "stack whats-new-stack" }, header, list, h("div", { class: "actions" }, closeBtn));
  const card = h("div", { class: "card" }, body);
  const el = h("div", { class: "view whatsNew" }, card);
  return { el, sync() {} };
}
