import type { Answer } from "./answer.svelte.ts";

type Follower = Pick<Answer<unknown>, "outdate">;

/** Cached answers that are read again, if anything shows them, once what they are about changes. */
export class Followers {
  readonly #followers = new Set<Follower>();

  /** Invalidates `answer` on every change until the returned cleanup function is called. */
  follow(answer: Follower): () => void {
    this.#followers.add(answer);
    return () => {
      this.#followers.delete(answer);
    };
  }

  changed(): void {
    for (const answer of this.#followers) {
      answer.outdate();
    }
  }
}
