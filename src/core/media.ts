// Now playing: the system media session (Spotify, browser, VLC…) mirrored in
// the island. The Rust side owns the session and the volume; this keeps the
// last snapshot, sends the commands and tells the UI when it changed.

import { Bridge } from "./bridge";

export interface MediaState {
  running: boolean;
  title: string;
  artist: string;
  album: string;
  playing: boolean;
  /** Seconds, true at positionAt (Unix ms). */
  position: number;
  positionAt: number;
  duration: number;
  source: string;
  volume: number;
  muted: boolean;
}

export type MediaCommand = "playPause" | "next" | "previous" | "stop" | "seek";
export type VolumeCommand = "up" | "down" | "mute" | "set";

const listeners = new Set<() => void>();

function notify() {
  for (const cb of listeners) cb();
}

export const Media = {
  state: null as MediaState | null,
  /** Cover of the current track as a data URL ("" when there is none). */
  artwork: "",
  initialized: false,

  subscribe(cb: () => void): () => void {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await Bridge.onEvent<MediaState>("media-state", (state) => {
      this.state = state;
      notify();
    });
    await Bridge.onEvent<{ key: string; dataUrl: string }>("media-artwork", (art) => {
      this.artwork = art.dataUrl;
      notify();
    });
    const state = await Bridge.mediaState();
    if (state) {
      this.state = state;
      notify();
    }
  },

  /** Where the track is right now, in seconds (the backend anchors it). */
  position(): number {
    const state = this.state;
    if (!state) return 0;
    if (!state.playing) return state.position;
    const moved = state.position + Math.max(0, Date.now() - state.positionAt) / 1000;
    return state.duration > 0 ? Math.min(state.duration, moved) : moved;
  },

  /** 0…1 for the progress bar. */
  progress(): number {
    const state = this.state;
    if (!state || state.duration <= 0) return 0;
    return Math.min(1, Math.max(0, this.position() / state.duration));
  },

  /** "Título · Artista", or "" when nothing is playing. */
  label(): string {
    const state = this.state;
    if (!state?.running) return "";
    return [state.title, state.artist].filter(Boolean).join(" · ");
  },

  async control(command: MediaCommand, value?: number): Promise<boolean> {
    return Bridge.mediaControl(command, value);
  },

  async volume(command: VolumeCommand, value?: number): Promise<boolean> {
    return Bridge.mediaVolume(command, value);
  },
};
