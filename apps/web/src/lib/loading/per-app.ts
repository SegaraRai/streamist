import type { AppState } from "#lib/state.svelte.ts";

/**
 * Keeps what `make` makes for as long as the app shows the same account and profile, for all pages
 * alike. It is made when it is first asked for, so that `AppState` need not know what each page reads.
 * Ask while a component initializes: nothing that is derived follows what it makes itself.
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
