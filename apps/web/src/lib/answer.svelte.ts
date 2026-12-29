import { untrack } from "svelte";

/** The answer about one subject at a time. Those that another subject has outrun are dropped. */
export class Answer<S, T> {
  readonly #ask: (subject: S) => Promise<T>;
  #generation = 0;
  #subject: S | null = null;

  /** Null until the answer arrives. */
  value = $state.raw<T | null>(null);
  /** What went wrong, or null. */
  failure = $state.raw<unknown>(null);

  constructor(ask: (subject: S) => Promise<T>) {
    this.#ask = ask;
  }

  /**
   * Asks about `subject`, or about nothing if it is null. The last answer is forgotten, unless it
   * was about the same: then it stays until the new one is there.
   */
  async about(subject: S | null): Promise<void> {
    this.#generation += 1;
    const generation = this.#generation;
    if (subject !== this.#subject) {
      this.value = null;
    }
    this.#subject = subject;
    this.failure = null;
    if (subject === null) {
      return;
    }

    try {
      const answer = await this.#ask(subject);
      if (generation === this.#generation) {
        this.value = answer;
      }
    } catch (error) {
      if (generation === this.#generation) {
        this.failure = error;
      }
    }
  }
}

/**
 * Asks about `subject` whenever it changes, and again whenever `version` does; null asks nothing.
 * Call it while a component initializes.
 */
export function useAnswer<S, T>(
  subject: () => S | null,
  ask: (subject: S) => Promise<T>,
  version?: () => unknown,
): Pick<Answer<S, T>, "value" | "failure"> {
  const answer = new Answer(ask);
  const asked = $derived(subject());

  $effect(() => {
    const about = asked;
    version?.();
    untrack(() => {
      void answer.about(about);
    });
  });

  // An answer that comes after the component is gone has nobody to tell.
  $effect(() => () => {
    void answer.about(null);
  });

  return answer;
}
