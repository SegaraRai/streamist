import { untrack } from "svelte";

import type { Answer } from "./answer.svelte.ts";
import type { Load, Loadable } from "./load.ts";

/** Maximum number of unsubscribed cache entries retained for instant back-navigation. */
const KEPT = 8;

/** Reactive handle to a cached request result; call `useKept` to subscribe and trigger loading. */
export interface Kept<T, Part = never> extends Loadable<T, Part> {
  /** Subscribes to the entry and keeps it fresh until the returned cleanup function is called. Must be called inside an effect. */
  hold(): () => void;
}

/**
 * Cache storing one shared entry per request key, deduplicating concurrent requests and retaining
 * recently used entries.
 */
export class Answers<Request, A extends Answer<unknown, unknown>> {
  readonly #make: (request: Request) => A;
  /** LRU-ordered map (most recently used last); replaced immutably to notify reactive lookups. */
  #kept = $state.raw<ReadonlyMap<string, A>>(new Map());
  #last = $state.raw<A | null>(null);

  constructor(make: (request: Request) => A) {
    this.#make = make;
  }

  /** Returns the cached entry for `request`, if present. */
  known(request: Request): A | undefined {
    return this.#kept.get(JSON.stringify(request));
  }

  /** Returns the cached entry for `request`, creating it if absent. Must not be called inside derived computations because it mutates state. */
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

  /** Prefetches `request` if not already cached. */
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

  /** Invalidates all cached entries. */
  outdate(): void {
    for (const answer of untrack(() => this.#kept).values()) {
      answer.outdate();
    }
  }

  /** Returns all cached entries, most recently used first. */
  get all(): readonly A[] {
    return [...this.#kept.values()].toReversed();
  }

  /** Active subscribers plus the most recently subscribed entry. */
  get shown(): readonly A[] {
    return this.all.filter((answer) => answer.held || answer === this.#last);
  }

  #tidy(): void {
    const idle = [...this.#kept].filter(([, answer]) => !answer.held && answer !== this.#last);
    const dropped = new Set<string>();
    // Prefetching does not evict previously rendered entries.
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

/** Creates a lazy handle for `request` in `answers`; the cache entry is allocated on subscription. */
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

/** Subscribes to `kept` for the lifetime of the component (null is a no-op). Call during component initialization. */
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
