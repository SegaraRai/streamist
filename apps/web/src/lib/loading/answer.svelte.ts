import { untrack } from "svelte";

import type { Load } from "./load.ts";
import { Turns, type ReportFailure } from "./turns.svelte.ts";

/**
 * Cached response for a single request. Refreshes automatically when invalidated while at least one
 * consumer is subscribed.
 */
export abstract class Answer<T, Part = never> {
  protected readonly turns: Turns;
  #begun = false;
  #wasHeld = false;
  /** Number of active subscribers. */
  #holders = $state(0);

  constructor(onfail?: ReportFailure) {
    this.turns = new Turns((error) => {
      // Ignore prefetch errors; the request will be retried when a consumer subscribes.
      if (this.held) {
        onfail?.(error);
      }
    });
  }

  abstract get state(): Load<T, Part>;

  /** Starts fetching the data. `turns` has not been started yet. */
  protected abstract read(): void;

  /** Called when the last subscriber unsubscribes. */
  protected released(): void {}

  get held(): boolean {
    return this.#holders > 0;
  }

  /** Whether this entry has ever been subscribed to (not only prefetched). */
  get wasHeld(): boolean {
    return this.#wasHeld;
  }

  /** Triggers a fetch if one has not been started yet. */
  begin(): void {
    if (!this.#begun) {
      this.refresh();
    }
  }

  refresh(): void {
    untrack(() => {
      this.#begun = true;
      this.turns.start();
      this.read();
    });
  }

  /** Same as `refresh()`, triggered by an explicit user action. */
  retry(): void {
    this.refresh();
  }

  /** Marks the entry as populated externally (e.g. from SSR) so no fetch is needed. */
  protected settle(): void {
    this.#begun = true;
    this.turns.settle();
  }

  /** Whether a fetch has been initiated or is unnecessary. */
  get begun(): boolean {
    return this.#begun;
  }

  /** Subscribes to this entry until the returned cleanup function is called. Must be called inside an effect. */
  hold(): () => void {
    untrack(() => {
      this.#holders += 1;
      this.#wasHeld = true;
      if (!this.#begun || this.turns.failed || this.turns.outdated) {
        this.refresh();
      }
    });
    return () => {
      untrack(() => {
        this.#holders -= 1;
        if (this.#holders === 0) {
          this.released();
        }
      });
    };
  }

  /** Marks the cached data stale; re-fetches immediately if subscribed, or on next subscription. */
  outdate(): void {
    untrack(() => {
      this.turns.outdate();
      if (this.held) {
        this.refresh();
      }
    });
  }
}
