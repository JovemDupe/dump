// Shared types for the island views extracted out of island.ts.

export interface ViewHost {
  el: HTMLElement;
  sync?(): void;
}

/**
 * What a view needs from the island shell. Kept explicit and tiny so views can
 * be tested or previewed without constructing the whole Island.
 */
export interface ViewContext {
  collapse(): void;
}
