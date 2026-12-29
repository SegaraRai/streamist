import { untrack } from "svelte";

import type { Load } from "./load.ts";
import { Turns, type ReportFailure } from "./turns.svelte.ts";

/**
 * The answer to one request, which is kept while things change. What shows it holds it, and it is
 * read again when it is outdated, for as long as something does.
 */
export abstract class Answer<T, Part = never> {
  protected readonly turns: Turns;
  #begun = false;
  #wasHeld = false;
  /** How many components show it. */
  #holders = $state(0);

  constructor(onfail?: ReportFailure) {
    this.turns = new Turns((error) => {
      // What was read ahead fails silently: it is read again once it is shown.
      if (this.held) {
        onfail?.(error);
      }
    });
  }

  abstract get state(): Load<T, Part>;

  /** Reads it. `turns` has not started yet. */
  protected abstract read(): void;

  /** Called once nothing shows it any more. */
  protected released(): void {}

  get held(): boolean {
    return this.#holders > 0;
  }

  /** Whether it was ever shown, rather than only read ahead. */
  get wasHeld(): boolean {
    return this.#wasHeld;
  }

  /** Has it read unless it ever was. */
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

  /** The same, where a person asks for it. */
  retry(): void {
    this.refresh();
  }

  /** Notes that it came another way, so that it need not be read. */
  protected settle(): void {
    this.#begun = true;
    this.turns.settle();
  }

  /** Whether it was asked for, or need not be. */
  get begun(): boolean {
    return this.#begun;
  }

  /** Keeps it up to date until the returned function is called. Call it in an effect. */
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

  /** Notes that what it tells about changed. Unless it is held, it is read when it is held again. */
  outdate(): void {
    untrack(() => {
      this.turns.outdate();
      if (this.held) {
        this.refresh();
      }
    });
  }
}
