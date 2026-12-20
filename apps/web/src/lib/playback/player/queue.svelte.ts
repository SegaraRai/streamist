import type { PlaybackQueueItem } from "@streamist/client/playback-presentation";
import {
  EMPTY_SHARED_QUEUE,
  contextStartTime,
  currentEntry,
  editSharedQueue,
  nextSharedQueue,
  previousSharedQueue,
  referencedContextTrackIds,
  removeFromSharedQueue,
  sharedQueueFromWire,
  skipSharedQueue,
  startSharedQueue,
  type ContextResolver,
  type PlayQueue,
  type PlaybackContext,
  type PlaybackQueueWire,
  type QueueEdit,
  type SharedQueue,
  type TrackId,
} from "@streamist/core";

import type { LibraryState } from "#lib/library/library-state.svelte.ts";
import type { Track } from "#lib/types.ts";

export type RepeatMode = "off" | "all" | "one";

/**
 * The play queue as the player shows and edits it: the shared queue, repeat/shuffle modes, the
 * entries whose tracks are in the library, and the projected upcoming list for Up next and swipe
 * previews.
 */
export class PlayerQueue {
  #shared = $state.raw<SharedQueue>(EMPTY_SHARED_QUEUE);
  shuffle = $state(false);
  repeat = $state<RepeatMode>("off");

  readonly #library: () => LibraryState;

  /** Entries whose tracks are in the library, along with where the current entry stands. */
  readonly #items = $derived.by(() => {
    const library = this.#library();
    const items: PlaybackQueueItem<Track>[] = [];
    let currentIndex = -1;
    this.playQueue.entries.forEach((entry, index) => {
      const track = library.track(entry.trackId);
      if (track) {
        if (index === this.playQueue.current) {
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
  readonly upcoming = $derived.by(() => {
    const tail = this.queue.slice(this.currentIndex + 1);
    if (this.repeat === "off" || this.currentIndex < 0) {
      return tail;
    }
    const byId = new Map(this.queue.map((item) => [item.entryId, item]));
    const seen = new Set(tail.map((item) => item.entryId));
    const currentId = currentEntry(this.playQueue)?.id;
    const result = [...tail];
    for (const entry of this.#nextCycle().queue.entries) {
      if (entry.id === currentId || seen.has(entry.id)) {
        break;
      }
      const item = byId.get(entry.id);
      if (item) {
        result.push(item);
      }
    }
    return result;
  });

  constructor(library: () => LibraryState) {
    this.#library = library;
  }

  get shared(): SharedQueue {
    return this.#shared;
  }

  get wire(): PlaybackQueueWire {
    return this.#shared.wire;
  }

  get playQueue(): PlayQueue {
    return this.#shared.queue;
  }

  /** The current track, as the library has it now. */
  get current(): Track | null {
    const entry = currentEntry(this.playQueue);
    return entry ? this.#library().track(entry.trackId) : null;
  }

  get queue(): readonly PlaybackQueueItem<Track>[] {
    return this.#items.items;
  }

  /** The index of the current entry in `queue`, or -1 when nothing is current. */
  get currentIndex(): number {
    return this.#items.currentIndex;
  }

  /** Builds a referenced context (such as the whole library) from this device's library. */
  readonly resolve: ContextResolver = (context, startedAt) =>
    referencedContextTrackIds(this.#library().tracks, context, startedAt);

  setShared(shared: SharedQueue) {
    this.#shared = shared;
  }

  applyWire(wire: PlaybackQueueWire) {
    this.#shared = sharedQueueFromWire(wire, this.resolve, this.#shared);
  }

  clear() {
    this.#shared = EMPTY_SHARED_QUEUE;
    this.repeat = "off";
    this.shuffle = false;
  }

  startTracks(trackIds: readonly TrackId[], index: number, context: PlaybackContext | null) {
    this.#shared = startSharedQueue(
      { context, trackIds },
      { index },
      { shuffle: this.shuffle, resolve: this.resolve, startedAt: this.#startedAt() },
    );
  }

  startContext(context: PlaybackContext, index: number, trackId: TrackId) {
    this.#shared = startSharedQueue(
      { context },
      { index, trackId },
      { shuffle: this.shuffle, resolve: this.resolve, startedAt: this.#startedAt() },
    );
  }

  advance() {
    return nextSharedQueue(this.#shared, {
      repeat: this.repeat,
      shuffle: this.shuffle,
      resolve: this.resolve,
    });
  }

  previous(): SharedQueue | null {
    return previousSharedQueue(this.#shared);
  }

  /**
   * Jumps to an entry in the queue. Selecting an entry shown from the next pass wraps into that
   * pass instead of rewinding into history.
   */
  skip(entryId: number): SharedQueue | null {
    const index = this.playQueue.entries.findIndex((entry) => entry.id === entryId);
    if (index < 0) {
      return null;
    }
    const wraps =
      this.repeat !== "off" &&
      index < this.playQueue.current &&
      this.upcoming.some((item) => item.entryId === entryId);
    return skipSharedQueue(wraps ? this.#nextCycle() : this.#shared, entryId);
  }

  /** Applies an edit without changing what plays; returns false if the queue has no room for it. */
  edit(edit: QueueEdit): boolean {
    const shared = editSharedQueue(this.#shared, edit);
    if (!shared) {
      return false;
    }
    this.#shared = shared;
    if (edit.type === "shuffle") {
      this.shuffle = edit.on;
    }
    return true;
  }

  removeEntries(entryIds: readonly number[]) {
    return removeFromSharedQueue(this.#shared, entryIds);
  }

  /** Manual skips leave repeat one and resume repeat all. */
  leaveRepeatOne() {
    if (this.repeat === "one") {
      this.repeat = "all";
    }
  }

  #startedAt(): string {
    return contextStartTime(this.#library().tracks);
  }

  #nextCycle(): SharedQueue {
    const queue = this.playQueue;
    return nextSharedQueue(
      {
        ...this.#shared,
        queue: {
          ...queue,
          current: queue.entries.length - 1,
        },
      },
      {
        repeat: this.repeat,
        shuffle: this.shuffle,
        resolve: this.resolve,
      },
    ).shared;
  }
}
