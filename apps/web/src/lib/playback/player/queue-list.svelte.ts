import type { Track } from "@streamist/client";
import type { PlaybackQueueItem } from "@streamist/client/playback-presentation";
import type { PlaybackQueueEntry } from "@streamist/core";

import type { PlayerQueue } from "./queue.svelte.ts";

/**
 * The queue as a page lists it: the entries whose tracks it knows, and what comes next for Up next
 * and swipe previews. It belongs to the page, as the lists are long and the player itself needs
 * none: in the app's host, where nothing is reactive, every look would make them anew.
 */
export class QueueList {
  readonly #queue: PlayerQueue;

  /** Entries whose tracks are in the library, along with where the current entry stands. */
  readonly #items = $derived.by(() => {
    const { playQueue, rendered } = this.#queue;
    if (rendered) {
      const { previous, current } = rendered;
      const items = this.#renderedItems(previous ? [previous, current] : [current]);
      return {
        items,
        currentIndex: items.findIndex(({ index }) => index === current.index),
      };
    }
    const items: PlaybackQueueItem<Track>[] = [];
    let currentIndex = -1;
    playQueue.entries.forEach((entry, index) => {
      const track = this.#queue.track(entry.trackId);
      if (track) {
        if (index === playQueue.current) {
          currentIndex = items.length;
        }
        items.push({
          entryId: entry.id,
          track,
          user: entry.user,
          index,
        });
      }
    });
    return {
      items,
      currentIndex,
    };
  });

  /**
   * What plays next if the user skips forward. While repeating, this appends the start of the
   * next pass up to the current track (or the first track already listed), omitting queued tracks
   * that have already played.
   */
  readonly upcoming: readonly PlaybackQueueItem<Track>[] = $derived.by(() => {
    const { rendered } = this.#queue;
    if (rendered) {
      return this.#renderedItems(rendered.upcoming);
    }
    const byIndex = new Map(this.items.map((item) => [item.index, item]));
    return this.#queue.upcomingIndexes().flatMap((index) => byIndex.get(index) ?? []);
  });

  constructor(queue: PlayerQueue) {
    this.#queue = queue;
  }

  get items(): readonly PlaybackQueueItem<Track>[] {
    return this.#items.items;
  }

  /** The index of the current entry in `items`, or -1 when nothing is current. */
  get currentIndex(): number {
    return this.#items.currentIndex;
  }

  /** How many entries follow, also where `upcoming` has only the first of them. */
  get upcomingCount(): number {
    return this.#queue.rendered?.upcomingCount ?? this.upcoming.length;
  }

  #renderedItems(entries: readonly PlaybackQueueEntry[]): PlaybackQueueItem<Track>[] {
    return entries.flatMap(({ index, entryId, trackId, user }) => {
      const track = this.#queue.track(trackId);
      return track ? [{ index, entryId, track, user }] : [];
    });
  }
}
