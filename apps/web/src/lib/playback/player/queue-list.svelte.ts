import type { Track } from "@streamist/client";
import { currentEntry, type PlaybackQueueEntry } from "@streamist/core/playback";
import type { TrackId } from "@streamist/core/primitives";
import type { PlaybackQueueItem, PlayerQueue } from "@streamist/player";

/** Queue entry whose track metadata is resolved lazily when rendered, since the queue may contain the entire library. */
export type QueueListItem = PlaybackQueueItem<Track | null> & { readonly trackId: TrackId };

export interface QueueNeighbors {
  readonly previous: QueueListItem | null;
  readonly next: QueueListItem | null;
}

class QueueItem implements QueueListItem {
  readonly #queue: PlayerQueue;

  readonly entryId: number;
  readonly trackId: TrackId;
  readonly user: boolean;
  readonly index: number;

  constructor(queue: PlayerQueue, { index, entryId, trackId, user }: PlaybackQueueEntry) {
    this.#queue = queue;
    this.entryId = entryId;
    this.trackId = trackId;
    this.user = user;
    this.index = index;
  }

  /** Null until it is fetched. */
  get track(): Track | null {
    return this.#queue.track(this.trackId);
  }
}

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
    const items: QueueListItem[] = [];
    let currentIndex = -1;
    playQueue.entries.forEach((entry, index) => {
      if (this.#queue.has(entry.trackId)) {
        if (index === playQueue.current) {
          currentIndex = items.length;
        }
        items.push(
          new QueueItem(this.#queue, {
            ...entry,
            entryId: entry.id,
            index,
          }),
        );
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
  readonly upcoming: readonly QueueListItem[] = $derived.by(() => {
    const { rendered } = this.#queue;
    if (rendered) {
      return this.#renderedItems(rendered.upcoming);
    }
    const byIndex = new Map(this.items.map((item) => [item.index, item]));
    return this.#queue.upcomingIndexes().flatMap((index) => byIndex.get(index) ?? []);
  });

  /**
   * What Previous and Next would play, for swipe previews and artwork prefetch. From the first
   * entry, `previous` may come from the pass before or from the end of the queue.
   */
  readonly neighbors: QueueNeighbors = $derived.by(() => {
    const { items, currentIndex } = this.#items;
    if (currentIndex < 0) {
      return { previous: null, next: null };
    }
    return {
      previous: items[currentIndex - 1] ?? this.#wrappedPrevious(),
      next: this.upcoming[0] ?? null,
    };
  });

  constructor(queue: PlayerQueue) {
    this.#queue = queue;
  }

  get items(): readonly QueueListItem[] {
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

  #wrappedPrevious(): QueueListItem | null {
    if (this.#queue.rendered || this.#queue.playQueue.current !== 0) {
      return null;
    }
    const queue = this.#queue.previous()?.queue;
    const entry = queue && currentEntry(queue);
    return entry && this.#queue.has(entry.trackId)
      ? new QueueItem(this.#queue, { ...entry, entryId: entry.id, index: queue.current })
      : null;
  }

  #renderedItems(entries: readonly PlaybackQueueEntry[]): QueueListItem[] {
    return entries.flatMap((entry) =>
      this.#queue.has(entry.trackId) ? [new QueueItem(this.#queue, entry)] : [],
    );
  }
}
