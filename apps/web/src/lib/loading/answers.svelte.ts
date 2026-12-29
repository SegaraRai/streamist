import { untrack } from "svelte";

import type { Answer } from "./answer.svelte.ts";
import type { Load, Loadable } from "./load.ts";

/** Answers kept that nothing shows, so that returning to one shows it at once. */
const KEPT = 8;

/** What a page shows of the answer to a request, whoever answers it. `useKept` has it read. */
export interface Kept<T, Part = never> extends Loadable<T, Part> {
  /** Has it read, and kept up to date until the returned function is called. Call it in an effect. */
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

  /** The same, but it is made if there is none. What is derived cannot call this, as that changes state. */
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

  /** Has `request` answered if it never was, before anything shows it. */
  ahead(request: Request): void {
    this.of(request).begin();
    this.#tidy();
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

/** The answer to `request` among `answers`, for a page to show. It is made once it is held. */
export class Asked<Request, A extends Answer<T, Part>, T, Part = never> implements Kept<T, Part> {
  protected readonly answers: Answers<Request, A>;
  protected readonly request: Request;

  constructor(answers: Answers<Request, A>, request: Request) {
    this.answers = answers;
    this.request = request;
  }

  get state(): Load<T, Part> {
    return (
      this.answers.known(this.request)?.state ?? {
        status: "idle",
      }
    );
  }

  retry(): void {
    this.answers.of(this.request).retry();
  }

  hold(): () => void {
    return this.answers.hold(this.request);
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
