import { untrack } from "svelte";

import type { Load, Loadable } from "./load.ts";
import { Turns } from "./turns.svelte.ts";

interface LoadOptions<T> {
  /** Whether the last value stays until the new one is there; otherwise it is forgotten at once. */
  keep?: boolean;
  /** Takes each new value, also after `retry`. */
  done?: (value: T) => void;
}

/** One value that is read, and read again. Only the request that was made last counts. */
export class Loaded<T> implements Loadable {
  readonly #turns = new Turns();
  #held = $state.raw<{ value: T } | null>(null);
  #again = $state.raw<(() => Promise<void>) | null>(null);

  /** Starts with `value`, such as one that the page came with, unless that is null. */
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

  /** Takes a value that came another way, in place of what is under way. */
  set(value: T): void {
    this.#turns.settle();
    this.#held = {
      value,
    };
  }

  /** Forgets the value, and what is under way. */
  clear(): void {
    this.#turns.start();
    this.#held = null;
    this.#again = null;
  }
}

/**
 * Reads what `ask` tells about `subject` whenever that changes, and again whenever `version` does;
 * null asks nothing. Call it while a component initializes.
 */
export function useLoaded<S, T>(
  subject: () => S | null,
  ask: (subject: S) => Promise<T>,
  version?: () => unknown,
): Loaded<T> {
  const loaded = new Loaded<T>();
  const asked = $derived(subject());
  let last: S | null = null;

  $effect(() => {
    const about = asked;
    version?.();
    untrack(() => {
      if (about === null) {
        loaded.clear();
      } else {
        void loaded.load(() => ask(about), {
          // What was known of another subject would only mislead.
          keep: about === last,
        });
      }
      last = about;
    });
  });

  // An answer that comes after the component is gone has nobody to tell.
  $effect(() => () => {
    loaded.clear();
  });

  return loaded;
}
