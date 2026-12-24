import type { Track } from "@streamist/client";
import type { PlaybackQueueItem } from "@streamist/client/playback-presentation";
import {
  EMPTY_SHARED_QUEUE,
  contextStartTime,
  currentEntry,
  editSharedQueue,
  nextPass,
  nextSharedQueue,
  previousSharedQueue,
  referencedContextTrackIds,
  removeFromSharedQueue,
  sharedQueueFromWire,
  skipSharedQueue,
  startSharedQueue,
  upcomingEntries,
  type ContextResolver,
  type PlayQueue,
  type PlaybackContext,
  type PlaybackQueueEntry,
  type PlaybackQueueWire,
  type PlayerView,
  type QueueEdit,
  type SharedQueue,
  type TrackId,
} from "@streamist/core";

import type { PlayerLibrary } from "./environment.ts";

export type RepeatMode = "off" | "all" | "one";

/** The entries around the current one that a page came with, and the tracks it brought along. */
interface RenderedQueue extends Pick<
  PlayerView,
  "previous" | "current" | "upcoming" | "upcomingCount"
> {
  readonly tracks: ReadonlyMap<string, Track>;
}

/**
 * The play queue as the player shows and edits it: the shared queue, repeat/shuffle modes, the
 * entries whose tracks are in the library, and the projected upcoming list for Up next and swipe
 * previews.
 */
export class PlayerQueue {
  #built = $state.raw<SharedQueue>(EMPTY_SHARED_QUEUE);
  /** What shows until this page builds the queue itself; it is only looked at, never edited. */
  #rendered = $state.raw<RenderedQueue | null>(null);

  readonly #library: () => PlayerLibrary;

  /** Entries whose tracks are in the library, along with where the current entry stands. */
  readonly #items = $derived.by(() => {
    if (this.#rendered) {
      const { previous, current } = this.#rendered;
      const items = this.#renderedItems(previous ? [previous, current] : [current]);
      return {
        items,
        currentIndex: items.findIndex(({ index }) => index === current.index),
      };
    }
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

  shuffle = $state(false);
  repeat = $state<RepeatMode>("off");

  /**
   * What plays next if the user skips forward. While repeating, this appends the start of the
   * next pass up to the current track (or the first track already listed), omitting queued tracks
   * that have already played.
   */
  readonly upcoming = $derived.by(() => {
    if (this.#rendered) {
      return this.#renderedItems(this.#rendered.upcoming);
    }
    const byIndex = new Map(this.queue.map((item) => [item.index, item]));
    const library = this.#library();
    return upcomingEntries(this.#shared, {
      ...this.#passOptions,
      has: (trackId) => library.has(trackId),
    }).flatMap((index) => byIndex.get(index) ?? []);
  });

  /** The first of `upcoming`, without listing them all. */
  coming(count: number): PlaybackQueueItem<Track>[] {
    const library = this.#library();
    return upcomingEntries(this.#shared, {
      ...this.#passOptions,
      has: (trackId) => library.has(trackId),
      limit: count,
    }).flatMap((index) => {
      const entry = this.playQueue.entries[index];
      const track = entry && library.track(entry.trackId);
      return track ? [{ index, entryId: entry.id, track, user: entry.user }] : [];
    });
  }

  constructor(library: () => PlayerLibrary) {
    this.#library = library;
  }

  get #shared(): SharedQueue {
    return this.#built;
  }

  set #shared(shared: SharedQueue) {
    this.#built = shared;
    this.#rendered = null;
  }

  /** How many entries follow, also where `upcoming` has only the first of them. */
  get upcomingCount(): number {
    return this.#rendered?.upcomingCount ?? this.upcoming.length;
  }

  /** Whether this shows what the page came with, rather than a queue to play. */
  get rendered(): boolean {
    return this.#rendered !== null;
  }

  /** Shows what the page came with; tracks that the library lacks come from `tracks`. */
  seed(player: PlayerView, tracks: readonly Track[]) {
    this.#rendered = { ...player, tracks: new Map(tracks.map((track) => [track.id, track])) };
    this.repeat = player.repeat;
    this.shuffle = player.shuffled;
  }

  #renderedItems(entries: readonly PlaybackQueueEntry[]): PlaybackQueueItem<Track>[] {
    return entries.flatMap(({ index, entryId, trackId, user }) => {
      const track = this.#library().track(trackId) ?? this.#rendered?.tracks.get(trackId);
      return track ? [{ index, entryId, track, user }] : [];
    });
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
    if (this.#rendered) {
      return this.queue[this.currentIndex]?.track ?? null;
    }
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
    return nextSharedQueue(this.#shared, this.#passOptions);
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
      upcomingEntries(this.#shared, {
        ...this.#passOptions,
        has: (trackId) => this.#library().has(trackId),
      }).includes(index);
    return skipSharedQueue(
      wraps ? nextPass(this.#shared, this.#passOptions) : this.#shared,
      entryId,
    );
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

  get #passOptions() {
    return {
      repeat: this.repeat,
      shuffle: this.shuffle,
      resolve: this.resolve,
    };
  }
}
