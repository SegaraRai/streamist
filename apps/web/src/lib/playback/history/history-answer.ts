import type { PlaySummary } from "@streamist/core/playback";
import { untrack } from "svelte";

import { failureOf, shown } from "#lib/loading/load.ts";
import { OneAnswer } from "#lib/loading/one-answer.svelte.ts";
import { perApp } from "#lib/loading/per-app.ts";
import type { AppState } from "#lib/state.svelte.ts";

import { getPlays } from "./history.ts";

/** The latest plays, as far back as they were read. */
export interface Plays {
  plays: readonly PlaySummary[];
  /** Where there are more, or null. */
  nextCursor: string | null;
}

/** The playback history, which is read from its latest plays on, page by page. */
export class PlaybackHistory extends OneAnswer<Plays> {
  readonly #readPage: (cursor: string | null) => Promise<Plays>;
  #first: Plays | null = null;
  /** Whether it is the next page that is read, or that was read last. */
  #reads: "all" | "more" = "all";

  constructor(readPage: (cursor: string | null) => Promise<Plays>) {
    super(async () => {
      const first = await readPage(null);
      this.#first = first;
      return first;
    });
    this.#readPage = readPage;
  }

  /** Shows what the page came with, which may lack plays that this device has yet to send. */
  prime(first: Plays): void {
    this.#first = first;
    this.show(first);
  }

  /** Reads the next page. Returns whether that could be done. */
  async more(): Promise<boolean> {
    const before = untrack(() => shown(this.state));
    if (before === null || before.nextCursor === null) {
      return true;
    }
    this.turns.start();
    this.#reads = "more";
    await this.answer(async () => {
      const page = await this.#readPage(before.nextCursor);
      return {
        plays: [...before.plays, ...page.plays],
        nextCursor: page.nextCursor,
      };
    });
    return untrack(() => failureOf(this.state)) === null;
  }

  /** Tries again what failed. */
  override retry(): void {
    if (this.#reads === "more") {
      void this.more();
    } else {
      super.retry();
    }
  }

  protected override read(): void {
    this.#reads = "all";
    super.read();
  }

  /** Shown again, it starts with the first page alone, as it is once that was read. */
  protected override released(): void {
    super.released();
    if (this.#first) {
      this.show(this.#first);
    }
  }
}

export const historyOf = perApp(
  (app: AppState) =>
    new PlaybackHistory(async (cursor) => {
      if (cursor === null) {
        // The plays of this device belong to it.
        await app.player.sendHistory();
      }
      return getPlays(app.client, cursor);
    }),
);
