import { untrack } from "svelte";

/** The answer about one subject at a time. Those that another subject has outrun are dropped. */
export class Answer<S, T> {
  readonly #ask: (subject: S) => Promise<T>;
  #generation = 0;

  /** Null until the answer arrives. */
  value = $state.raw<T | null>(null);
  /** What went wrong, or null. */
  failure = $state.raw<unknown>(null);

  constructor(ask: (subject: S) => Promise<T>) {
    this.#ask = ask;
  }

  /** Forgets the last answer and asks about `subject`, or about nothing if it is null. */
  async about(subject: S | null): Promise<void> {
    this.#generation += 1;
    const generation = this.#generation;
    this.value = null;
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
 * Asks about `subject` whenever it changes; null asks nothing. Call it while a component
 * initializes.
 */
export function useAnswer<S, T>(
  subject: () => S | null,
  ask: (subject: S) => Promise<T>,
): Pick<Answer<S, T>, "value" | "failure"> {
  const answer = new Answer(ask);
  const asked = $derived(subject());

  $effect(() => {
    const about = asked;
    untrack(() => {
      void answer.about(about);
    });
    return () => {
      // An answer that comes after the component is gone has nobody to tell.
      void answer.about(null);
    };
  });

  return answer;
}
