import type { Track } from "@streamist/client";
import type { PlaybackQueueEntry } from "@streamist/core/playback";
import type { PlaybackQueueItem, PlayerQueue } from "@streamist/player";

/**
 * Reactive UI projection of `PlayerQueue`: resolves queue entries against loaded library tracks
 * and derives the upcoming list for Up Next and swipe previews. Kept in the web layer because
 * the non-reactive native host does not need materialized queue arrays.
 */
export class QueueList {
  readonly #queue: PlayerQueue;

  /** Queue entries resolved to loaded library tracks, paired with the active item index. */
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

  /** Total count of upcoming entries, including entries omitted from partial SSR snapshots. */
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
