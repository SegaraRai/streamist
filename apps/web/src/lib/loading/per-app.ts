import type { AppState } from "#lib/state.svelte.ts";

/**
 * Lazily creates and caches a shared instance scoped to the active account and profile, decoupling
 * `AppState` from page-specific stores. Call during component initialization (not inside derived
 * computations).
 */
export function perApp<T>(make: (app: AppState) => T): (app: AppState) => T {
  const made = new WeakMap<AppState, { value: T }>();
  return (app) => {
    let known = made.get(app);
    if (!known) {
      known = {
        value: make(app),
      };
      made.set(app, known);
    }
    return known.value;
  };
}
