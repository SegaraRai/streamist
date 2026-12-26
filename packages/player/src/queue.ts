import type { Track } from "@streamist/client/library";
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
  type PlaybackQueueWire,
  type PlayerView,
  type QueueEdit,
  type SharedQueue,
} from "@streamist/core/playback";
import type { TrackId } from "@streamist/core/primitives";

import type { Cell, NewCell } from "./cell.ts";
import type { PlayerLibrary } from "./environment.ts";

/** One entry of the queue: the same track may be queued more than once. */
export interface PlaybackQueueItem<TTrack> {
  entryId: number;
  track: TTrack;
  /** Queued by the user rather than part of the context. */
  user: boolean;
  /** Where the entry stands in the player's whole queue, for moving it. */
  index: number;
}

export type RepeatMode = "off" | "all" | "one";

/** The entries around the current one that a page came with, and the tracks it brought along. */
export interface RenderedQueue extends Pick<
  PlayerView,
  "previous" | "current" | "upcoming" | "upcomingCount"
> {
  readonly tracks: ReadonlyMap<string, Track>;
}

/**
 * The play queue as the player plays and edits it: the shared queue and the repeat/shuffle modes.
 * What a page lists of it is in `QueueList`.
 */
export class PlayerQueue {
  readonly #built: Cell<SharedQueue>;
  /** What shows until this page builds the queue itself; it is only looked at, never edited. */
  readonly #rendered: Cell<RenderedQueue | null>;
  readonly #shuffle: Cell<boolean>;
  readonly #repeat: Cell<RepeatMode>;
  readonly #library: () => PlayerLibrary;

  /**
   * Where the entries that play next stand, if the user skips forward: at most `limit` of them,
   * and only those whose tracks are in the library.
   */
  upcomingIndexes(limit?: number): number[] {
    const library = this.#library();
    return upcomingEntries(this.#shared, {
      ...this.#passOptions,
      has: (trackId) => library.has(trackId),
      ...(limit === undefined ? {} : { limit }),
    });
  }

  /** The first of what plays next, without listing it all. */
  coming(count: number): PlaybackQueueItem<Track>[] {
    return this.upcomingIndexes(count).flatMap((index) => {
      const entry = this.playQueue.entries[index];
      const track = entry && this.track(entry.trackId);
      return track ? [{ index, entryId: entry.id, track, user: entry.user }] : [];
    });
  }

  constructor(library: () => PlayerLibrary, cell: NewCell) {
    this.#library = library;
    this.#built = cell<SharedQueue>(EMPTY_SHARED_QUEUE);
    this.#rendered = cell<RenderedQueue | null>(null);
    this.#shuffle = cell(false);
    this.#repeat = cell<RepeatMode>("off");
  }

  get shuffle(): boolean {
    return this.#shuffle.value;
  }

  set shuffle(value: boolean) {
    this.#shuffle.value = value;
  }

  get repeat(): RepeatMode {
    return this.#repeat.value;
  }

  set repeat(value: RepeatMode) {
    this.#repeat.value = value;
  }

  get #shared(): SharedQueue {
    return this.#built.value;
  }

  set #shared(shared: SharedQueue) {
    this.#built.value = shared;
    this.#rendered.value = null;
  }

  /** What the page came with, while this shows that rather than a queue to play. */
  get rendered(): RenderedQueue | null {
    return this.#rendered.value;
  }

  /** Shows what the page came with; tracks that the library lacks come from `tracks`. */
  seed(player: PlayerView, tracks: readonly Track[]) {
    this.#rendered.value = { ...player, tracks: new Map(tracks.map((track) => [track.id, track])) };
    this.repeat = player.repeat;
    this.shuffle = player.shuffled;
  }

  /** A track as the library has it now, or else as the page came with it. */
  track(id: string): Track | null {
    return this.#library().track(id) ?? this.#rendered.value?.tracks.get(id) ?? null;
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
    const trackId = this.#rendered.value?.current.trackId ?? currentEntry(this.playQueue)?.trackId;
    return trackId ? this.track(trackId) : null;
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
      this.upcomingIndexes().includes(index);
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
