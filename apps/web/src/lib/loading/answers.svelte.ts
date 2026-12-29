import { browser } from "$app/env";
import { untrack } from "svelte";

import type { Answer } from "./answer.svelte.ts";
import type { Load, Loadable } from "./load.ts";

/** Answers kept that nothing shows, so that returning to one shows it at once. */
const KEPT = 8;

/** What a page shows of the answer to a request, whoever answers it. */
export interface Kept<T, Part = never> extends Loadable<T, Part> {
  /** What there is. Taking it has it read if it never was. */
  readonly state: Load<T, Part>;
  /** The same without having it read. */
  readonly known: Load<T, Part>;
  /** Has it read, before anything shows it. */
  ahead(): void;
  /** Keeps it up to date until the returned function is called. Call it in an effect. */
  hold(): () => void;
}

/**
 * Keeps one answer for each request, for all that show it: those that ask at the same time share it,
 * and returning to one shows it at once.
 */
export class Answers<Request, A extends Answer<unknown, unknown>> {
  readonly #make: (request: Request) => A;
  /** Those held last come last. Replaced as a whole, for those that looked one up. */
  #kept = $state.raw<ReadonlyMap<string, A>>(new Map());
  #last = $state.raw<A | null>(null);

  constructor(make: (request: Request) => A) {
    this.#make = make;
  }

  /** The answer to `request`, if there is one. */
  known(request: Request): A | undefined {
    return this.#kept.get(JSON.stringify(request));
  }

  /** The same, but it is made if there is none. Nothing that is derived may call this. */
  of(request: Request): A {
    return untrack(() => {
      const key = JSON.stringify(request);
      let answer = this.#kept.get(key);
      if (!answer) {
        answer = this.#make(request);
        this.#kept = new Map(this.#kept).set(key, answer);
      }
      return answer;
    });
  }

  /**
   * Has `request` answered if it never was. It may be called where something is derived. Nothing may
   * change there, and what is made there is not followed, so all that waits until it is through.
   */
  ask(request: Request): void {
    if (browser && !this.known(request)?.begun) {
      queueMicrotask(() => {
        this.of(request).begin();
        this.#tidy();
      });
    }
  }

  hold(request: Request): () => void {
    return untrack(() => {
      const answer = this.of(request);
      const key = JSON.stringify(request);
      const kept = new Map(this.#kept);
      kept.delete(key);
      this.#kept = kept.set(key, answer);
      this.#last = answer;
      const release = answer.hold();
      this.#tidy();
      return release;
    });
  }

  /** Notes that what all of them tell about changed. */
  outdate(): void {
    for (const answer of untrack(() => this.#kept).values()) {
      answer.outdate();
    }
  }

  /** All that are kept, those held last first. */
  get all(): readonly A[] {
    return [...this.#kept.values()].toReversed();
  }

  /** Those that are held, and the one that was held last. */
  get shown(): readonly A[] {
    return this.all.filter((answer) => answer.held || answer === this.#last);
  }

  #tidy(): void {
    const idle = [...this.#kept].filter(([, answer]) => !answer.held && answer !== this.#last);
    const dropped = new Set<string>();
    // Reading ahead does not drop what was shown.
    for (const wasHeld of [true, false]) {
      const alike = idle.filter(([, answer]) => answer.wasHeld === wasHeld);
      for (const [key] of alike.slice(0, Math.max(0, alike.length - KEPT))) {
        dropped.add(key);
      }
    }
    if (dropped.size > 0) {
      this.#kept = new Map([...this.#kept].filter(([key]) => !dropped.has(key)));
    }
  }
}

/** Shows `kept` while the component is there; null asks for nothing. Call it while one initializes. */
export function useKept<T, Part>(kept: () => Kept<T, Part> | null): Loadable<T, Part> {
  const answer = $derived(kept());
  const state = $derived<Load<T, Part>>(
    answer?.state ?? {
      status: "idle",
    },
  );

  $effect(() => {
    const shown = answer;
    return untrack(() => shown?.hold());
  });

  return {
    get state() {
      return state;
    },
    retry(): void {
      answer?.retry();
    },
  };
}
