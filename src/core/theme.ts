/**
 * Mascot body tint.
 *
 * The eyes are drawn light on the dark island, but on a light island they nearly
 * vanish. Reading the media query on demand keeps the tint in sync when the user
 * switches the system theme with the app already open.
 */
const TINT_DARK = "#e6e9ee";
const TINT_LIGHT = "#232529";

export function botTint(): string {
  const light = window.matchMedia?.("(prefers-color-scheme: light)")?.matches;
  return light ? TINT_LIGHT : TINT_DARK;
}
