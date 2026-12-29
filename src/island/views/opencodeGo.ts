// OpenCode Go view: 5-hour, weekly and monthly limits + 7-day consumption.
import { ICONS, h, icon } from "../../core/dom";
import {
  formatCompact,
  formatResetIn,
  formatUpdatedAgo,
  formatUsd,
  goPercent,
  goTotalTokens,
  goWindowTone,
  type GoTone,
  type OpencodeGoUsage,
} from "../../core/opencodeGo";
import type { ViewHost } from "./types";

/** What the OpenCode Go view needs from the island shell. */
export interface OpencodeGoContext {
  loadOpencodeGo(force?: boolean): void;
  openGoConsole(): void;
  showSettings(): void;
  /** Read live: sync() runs after these fields change. */
  readonly usage: OpencodeGoUsage | null;
  readonly loading: boolean;
  readonly refreshError: string | null;
}

export function buildOpencodeGoView(ctx: OpencodeGoContext): ViewHost {
    type MeterKey = "rolling" | "weekly" | "monthly";
    interface MeterRefs {
      key: MeterKey;
      wrap: HTMLElement;
      value: HTMLElement;
      chip: HTMLElement;
      fill: HTMLElement;
      reset: HTMLElement;
    }

    const badge = h("span", { class: "go-badge", "data-tone": "ok" }, h("i"), h("span", null, "Ativo"));
    const refreshBtn = h(
      "button",
      {
        class: "go-icon-btn",
        type: "button",
        title: "Atualizar usos e limites",
        "aria-label": "Atualizar usos e limites",
        onclick: (e: Event) => {
          e.stopPropagation();
          void ctx.loadOpencodeGo(true);
        },
      },
      icon(ICONS.refresh, 13, 1.9),
    );
    const openBtn = h(
      "button",
      {
        class: "go-icon-btn",
        type: "button",
        title: "Abrir o painel do OpenCode Go",
        "aria-label": "Abrir o painel do OpenCode Go",
        onclick: (e: Event) => {
          e.stopPropagation();
          void ctx.openGoConsole();
        },
      },
      icon(ICONS.arrowUpRight, 13, 1.9),
    );
    const head = h(
      "div",
      { class: "go-head" },
      h(
        "div",
        { class: "go-head-title" },
        icon(ICONS.gauge, 15, 1.9),
        h("span", { class: "title go-title" }, "OpenCode Go"),
      ),
      h("div", { class: "go-head-actions" }, badge, refreshBtn, openBtn),
    );

    const makeMeter = (key: MeterKey, label: string, hint: string): MeterRefs => {
      const value = h("span", { class: "go-pct" }, "—");
      const chip = h("span", { class: "go-chip" });
      const fill = h("i", { class: "go-fill" });
      const reset = h("span", { class: "go-reset" });
      const wrap = h(
        "div",
        { class: "go-meter", title: hint, "data-tone": "ok" },
        h("div", { class: "go-meter-top" }, h("span", { class: "go-label" }, label), chip),
        h("div", { class: "go-meter-val" }, value, h("span", { class: "go-pct-unit" }, "usado")),
        h("div", { class: "go-bar" }, fill),
        reset,
      );
      return { key, wrap, value, chip, fill, reset };
    };
    const meters: MeterRefs[] = [
      makeMeter("rolling", "5 horas", "Janela móvel de 5 horas"),
      makeMeter("weekly", "Semana", "Semana corrente (reinicia segunda-feira, 00:00 UTC)"),
      makeMeter("monthly", "Mês", "Ciclo mensal de cobrança"),
    ];
    const metersEl = h("div", { class: "go-meters" }, ...meters.map((m) => m.wrap));
    const footLeft = h("span", { class: "go-foot-left" });
    const footRight = h("span", { class: "go-foot-right" });
    const foot = h("div", { class: "go-foot" }, footLeft, footRight);
    const main = h("div", { class: "go-main" }, head, metersEl, foot);

    const emptyTitle = h("div", { class: "go-empty-title" });
    const emptySub = h("div", { class: "go-empty-sub" });
    const primaryLabel = h("span", null, "Abrir configurações");
    const secondaryLabel = h("span", null, "Tentar de novo");
    const emptyPrimary = h("button", { class: "btn primary go-btn", type: "button" }, primaryLabel);
    const emptySecondary = h("button", { class: "btn secondary go-btn", type: "button" }, secondaryLabel);
    let primaryAction: (() => void) | null = null;
    let secondaryAction: (() => void) | null = null;
    emptyPrimary.addEventListener("click", (e) => {
      e.stopPropagation();
      primaryAction?.();
    });
    emptySecondary.addEventListener("click", (e) => {
      e.stopPropagation();
      secondaryAction?.();
    });
    const empty = h(
      "div",
      { class: "go-empty" },
      h("div", { class: "go-empty-icon" }, icon(ICONS.gauge, 17, 1.8)),
      h("div", { class: "go-empty-copy" }, emptyTitle, emptySub),
      h("div", { class: "go-empty-actions" }, emptyPrimary, emptySecondary),
    );

    const body = h("div", { class: "go-body" }, main, empty);
    const card = h("div", { class: "card" }, body);
    const el = h("div", { class: "view opencodeGo" }, card);

    const sync = () => {
      const now = Date.now();
      const data = ctx.usage;
      const ok = !!data?.ok && !!data.usage;
      const loading = ctx.loading;
      el.classList.toggle("loading", loading);
      refreshBtn.classList.toggle("spin", loading);
      refreshBtn.disabled = loading;
      main.style.display = ok ? "flex" : "none";
      empty.style.display = ok ? "none" : "flex";

      if (ok && data?.usage) {
        const usage = data.usage;
        let worst: GoTone = "ok";
        for (const m of meters) {
          const w = usage[m.key];
          const pct = goPercent(w);
          const tone = goWindowTone(w?.status ?? "ok", pct);
          if (tone === "limit") worst = "limit";
          else if (tone === "warn" && worst === "ok") worst = "warn";
          m.wrap.dataset.tone = tone;
          m.value.textContent = `${pct}%`;
          m.fill.style.width = `${pct}%`;
          const chip =
            tone === "limit"
              ? w?.status === "rate-limited"
                ? "Limite atingido"
                : "100%"
              : tone === "warn"
                ? "Perto do limite"
                : "";
          m.chip.textContent = chip;
          m.chip.style.display = chip ? "" : "none";
          m.reset.textContent = formatResetIn(w?.resetsAt, now);
        }
        badge.dataset.tone = worst;
        const badgeLabel = badge.querySelector("span");
        if (badgeLabel) {
          badgeLabel.textContent = worst === "limit" ? "Limite atingido" : worst === "warn" ? "Atenção" : "Ativo";
        }

        const hasDaily = data.days.length > 0 || data.week.requests > 0 || data.today.requests > 0;
        footLeft.classList.toggle("go-foot-err", !!ctx.refreshError);
        if (ctx.refreshError) {
          footLeft.textContent = `Sem atualização: ${ctx.refreshError}`;
          footLeft.title = data.error ?? "";
        } else if (hasDaily) {
          const orders = data.today.requests === 1 ? "pedido" : "pedidos";
          const todayText = `Hoje: ${formatUsd(data.today.cost)} · ${data.today.requests} ${orders} · ${formatCompact(goTotalTokens(data.today))} tokens`;
          const weekText = data.week.requests > 0 ? ` · 7 dias: ${formatUsd(data.week.cost)}` : "";
          footLeft.textContent = todayText + weekText;
          footLeft.title = `${data.today.requests} pedidos hoje; ${data.week.requests} nos últimos 7 dias`;
        } else {
          footLeft.textContent = data.source ? `Fonte: ${data.source}` : data.account ?? "";
          footLeft.title = data.account ?? "";
        }
        footRight.textContent = formatUpdatedAgo(data.fetchedAt, now);
        footRight.classList.toggle("stale", !!ctx.refreshError);
        return;
      }

      badge.dataset.tone = "muted";
      const kind = data?.errorKind ?? null;
      const busy = loading;
      emptyPrimary.style.display = "";
      emptySecondary.style.display = "none";
      primaryAction = null;
      secondaryAction = null;
      if (!data && busy) {
        emptyTitle.textContent = "Consultando o OpenCode Go…";
        emptySub.textContent = "Buscando seus limites de uso.";
        primaryLabel.textContent = "Consultando…";
        emptyPrimary.style.display = "none";
      } else if (kind === "no-token") {
        emptyTitle.textContent = "Conecte o OpenCode Go";
        emptySub.textContent =
          "Salve sua API key em Configurações para acompanhar aqui os limites de 5 horas, semana e mês.";
        primaryLabel.textContent = "Abrir configurações";
        primaryAction = () => ctx.showSettings();
      } else if (kind === "auth") {
        emptyTitle.textContent = "Chave do OpenCode Go recusada";
        emptySub.textContent = data?.error ?? "Revise sua chave do OpenCode Go nas configurações.";
        primaryLabel.textContent = busy ? "Consultando…" : "Tentar de novo";
        primaryAction = () => void ctx.loadOpencodeGo(true);
        secondaryLabel.textContent = "Abrir configurações";
        secondaryAction = () => ctx.showSettings();
        emptySecondary.style.display = "";
      } else if (kind === "network") {
        emptyTitle.textContent = "Sem conexão com o OpenCode Go";
        emptySub.textContent = data?.error ?? "Verifique a internet e tente de novo.";
        primaryLabel.textContent = busy ? "Consultando…" : "Tentar de novo";
        primaryAction = () => void ctx.loadOpencodeGo(true);
      } else {
        emptyTitle.textContent = "Não consegui consultar o OpenCode Go";
        emptySub.textContent = data?.error ?? "Tente novamente em instantes.";
        primaryLabel.textContent = busy ? "Consultando…" : "Tentar de novo";
        primaryAction = () => void ctx.loadOpencodeGo(true);
      }
      emptyPrimary.disabled = busy || !primaryAction;
    };
    return { el, sync };
}
