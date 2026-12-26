import type { Track } from "@streamist/client/library";
import type { PlaybackBackend } from "@streamist/client/playback-backend";
import type { ContextTrack } from "@streamist/core/library";
import type {
  ContextResolver,
  Play,
  PlaybackDeviceKind,
  PlaybackQueueWire,
  SharedQueue,
} from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";

import type { NewCell } from "./cell.ts";
import type { PlaybackConnectHandlers, PlaybackLink } from "./connect.ts";
import type { RepeatMode } from "./queue.ts";
import type { PlayerSettings } from "./settings.ts";

/** The tracks to play. Lists only need what orders them; `track` has all there is to one. */
export interface PlayerLibrary {
  readonly tracks: readonly ContextTrack[];
  track(id: string): Track | null;
  /** Whether `track` has it, for looking through long queues. */
  has(id: string): boolean;
}

/** Why playback did not do what the user asked for. */
export type PlaybackFailure =
  /** The track could not be played. */
  | "unplayable"
  /** The device that plays could not be reached. */
  | "unreachable"
  /** No device plays that could have done it. */
  | "inactive";

/** What the player needs from the app it belongs to. */
export interface PlayerCoreHost {
  readonly user: {
    readonly id: string;
    readonly locale?: string | undefined;
  } | null;
  readonly library: PlayerLibrary;
  readonly device: PlayerSettings;
  /** Another device or page changed the library; see `PlaybackConnectHandlers.onLibrary`. */
  libraryChanged(revision: number | null): void;
  /** The account's imports moved on; see `PlaybackConnectHandlers.onJobs`. */
  jobsChanged(): void;
}

/** What the system's controls may ask for while they show a track. */
export interface MediaSessionControls {
  readonly isPlaying: () => boolean;
  readonly toggle: () => void;
  readonly playNext: () => void;
  readonly playPrevious: () => void;
  readonly seek: (seconds: number) => void;
}

/** What a device keeps of its player, for when the hub cannot be reached. */
export interface SavedPlayerSnapshot {
  readonly queue: PlaybackQueueWire;
  readonly repeat: RepeatMode;
  readonly shuffled: boolean;
  readonly position: number;
  readonly volume: number;
}

/** The same, read back. */
export interface RestoredPlayerState {
  readonly volume: number;
  readonly position: number;
  readonly repeat: RepeatMode;
  readonly shuffled: boolean;
  readonly shared: SharedQueue;
}

/**
 * Where the player runs: what it cannot do by itself, and what differs from one place to another.
 * The player asks for nothing else, so that it does not depend on a page.
 */
export interface PlayerEnvironment {
  /** Makes what holds the player's state. */
  readonly cell: NewCell;
  /** Tells the user that playback failed. */
  failed(failure: PlaybackFailure): void;

  /** The device as the account's other devices know it. */
  readonly deviceKind: PlaybackDeviceKind;
  deviceId(userId: string): DeviceId;
  isOnline(): boolean;

  openBackend(): Promise<PlaybackBackend>;
  /** Whether tracks have no audio, so that one that cannot play waits instead of being skipped. */
  readonly silent: boolean;
  /** The address of media as the backend answers with it. */
  resolveSource(source: string): string;
  /** The track's file on this device, if the backend is to play it from there. */
  offlineUrl(trackId: string): string | undefined;
  /** Artwork made ready for the system's controls, where they cannot show the library's. */
  readyArtwork(track: Track): string | undefined;
  /** How many tracks to fetch ahead. */
  prefetchCount(): number;
  showInSystemControls(track: Track | null, controls: MediaSessionControls): void;

  /** Opens a connection to the account's playback hub. */
  openLink(
    userId: string,
    handlers: PlaybackConnectHandlers,
    resolve: ContextResolver,
  ): PlaybackLink | Promise<PlaybackLink>;

  /** The queue this device had last, for when the hub cannot be reached. */
  loadPlayer(userId: string, resolve: ContextResolver): Promise<RestoredPlayerState | null>;
  savePlayer(userId: string, snapshot: SavedPlayerSnapshot): Promise<void>;

  /** Keeps a play for this player until the returned function is called. */
  holdPlay(id: string): () => void;
  savePlay(userId: string, play: Play, open: boolean): Promise<void>;
  /** Sends the plays that ended; what cannot be sent now waits. */
  sendPlays(userId: string): Promise<void>;
  /** Ends the play under way of a player that runs elsewhere, so that `sendPlays` has it. */
  finishPlay?(): Promise<void>;
}
