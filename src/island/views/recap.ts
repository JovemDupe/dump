// Weekly recap: activity of the previous week, falling back to the current one.
import { h } from "../../core/dom";
import { pillCatalog } from "../../config/pills";
import {
  currentWeekStart,
  formatCount,
  formatDuration,
  loadRecapTurns,
  previousWeekStart,
  summarize,
  weekRangeLabel,
} from "../../core/recap";
import type { ViewContext, ViewHost } from "./types";

export function buildRecapView(ctx: ViewContext): ViewHost {
  const range = h("div", { class: "recap-range" }, "");
  const head = h("div", { class: "recap-head" }, h("div", { class: "title" }, "Resumo semanal"), range);
  const chips = h("div", { class: "recap-chips" });
  const meta = h("div", { class: "recap-meta" });
  const empty = h("div", { class: "recap-empty" }, "Nenhuma atividade registrada na semana passada.");
  const close = h("button", { class: "btn secondary", onclick: () => ctx.collapse() }, h("span", null, "Fechar"));

  const vals: Record<string, HTMLElement> = {};
  const chipDefs: [string, string][] = [
    ["time", "Tempo"],
    ["sessions", "Sessões"],
    ["files", "Arquivos"],
    ["lines", "Linhas"],
    ["cmds", "Comandos"],
    ["asks", "Perguntas"],
  ];
  for (const [key, label] of chipDefs) {
    const v = h("span", { class: "v" }, "0");
    vals[key] = v;
    chips.append(h("div", { class: "recap-chip" }, v, h("span", { class: "l" }, label)));
  }

  const body = h(
    "div",
    { class: "stack recap-stack" },
    head,
    chips,
    meta,
    empty,
    h("div", { class: "actions" }, close),
  );
  const card = h("div", { class: "card" }, body);
  const el = h("div", { class: "view recap" }, card);

  const catalog = pillCatalog();
  const agentName = (id: string) => catalog.find((p) => p.id === id)?.name ?? id;

  const sync = () => {
    const turns = loadRecapTurns();
    let weekStart = previousWeekStart();
    let summary = summarize(turns, weekStart);
    // Fresh installs have no history for last week yet: fall back to this week.
    if (summary.sessionCount === 0) {
      const cur = currentWeekStart();
      const curSum = summarize(turns, cur);
      if (curSum.sessionCount > 0) {
        weekStart = cur;
        summary = curSum;
      }
    }
    const has = summary.sessionCount > 0;
    range.textContent = weekRangeLabel(weekStart);
    vals.time.textContent = formatDuration(summary.totalMinutes);
    vals.sessions.textContent = String(summary.sessionCount);
    vals.files.textContent = String(summary.filesChanged);
    vals.lines.textContent =
      summary.linesAdded + summary.linesRemoved > 0
        ? `+${formatCount(summary.linesAdded)} −${formatCount(summary.linesRemoved)}`
        : "0";
    vals.cmds.textContent = String(summary.commandsRun);
    vals.asks.textContent = String(summary.questions);
    chips.style.display = has ? "grid" : "none";
    empty.style.display = has ? "none" : "block";
    meta.replaceChildren();
    if (!has) return;
    const line = (label: string, value: string) => {
      meta.append(h("div", { class: "recap-meta-line" }, h("span", { class: "k" }, label), h("span", { class: "n" }, value)));
    };
    if (summary.topAgent) line("Agente top", agentName(summary.topAgent));
    if (summary.topProject) line("Projeto top", summary.topProject);
    if (summary.busiestDay) line("Dia mais ativo", summary.busiestDay);
    line("Maior sessão", formatDuration(summary.longestSessionMinutes));
  };
  return { el, sync };
}
