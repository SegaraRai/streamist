import { untrack } from "svelte";

import type { Load, Reading } from "./load.ts";

/** Callback invoked when a request fails. */
export type ReportFailure = (error: unknown) => void;

/**
 * Coordinates groups ("turns") of async requests where each new turn aborts and ignores the results
 * and errors of previous turns.
 */
export class Turns {
  readonly #onfail: ReportFailure | undefined;
  #abort = new AbortController();
  #underWay = $state(0);
  #failure = $state.raw<{ error: unknown } | null>(null);
  /** Whether the underlying data changed since the current turn started. */
  #outdated = $state(false);
  #answered = $state(false);

  constructor(onfail?: ReportFailure) {
    this.#onfail = onfail;
  }

  /** Number of in-flight requests in the current turn. */
  get underWay(): number {
    return this.#underWay;
  }

  /** Whether the current turn has a recorded failure. */
  get failed(): boolean {
    return this.#failure !== null;
  }

  /** Whether the data was invalidated since the current turn started. */
  get outdated(): boolean {
    return this.#outdated;
  }

  /** Pending or failed status of the current turn when no data is available. */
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

  /** Refresh status for an existing value from the current or a previous turn. */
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

  /** Marks the current turn stale without aborting it; the caller decides when to start a new turn. */
  outdate(): void {
    this.#outdated = true;
  }

  /** Aborts all in-flight requests and begins a new turn. */
  start(): void {
    this.#abort.abort();
    this.#abort = new AbortController();
    this.#outdated = false;
    this.#answered = false;
    this.#underWay = 0;
    this.#failure = null;
  }

  /** Begins a new turn that is already settled (e.g. seeded externally). */
  settle(): void {
    this.start();
    this.#answered = true;
  }

  /**
   * Runs `request` within the current turn and passes its result to `done` if the turn is still
   * active. Reactive reads inside `request` before the first await are tracked, but turn state is
   * untracked.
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

/** Delays for `milliseconds` or until aborted, used to debounce requests while typing. */
export function rest(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    });
  });
}
