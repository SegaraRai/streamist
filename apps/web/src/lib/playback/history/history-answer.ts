import type { PlaySummary } from "@streamist/core/playback";
import { untrack } from "svelte";

import { failureOf, shown } from "#lib/loading/load.ts";
import { OneAnswer } from "#lib/loading/one-answer.svelte.ts";
import { perApp } from "#lib/loading/per-app.ts";
import type { AppState } from "#lib/state.svelte.ts";

import { getPlays } from "./history.ts";

/** Loaded playback history entries in reverse chronological order. */
export interface Plays {
  plays: readonly PlaySummary[];
  /** Cursor for the next page, or null if no more entries exist. */
  nextCursor: string | null;
}

/** Paginated playback history store loaded in reverse chronological order. */
export class PlaybackHistory extends OneAnswer<Plays> {
  readonly #readPage: (cursor: string | null) => Promise<Plays>;
  #first: Plays | null = null;
  /** Whether the current or most recent request is for a subsequent page (rather than the first). */
  #reads: "all" | "more" = "all";

  constructor(readPage: (cursor: string | null) => Promise<Plays>) {
    super(async () => {
      const first = await readPage(null);
      this.#first = first;
      return first;
    });
    this.#readPage = readPage;
  }

  /** Seeds the first page from SSR data, which may omit unsynced local playback events. */
  prime(first: Plays): void {
    this.#first = first;
    this.show(first);
  }

  /** Loads the next page of history. Returns whether the request succeeded. */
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

  /** Retries the last failed page request. */
  override retry(): void {
    if (this.#reads === "more") {
      void this.more();
    } else {
      super.retry();
    }
  }

  /** Keeps the pages that were loaded beyond the first one, as reading again would drop them. */
  override outdate(): void {
    if (this.#reads === "all") {
      super.outdate();
    } else {
      this.turns.outdate();
    }
  }

  protected override read(): void {
    this.#reads = "all";
    super.read();
  }

  /** On re-subscription, resets to the first page once refreshed. */
  protected override released(): void {
    super.released();
    if (this.#first) {
      this.show(this.#first);
    }
  }
}

export const historyOf = perApp((app: AppState) => {
  const history = new PlaybackHistory(async (cursor) => {
    if (cursor === null) {
      // Flush unsynced local playback events before fetching history.
      await app.player.sendHistory();
    }
    return getPlays(app.client, cursor);
  });
  // Plays may be erased on another device.
  app.account.follow(history);
  return history;
});
