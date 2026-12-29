import { PART_LIST_LENGTH } from "@streamist/core/library-part";

/**
 * Fallback viewport height (px) used during SSR before client measurement (4K unscaled height).
 * Extra rows below the actual viewport are trimmed once the browser measures.
 */
export const UNMEASURED_VIEWPORT = 2160;

/** Maximum card columns that fit the widest viewport, matching PART_LIST_LENGTH. */
export const MAX_COLUMNS = 12;

/*
 * Virtual lists render once before measurement. During hydration this must match the SSR count;
 * lists mounted after hydration use actual viewport size to avoid over-rendering and trimming.
 */
let hydrated = false;

/** Marks client hydration complete so subsequently mounted lists use real viewport dimensions. */
export function endHydration() {
  hydrated = true;
}

/** Whether what is made now is not part of the page that the server rendered. */
export function isHydrated(): boolean {
  return hydrated;
}

/** Returns the initial viewport height used before a virtual row list is measured. */
export function firstViewportHeight(): number {
  return hydrated ? globalThis.innerHeight : UNMEASURED_VIEWPORT;
}

/** Returns the initial card count drawn before a grid is measured (one row after hydration). */
export function firstCardCount(): number {
  return hydrated ? MAX_COLUMNS : PART_LIST_LENGTH;
}
