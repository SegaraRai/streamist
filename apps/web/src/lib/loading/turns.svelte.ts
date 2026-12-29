import { untrack } from "svelte";

import type { Load, Reading } from "./load.ts";

/** Told of requests that failed. */
export type ReportFailure = (error: unknown) => void;

/**
 * Keeps requests that supersede each other apart. Those of a turn belong together, and the next turn
 * outruns them: they are aborted, and neither what they answer nor how they fail counts any more.
 */
export class Turns {
  readonly #onfail: ReportFailure | undefined;
  #abort = new AbortController();
  #underWay = $state(0);
  #failure = $state.raw<{ error: unknown } | null>(null);
  /** Whether what is asked about changed since the turn started. */
  #outdated = $state(false);
  #answered = $state(false);

  constructor(onfail?: ReportFailure) {
    this.#onfail = onfail;
  }

  /** How many requests of the turn are still to answer. */
  get underWay(): number {
    return this.#underWay;
  }

  /** Whether the last answers of the turn were failures. */
  get failed(): boolean {
    return this.#failure !== null;
  }

  /** Whether what the turn asks about changed since it started. */
  get outdated(): boolean {
    return this.#outdated;
  }

  /** What is under way or went wrong in the turn, if it did not answer. */
  get reading(): Reading {
    return this.#failure
      ? {
          status: "failed",
          error: this.#failure.error,
        }
      : {
          status: "loading",
        };
  }

  /** What there is of a value that an answer brought, in this turn or before. */
  stateOf<T>(value: T): Load<T> {
    return {
      status: "ready",
      value,
      refresh:
        this.#failure || (this.#underWay > 0 && !this.#answered)
          ? this.reading
          : this.#answered && !this.#outdated
            ? null
            : {
                status: "due",
              },
    };
  }

  /** Notes that what is asked about changed. The turn goes on; it is for its owner to start another. */
  outdate(): void {
    this.#outdated = true;
  }

  /** Outruns the requests that are under way. */
  start(): void {
    this.#abort.abort();
    this.#abort = new AbortController();
    this.#outdated = false;
    this.#answered = false;
    this.#underWay = 0;
    this.#failure = null;
  }

  /** Starts a turn whose answer is there already. */
  settle(): void {
    this.start();
    this.#answered = true;
  }

  /**
   * Has `done` take the answer of `request`, unless the turn is over by then. An effect that calls
   * this follows what `request` reads before it waits, but not the state of the turn.
   */
  async ask<T>(
    request: (signal: AbortSignal) => Promise<T>,
    done: (answer: T) => void,
  ): Promise<void> {
    const { signal } = this.#abort;
    const count = (by: 1 | -1) => {
      this.#underWay = untrack(() => this.#underWay) + by;
    };
    count(1);
    let answer;
    try {
      answer = await request(signal);
    } catch (error) {
      if (!signal.aborted) {
        count(-1);
        this.#failure = {
          error,
        };
        this.#onfail?.(error);
      }
      return;
    }
    if (signal.aborted) {
      return;
    }
    count(-1);
    if (this.#underWay === 0) {
      this.#failure = null;
      this.#answered = true;
    }
    done(answer);
  }
}

/** Waits this long, or until the turn is over: a request that starts with it lets typing rest. */
export function rest(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    });
  });
}
