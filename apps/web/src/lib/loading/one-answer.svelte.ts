import { untrack } from "svelte";

import { Answer } from "./answer.svelte.ts";
import type { Kept } from "./answers.svelte.ts";
import type { Load } from "./load.ts";
import { rest } from "./turns.svelte.ts";

export type Ask<T> = (signal: AbortSignal) => Promise<T>;

interface Options {
  /**
   * Whether it is told of all that changes it. Otherwise it is read again whenever it is shown again,
   * and shows what it was until then.
   */
  followed?: boolean;
  /** Lets this many milliseconds pass once it is outdated, so that many changes are read once. */
  pause?: number;
}

/** The answer to a request that is read as a whole. */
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

  /** Takes a value that came another way, such as with the page, in place of what is under way. */
  set(value: T): void {
    this.settle();
    this.show(value);
  }

  /** Takes what became of its value, if it has one. */
  change(edit: (value: T) => T): void {
    const taken = untrack(() => this.#taken);
    if (taken) {
      this.set(edit(taken.value));
    }
  }

  /** Shows `value` until it is read. */
  protected show(value: T): void {
    this.#taken = {
      value,
    };
  }

  /** Reads it again. Resolves once that is through, also where it failed. */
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

  /** Shows what `ask` answers. */
  protected answer(ask: Ask<T>): Promise<void> {
    this.#reading = this.turns.ask(ask, (value) => {
      this.show(value);
    });
    return this.#reading;
  }
}
