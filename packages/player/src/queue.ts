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

/** Entry in the playback queue (the same track may appear more than once). */
export interface PlaybackQueueItem<TTrack> {
  entryId: number;
  track: TTrack;
  /** True when explicitly queued by the user rather than generated from the context. */
  user: boolean;
  /** Zero-based index of the entry in the full queue, used for reordering. */
  index: number;
}

export type RepeatMode = "off" | "all" | "one";

/** SSR-seeded queue slice around the current entry along with its preloaded tracks. */
export interface RenderedQueue extends Pick<
  PlayerView,
  "previous" | "current" | "upcoming" | "upcomingCount"
> {
  readonly tracks: ReadonlyMap<string, Track>;
}

/**
 * Playback queue state including shared queue entries and repeat/shuffle modes.
 * UI list projections live in `QueueList`.
 */
export class PlayerQueue {
  readonly #built: Cell<SharedQueue>;
  /** Read-only SSR queue displayed until the client builds or receives a live queue. */
  readonly #rendered: Cell<RenderedQueue | null>;
  readonly #shuffle: Cell<boolean>;
  readonly #repeat: Cell<RepeatMode>;
  readonly #library: () => PlayerLibrary;

  /**
   * Returns indexes of upcoming entries in playback order (up to `limit`), filtered to tracks
   * present in the library.
   */
  upcomingIndexes(limit?: number): number[] {
    const library = this.#library();
    return upcomingEntries(this.#shared, {
      ...this.#passOptions,
      has: (trackId) => library.has(trackId),
      ...(limit === undefined ? {} : { limit }),
    });
  }

  /** Returns up to `count` upcoming queue items with resolved track objects. */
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

  /** SSR-seeded queue slice while active, or null once replaced by a live queue. */
  get rendered(): RenderedQueue | null {
    return this.#rendered.value;
  }

  /** Seeds a read-only SSR queue view; `tracks` provides fallback metadata before the library loads. */
  seed(player: PlayerView, tracks: readonly Track[]) {
    this.#rendered.value = { ...player, tracks: new Map(tracks.map((track) => [track.id, track])) };
    this.repeat = player.repeat;
    this.shuffle = player.shuffled;
  }

  /** Resolves a track from the library, falling back to the SSR-seeded track map. */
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

  /** Current track resolved from the library or SSR seed. */
  get current(): Track | null {
    const trackId = this.#rendered.value?.current.trackId ?? currentEntry(this.playQueue)?.trackId;
    return trackId ? this.track(trackId) : null;
  }

  /** Resolves a referenced context (such as the full library) against the local library. */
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

  /** Applies a queue edit without changing the current track; returns false if the queue is full. */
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
