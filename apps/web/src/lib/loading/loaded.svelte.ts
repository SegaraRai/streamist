import { untrack } from "svelte";

import type { Load, Loadable } from "./load.ts";
import { Turns } from "./turns.svelte.ts";

interface LoadOptions<T> {
  /** Whether to retain the previous value while loading the next one; if false, clears immediately. */
  keep?: boolean;
  /** Callback invoked with each resolved value, including after `retry`. */
  done?: (value: T) => void;
}

/** Reactive container for a reloadable async value, ignoring responses from superseded requests. */
export class Loaded<T> implements Loadable {
  readonly #turns = new Turns();
  #held = $state.raw<{ value: T } | null>(null);
  #again = $state.raw<(() => Promise<void>) | null>(null);

  /** Initializes with an existing `value` (e.g. from SSR) if non-null. */
  constructor(value: T | null = null) {
    this.#held = value === null ? null : { value };
  }

  readonly #state = $derived.by((): Load<T> => {
    if (this.#held) {
      return this.#turns.stateOf(this.#held.value);
    }
    return this.#again
      ? this.#turns.reading
      : {
          status: "idle",
        };
  });

  get state(): Load<T> {
    return this.#state;
  }

  load(
    request: (signal: AbortSignal) => Promise<T>,
    { keep = true, done }: LoadOptions<T> = {},
  ): Promise<void> {
    if (!keep) {
      this.#held = null;
    }
    const again = () => {
      this.#turns.start();
      return this.#turns.ask(request, (value) => {
        this.#held = {
          value,
        };
        done?.(value);
      });
    };
    this.#again = again;
    return again();
  }

  retry(): void {
    void untrack(() => this.#again)?.();
  }

  /** Sets the value directly from an external source, cancelling any in-flight request. */
  set(value: T): void {
    this.#turns.settle();
    this.#held = {
      value,
    };
  }

  /** Clears the current value and cancels any in-flight request. */
  clear(): void {
    this.#turns.start();
    this.#held = null;
    this.#again = null;
  }
}

/**
 * Calls `ask(subject)` whenever `subject` changes (clearing when null). Must be called during
 * component initialization.
 */
export function useLoaded<S, T>(
  subject: () => S | null,
  ask: (subject: S) => Promise<T>,
): Loaded<T> {
  const loaded = new Loaded<T>();
  const asked = $derived(subject());

  $effect(() => {
    const about = asked;
    untrack(() => {
      if (about === null) {
        loaded.clear();
      } else {
        void loaded.load(() => ask(about), {
          // Clear the previous subject's value so stale data is not shown for the new subject.
          keep: false,
        });
      }
    });
  });

  // Cancel in-flight requests when the component unmounts.
  $effect(() => () => {
    loaded.clear();
  });

  return loaded;
}
