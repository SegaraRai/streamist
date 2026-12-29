import type { Track } from "@streamist/client/library";
import type { PlaybackBackend } from "@streamist/client/playback-backend";
import type { ContextTrack } from "@streamist/core/library";
import type {
  ContextResolver,
  Play,
  PlaybackContext,
  PlaybackDeviceKind,
  PlaybackQueueWire,
  SharedQueue,
} from "@streamist/core/playback";
import type { DeviceId, TrackId } from "@streamist/core/primitives";

import type { NewCell } from "./cell.ts";
import type { PlaybackConnectHandlers, PlaybackLink } from "./connect.ts";
import type { RepeatMode } from "./queue.ts";
import type { PlayerSettings } from "./settings.ts";

/** Read-only library view for playback. `tracks` provides sort metadata; `track()` fetches full data. */
export interface PlayerLibrary {
  readonly tracks: readonly ContextTrack[];
  track(id: string): Track | null;
  /** Fast existence check for filtering long queues without materializing full tracks. */
  has(id: string): boolean;
  /**
   * Set while `tracks` does not hold the whole library. `has()` then returns true for tracks that
   * are not known to be missing, and `track()` returns null for those not fetched yet.
   */
  readonly fetcher?: TrackFetcher | null;
}

/** Fetches track and context data on demand from a remote library. */
export interface TrackFetcher {
  /** Returns the cached track IDs for a context after `fetchContext` resolves. */
  context(context: PlaybackContext, startedAt: string): readonly TrackId[] | undefined;
  /** Fetches track IDs for a context and returns its `startedAt` timestamp (defaults to now). */
  fetchContext(context: PlaybackContext, startedAt?: string): Promise<string>;
  /** Returns whether the track's current state (present or missing) is cached and fresh. */
  knows(id: string): boolean;
  /** Fetches any tracks in `ids` that are not yet cached or are stale. */
  fetchTracks(ids: readonly string[]): Promise<void>;
}

/** Reason a user-initiated playback action failed. */
export type PlaybackFailure =
  /** The track could not be played. */
  | "unplayable"
  /** The active remote device could not be reached. */
  | "unreachable"
  /** No active device was available to handle the command. */
  | "inactive";

/** Application-level dependencies required by `PlayerCore`. */
export interface PlayerCoreHost {
  readonly user: {
    readonly id: string;
    readonly locale?: string | undefined;
  } | null;
  readonly library: PlayerLibrary;
  readonly device: PlayerSettings;
  /** Called when the library changes; see `PlaybackConnectHandlers.onLibrary`. */
  libraryChanged(revision: number | null): void;
  /** Called when import jobs update; see `PlaybackConnectHandlers.onJobs`. */
  jobsChanged(): void;
}

/** Action handlers exposed to system media controls while displaying a track. */
export interface MediaSessionControls {
  readonly isPlaying: () => boolean;
  readonly toggle: () => void;
  readonly playNext: () => void;
  readonly playPrevious: () => void;
  readonly seek: (seconds: number) => void;
}

/** Serializable playback snapshot persisted locally for offline fallback. */
export interface SavedPlayerSnapshot {
  readonly queue: PlaybackQueueWire;
  readonly repeat: RepeatMode;
  readonly shuffled: boolean;
  readonly position: number;
  readonly volume: number;
}

/** Deserialized playback snapshot loaded from local persistence. */
export interface RestoredPlayerState {
  readonly volume: number;
  readonly position: number;
  readonly repeat: RepeatMode;
  readonly shuffled: boolean;
  readonly shared: SharedQueue;
}

/**
 * Platform and runtime adapter for `PlayerCore`. Encapsulates I/O, storage, audio backend, and
 * reactive state primitives so `PlayerCore` stays independent of any UI or host environment.
 */
export interface PlayerEnvironment {
  /** Factory for reactive state cells. */
  readonly cell: NewCell;
  /** Surfaces a playback failure to the user. */
  failed(failure: PlaybackFailure): void;

  /** Device metadata reported to the playback hub. */
  readonly deviceKind: PlaybackDeviceKind;
  deviceId(userId: string): DeviceId;
  isOnline(): boolean;

  openBackend(): Promise<PlaybackBackend>;
  /** When true, tracks have no audio and unplayable tracks stay paused instead of skipping. */
  readonly silent: boolean;
  /** Normalizes a media URL to the form returned by `PlaybackBackend.source`. */
  resolveSource(source: string): string;
  /** Returns the local offline file URL for `trackId`, if downloaded. */
  offlineUrl(trackId: string): string | undefined;
  /** Returns pre-converted artwork URL for system media controls when needed. */
  readyArtwork(track: Track): string | undefined;
  /** Returns how many upcoming tracks to prefetch. */
  prefetchCount(): number;
  showInSystemControls(track: Track | null, controls: MediaSessionControls): void;

  /** Opens a link to the account's playback hub (or native host proxy). */
  openLink(
    userId: string,
    handlers: PlaybackConnectHandlers,
    resolve: ContextResolver,
  ): PlaybackLink | Promise<PlaybackLink>;

  /** Loads the last persisted local queue for offline fallback. */
  loadPlayer(
    userId: string,
    resolve: ContextResolver,
    /** Prefetches context data required by `resolve` for the queue. */
    prepare: (wire: PlaybackQueueWire) => Promise<void> | undefined,
  ): Promise<RestoredPlayerState | null>;
  savePlayer(userId: string, snapshot: SavedPlayerSnapshot): Promise<void>;

  /** Registers an active play ID to prevent premature finalization; returns a release callback. */
  holdPlay(id: string): () => void;
  savePlay(userId: string, play: Play, open: boolean): Promise<void>;
  /** Uploads completed play history records, leaving unsent records queued for retry. */
  sendPlays(userId: string): Promise<void>;
  /** Finalizes any in-progress play owned by a remote host player before calling `sendPlays`. */
  finishPlay?(): Promise<void>;
}
