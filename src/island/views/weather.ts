// Weather view: current conditions, the next hours and the week, for the city
// the person pinned. Open-Meteo needs no key, so the only setup is picking a
// city once — the island then keeps the icon and the temperature in the tab bar.
import { Bridge } from "../../core/bridge";
import { ICONS, h, icon } from "../../core/dom";
import { State } from "../../core/state";
import {
  WEATHER_ICONS,
  describePlace,
  formatHour,
  formatTemp,
  formatWeekday,
  isStale,
  weatherLook,
  type WeatherPlace,
  type WeatherReport,
  type WeatherUnit,
} from "../../core/weather";
import type { ViewContext, ViewHost } from "./types";

function unit(): WeatherUnit {
  return State.settings.weatherUnit === "f" ? "f" : "c";
}

function pinned(): WeatherPlace | null {
  try {
    const raw = State.settings.weatherPlace;
    if (!raw) return null;
    const place = JSON.parse(raw) as WeatherPlace;
    return typeof place?.latitude === "number" && typeof place?.longitude === "number" ? place : null;
  } catch {
    return null;
  }
}

function pin(place: WeatherPlace) {
  State.settings.weatherPlace = JSON.stringify(place);
  State.persistSettings();
}

export function buildWeatherView(ctx: ViewContext): ViewHost {
  const cityEl = h("span", { class: "wx-city" }, "Clima");
  const unitBtn = h("button", { class: "wx-unit", title: "Trocar a unidade" }, "°C");
  const back = h(
    "button",
    { class: "wx-back", onclick: () => ctx.collapse(), title: "Fechar" },
    icon(ICONS.chevronLeft, 9, 2.6),
  );
  const head = h("div", { class: "wx-head" }, back, cityEl, unitBtn);

  const nowEl = h("div", { class: "wx-now" });
  const hoursEl = h("div", { class: "wx-hours" });
  const daysEl = h("div", { class: "wx-days" });
  const statusEl = h("div", { class: "wx-status" });
  const searchEl = h("div", { class: "wx-search" });

  const body = h("div", { class: "wx-body" }, nowEl, hoursEl, daysEl, statusEl, searchEl);
  const card = h("div", { class: "card wx-card" }, head, body);
  const el = h("div", { class: "view weather" }, card);

  let inflight = false;

  const paintStatus = (text: string, retry: boolean, locate: boolean) => {
    statusEl.replaceChildren(h("p", null, text));
    const actions = h("div", { class: "wx-actions" });
    if (locate) {
      actions.append(
        h(
          "button",
          { class: "btn secondary", onclick: () => void locateByIp() },
          "Usar minha localização",
        ),
      );
    }
    if (retry && pinned()) {
      actions.append(
        h("button", { class: "btn ghost", onclick: () => void load(true) }, "Tentar de novo"),
      );
    }
    actions.append(
      h("button", { class: "btn ghost", onclick: () => openSearch() }, "Buscar cidade"),
    );
    statusEl.append(actions);
  };

  const openSearch = () => {
    searchEl.replaceChildren();
    const input = h("input", {
      class: "wx-input",
      type: "search",
      placeholder: "Cidade (ex.: São Paulo)",
      autocomplete: "off",
    }) as HTMLInputElement;
    const results = h("div", { class: "wx-results" });
    const close = h(
      "button",
      { class: "wx-search-close", title: "Cancelar", onclick: () => searchEl.replaceChildren() },
      icon(ICONS.xmark, 10, 2.4),
    );
    searchEl.append(h("div", { class: "wx-search-row" }, input, close), results);
    input.focus();

    let seq = 0;
    const search = async () => {
      const query = input.value.trim();
      if (query.length < 2) {
        results.replaceChildren();
        return;
      }
      const mine = ++seq;
      results.replaceChildren(h("p", { class: "wx-hint" }, "Buscando…"));
      const found = await Bridge.weatherSearch(query);
      if (mine !== seq) return;
      results.replaceChildren();
      if (!found.length) {
        results.append(h("p", { class: "wx-hint" }, "Nenhuma cidade com esse nome."));
        return;
      }
      for (const place of found) {
        results.append(
          h(
            "button",
            {
              class: "wx-result",
              onclick: () => {
                pin(place);
                searchEl.replaceChildren();
                void load(true);
              },
            },
            h("strong", null, place.name),
            h("span", null, describePlace(place)),
          ),
        );
      }
    };
    input.addEventListener("input", () => void search());
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") searchEl.replaceChildren();
    });
  };

  const locateByIp = async () => {
    paintStatus("Descobrindo sua cidade…", false, false);
    const place = await Bridge.weatherLocate();
    if (!place) {
      paintStatus("Não consegui descobrir a cidade. Escolha uma abaixo.", false, false);
      return;
    }
    pin(place);
    void load(true);
  };

  const paint = (report: WeatherReport) => {
    statusEl.replaceChildren();
    searchEl.replaceChildren();
    const u = unit();
    const look = weatherLook(report.now.code, report.now.isDay);
    cityEl.textContent = report.place.name;

    nowEl.replaceChildren(
      h("div", { class: "wx-now-icon" }, icon(WEATHER_ICONS[look.key], 34, 1.7)),
      h(
        "div",
        { class: "wx-now-text" },
        h("div", { class: "wx-temp" }, formatTemp(report.now.temperature, u)),
        h("div", { class: "wx-label" }, look.label),
        h("div", { class: "wx-feels" }, `Sensação de ${formatTemp(report.now.feelsLike, u)}`),
      ),
    );

    hoursEl.replaceChildren(
      h(
        "div",
        { class: "wx-hours-row" },
        ...report.hours.slice(0, 6).map((hour, index) =>
          h(
            "div",
            { class: index === 0 ? "wx-hour now" : "wx-hour" },
            h("span", { class: "wx-hour-at" }, formatHour(hour.at)),
            icon(WEATHER_ICONS[weatherLook(hour.code, true).key], 15, 1.9),
            h("span", { class: "wx-hour-temp" }, formatTemp(hour.temperature, u)),
            hour.rain >= 0.2 ? h("span", { class: "wx-hour-rain" }, `${Math.round(hour.rain * 10) / 10} mm`) : null,
          ),
        ),
      ),
    );

    const rows: (HTMLElement | null)[] = [
      ...report.days.slice(0, 5).map((day, index) =>
        h(
          "div",
          { class: `wx-day${index === 0 ? " today" : ""}` },
          h("span", { class: "wx-day-name" }, index === 0 ? "Hoje" : formatWeekday(day.date)),
          icon(WEATHER_ICONS[weatherLook(day.code, true).key], 14, 2),
          h("span", { class: "wx-day-temp" }, `${formatTemp(day.max, u)}  ${formatTemp(day.min, u)}`),
        ),
      ),
    ];
    daysEl.replaceChildren(...(rows.filter((row): row is HTMLElement => row !== null)));
  };

  const load = async (force = false) => {
    const place = pinned();
    if (!place) {
      cityEl.textContent = "Clima";
      nowEl.replaceChildren();
      hoursEl.replaceChildren();
      daysEl.replaceChildren();
      paintStatus("Escolha uma cidade para ver a previsão.", false, true);
      return;
    }
    if (!force && State.weather && !isStale(State.weather)) {
      paint(State.weather);
      return;
    }
    if (inflight) return;
    inflight = true;
    statusEl.replaceChildren(h("p", { class: "wx-hint" }, "Carregando a previsão…"));
    const report = await Bridge.weatherReport(place);
    inflight = false;
    if (!report) {
      paintStatus("Sem conexão com a previsão do tempo agora.", true, false);
      return;
    }
    State.weather = report;
    paint(report);
    State.notify();
  };

  const sync = () => {
    unitBtn.textContent = unit() === "f" ? "°F" : "°C";
    unitBtn.onclick = () => {
      State.settings.weatherUnit = unit() === "f" ? "c" : "f";
      State.persistSettings();
      unitBtn.textContent = unit() === "f" ? "°F" : "°C";
      if (State.weather) paint(State.weather);
    };
    void load();
  };

  return { el, sync };
}
