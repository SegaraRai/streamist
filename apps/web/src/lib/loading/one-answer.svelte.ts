import { untrack } from "svelte";

import { Answer } from "./answer.svelte.ts";
import type { Kept } from "./answers.svelte.ts";
import type { Load } from "./load.ts";
import { rest } from "./turns.svelte.ts";

export type Ask<T> = (signal: AbortSignal) => Promise<T>;

interface Options {
  /**
   * Whether external invalidation covers all changes. If false, re-fetches on every re-mount while
   * showing cached data in the meantime.
   */
  followed?: boolean;
  /** Debounce delay (ms) after invalidation to coalesce rapid changes into a single fetch. */
  pause?: number;
}

/** Cached result for a non-paginated request. */
export class OneAnswer<T> extends Answer<T> implements Kept<T> {
  readonly #ask: Ask<T>;
  readonly #followed: boolean;
  readonly #pause: number;
  #taken = $state.raw<{ value: T } | null>(null);
  #reading: Promise<void> = Promise.resolve();
  #pauses = false;

  constructor(ask: Ask<T>, { followed = false, pause = 0 }: Options = {}) {
    super();
    this.#ask = ask;
    this.#followed = followed;
    this.#pause = pause;
  }

  get state(): Load<T> {
    if (this.#taken) {
      return this.turns.stateOf(this.#taken.value);
    }
    return this.turns.underWay > 0 || this.turns.failed
      ? this.turns.reading
      : {
          status: "idle",
        };
  }

  /** Sets the value from an external source (such as SSR), cancelling any in-flight request. */
  set(value: T): void {
    this.settle();
    this.show(value);
  }

  /** Updates the cached value in place if one is currently loaded. */
  change(edit: (value: T) => T): void {
    const taken = untrack(() => this.#taken);
    if (taken) {
      this.set(edit(taken.value));
    }
  }

  /** Displays `value` as partial data until the request resolves. */
  protected show(value: T): void {
    this.#taken = {
      value,
    };
  }

  /** Refreshes the value. Resolves when the request settles, even on failure. */
  async load(): Promise<void> {
    this.refresh();
    await this.#reading;
  }

  override outdate(): void {
    this.#pauses = this.#taken !== null;
    super.outdate();
    this.#pauses = false;
  }

  protected override released(): void {
    if (!this.#followed) {
      this.turns.outdate();
    }
  }

  protected read(): void {
    const pause = this.#pauses ? this.#pause : 0;
    void this.answer(async (signal) => {
      if (pause > 0) {
        await rest(pause, signal);
      }
      return this.#ask(signal);
    });
  }

  /** Runs `ask` in the current turn and stores its result. */
  protected answer(ask: Ask<T>): Promise<void> {
    this.#reading = this.turns.ask(ask, (value) => {
      this.show(value);
    });
    return this.#reading;
  }
}
