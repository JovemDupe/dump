// GitHub view: contribution heatmap with hover/click details.
import { ICONS, h, icon } from "../../core/dom";
import {
  GRID_WEEKS,
  activityHeader,
  contributionColor,
  lastWeeks,
  weekColumn,
  type ContributionDay,
} from "../../core/github";
import { State } from "../../core/state";
import type { ViewContext, ViewHost } from "./types";

export function buildGithubView(ctx: ViewContext): ViewHost {
  const right = h("span", { class: "gh-head-right" });
  const back = h(
    "button",
    { class: "gh-back", onclick: () => ctx.collapse(), title: "Fechar" },
    icon(ICONS.chevronLeft, 9, 2.6),
    h("span", null, "GitHub"),
  );
  const head = h("div", { class: "gh-detail-head" }, back, right);
  const grid = h("div", { class: "gh-grid" });
  const empty = h(
    "div",
    { class: "gh-empty" },
    "Sem dados do GitHub ainda. Configure o token nas configurações.",
  );
  const body = h("div", { class: "gh-body" }, head, grid, empty);
  const card = h("div", { class: "card" }, body);
  const el = h("div", { class: "view github" }, card);

  let renderedKey = "";
  let hovered: ContributionDay | null = null;
  let picked: ContributionDay | null = null;

  const refreshHead = () => {
    const stats = State.githubLoaded ? State.githubStats : null;
    right.textContent = activityHeader(State.githubActivity, stats, hovered ?? picked);
  };

  const sync = () => {
    const activity = State.githubActivity;
    const key = activity ? `${activity.fetchedAt}|${activity.total}|${activity.weeks.length}` : "";
    if (key !== renderedKey) {
      renderedKey = key;
      hovered = null;
      picked = null;
      grid.replaceChildren();
      if (activity) {
        for (const week of lastWeeks(activity, GRID_WEEKS)) {
          const column = h("div", { class: "gh-week" });
          for (const day of weekColumn(week)) {
            if (!day) {
              column.append(h("i", { class: "gh-cell empty" }));
              continue;
            }
            const cell = h("i", { class: "gh-cell" });
            cell.style.background = contributionColor(day.level);
            cell.addEventListener("mouseenter", () => {
              hovered = day;
              refreshHead();
            });
            cell.addEventListener("mouseleave", () => {
              hovered = null;
              refreshHead();
            });
            cell.addEventListener("click", () => {
              picked = picked?.date === day.date ? null : day;
              refreshHead();
            });
            column.append(cell);
          }
          grid.append(column);
        }
      }
    }
    grid.style.display = activity ? "flex" : "none";
    empty.style.display = activity ? "none" : "block";
    refreshHead();
  };
  return { el, sync };
}
