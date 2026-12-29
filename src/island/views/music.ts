// Music player view: cover, track, progress (click to seek), controls, volume.
import { ICONS, h, icon } from "../../core/dom";
import { Media } from "../../core/media";
import type { ViewContext, ViewHost } from "./types";

export function buildMusicView(ctx: ViewContext): ViewHost {
  const cover = h("img", { class: "mu-cover", alt: "" });
  const note = h("div", { class: "mu-note" }, icon(ICONS.music, 20, 1.5));
  const title = h("div", { class: "mu-title" }, "Nada tocando agora.");
  const artist = h("div", { class: "mu-artist" });
  const album = h("div", { class: "mu-album" });
  const source = h("span", { class: "mu-source" });
  const fill = h("i", { class: "mu-fill" });
  const bar = h("div", { class: "mu-bar", title: "Clique para avançar" }, fill);
  const elapsed = h("span", { class: "mu-time" }, "0:00");
  const total = h("span", { class: "mu-time" }, "0:00");
  const play = h(
    "button",
    { class: "mu-btn mu-play", type: "button", title: "Tocar", onclick: () => void Media.control("playPause") },
    icon(ICONS.play, 16, 1.7),
  );
  const prev = h(
    "button",
    { class: "mu-btn", type: "button", title: "Anterior", onclick: () => void Media.control("previous") },
    icon(ICONS.skipBack, 14, 1.8),
  );
  const next = h(
    "button",
    { class: "mu-btn", type: "button", title: "Próxima", onclick: () => void Media.control("next") },
    icon(ICONS.skipNext, 14, 1.8),
  );
  const mute = h(
    "button",
    { class: "mu-vol-icon", type: "button", title: "Silenciar", onclick: () => void Media.volume("mute") },
    icon(ICONS.soundOn, 14, 1.6),
  );
  const volume = h("input", { class: "mu-volume", type: "range", min: "0", max: "100", step: "1" });
  volume.addEventListener("input", () => void Media.volume("set", Number(volume.value)));

  bar.addEventListener("click", (e: MouseEvent) => {
    const state = Media.state;
    if (!state || state.duration <= 0) return;
    const rect = bar.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    void Media.control("seek", frac * state.duration);
  });

  const back = h(
    "button",
    { class: "mu-back", onclick: () => ctx.collapse(), title: "Fechar" },
    icon(ICONS.chevronLeft, 9, 2.6),
    h("span", null, "Música"),
  );
  const head = h("div", { class: "mu-head" }, back, source);
  const meta = h("div", { class: "mu-meta" }, title, artist, album);
  const main = h("div", { class: "mu-main" }, cover, note, meta);
  const times = h("div", { class: "mu-times" }, elapsed, total);
  const progress = h("div", { class: "mu-progress" }, bar, times);
  const controls = h(
    "div",
    { class: "mu-controls" },
    prev,
    play,
    next,
    h("div", { class: "mu-vol" }, mute, volume),
  );
  const empty = h(
    "div",
    { class: "mu-empty" },
    "Nenhum player tocando agora. Abra o Spotify, o navegador ou outro app de música.",
  );
  const body = h("div", { class: "mu-body" }, head, main, progress, controls);
  const card = h("div", { class: "card" }, body, empty);
  const el = h("div", { class: "view music" }, card);

  const time = (secs: number) => {
    const s = Math.max(0, Math.round(secs));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };

  const sync = () => {
    const state = Media.state;
    const on = !!state?.running;
    el.classList.toggle("on", on);
    empty.style.display = on ? "none" : "flex";
    body.style.display = on ? "flex" : "none";
    if (!state) return;
    source.textContent = state.source ? state.source.replace(/\.exe$/i, "") : "";
    if (!on) return;
    title.textContent = state.title || "Sem título";
    artist.textContent = state.artist;
    album.textContent = state.album;
    const art = Media.artwork;
    cover.style.display = art ? "block" : "none";
    note.style.display = art ? "none" : "flex";
    if (art && cover.src !== art) cover.src = art;
    play.replaceChildren(icon(state.playing ? ICONS.pause : ICONS.play, 16, 1.7));
    play.title = state.playing ? "Pausar" : "Tocar";
    fill.style.width = `${(Media.progress() * 100).toFixed(1)}%`;
    elapsed.textContent = time(Media.position());
    total.textContent = time(state.duration);
    if (document.activeElement !== volume) volume.value = String(state.volume);
    mute.replaceChildren(icon(state.muted || state.volume === 0 ? ICONS.soundOff : ICONS.soundOn, 14, 1.6));
    mute.title = state.muted ? "Desmutar" : "Silenciar";
  };
  return { el, sync };
}
