import { z } from "zod";

import { contextTracksOf, type LibraryIndex } from "../library-part/library-index.ts";
import { PublicLibraryEntitySchema } from "../library/public-library.ts";
import type { ContextTrack } from "../library/track-order.ts";
import type { TrackId } from "../primitives.ts";
import { PlaybackContextSchema, currentEntry } from "./play-queue.ts";
import {
  PlaybackDeviceSchema,
  RepeatModeSchema,
  playbackPositionMs,
  type PlaybackDevice,
  type PlaybackSession,
} from "./playback.ts";
import {
  PlaybackQueueEntrySchema,
  referencedContextTrackIds,
  sharedQueueFromWire,
  upcomingEntries,
  type ContextResolver,
  type PlaybackQueueEntry,
} from "./shared-queue.ts";

/** Number of upcoming queue entries included in the initial SSR player view. */
const PLAYER_VIEW_UPCOMING = 24;

/**
 * Compact player state included in bootstrap responses before WebSocket connection:
 * contains only entries around `current` rather than the full queue.
 */
export const PlayerViewSchema = z.object({
  playing: z.boolean(),
  /** Playback position in milliseconds at the time of the server response. */
  positionMs: z.int().nonnegative(),
  repeat: RepeatModeSchema,
  shuffled: z.boolean(),
  /** Currently active non-dormant device, or null. */
  device: PlaybackDeviceSchema.nullable(),
  /** What the queue was started from. */
  context: PlaybackContextSchema.nullable(),
  /** Preceding playable queue entry, or null. */
  previous: PlaybackQueueEntrySchema.nullable(),
  current: PlaybackQueueEntrySchema,
  /** Up to `PLAYER_VIEW_UPCOMING` following queue entries. */
  upcoming: z.array(PlaybackQueueEntrySchema),
  upcomingCount: z.int().nonnegative(),
  /** Entities needed to render the player entries when the bootstrap library is partial. */
  entities: z.array(PublicLibraryEntitySchema).optional(),
  /** Comment and lyrics for the current track (included on the now-playing view). */
  text: z
    .object({
      comment: z.string().nullable(),
      lyrics: z.string().nullable(),
    })
    .optional(),
});

export type PlayerView = z.infer<typeof PlayerViewSchema>;

/** Library interface required to build a `PlayerView` for a profile. */
export interface PlayerLibrary {
  /** Returns the subset of `ids` present in the library. */
  tracks(ids: readonly TrackId[]): ReadonlySet<string>;
  resolve: ContextResolver;
}

/** Creates a `PlayerLibrary` backed by an in-memory `LibraryIndex`. */
export function playerLibraryOf(library: LibraryIndex): PlayerLibrary {
  const held = new Set<string>(library.tracks.map(({ id }) => id));
  // Built only to resolve a referenced context.
  let contextTracks: ContextTrack[] | undefined;
  return {
    tracks: () => held,
    resolve: (context, startedAt) =>
      referencedContextTrackIds((contextTracks ??= contextTracksOf(library)), context, startedAt),
  };
}

/**
 * Builds a `PlayerView` from a hub overview, or returns null if no session exists or `library` does
 * not hold the current track.
 */
export function playerView(
  overview: {
    serverTime: number;
    devices: readonly PlaybackDevice[];
    session: PlaybackSession;
  },
  library: PlayerLibrary,
): PlayerView | null {
  const { serverTime, devices, session } = overview;
  const { state } = session;
  if (!state) {
    return null;
  }
  const resolve: ContextResolver = (context, startedAt) => library.resolve(context, startedAt);
  const shared = sharedQueueFromWire(state.queue, resolve);
  const tracks = library.tracks(shared.queue.entries.map(({ trackId }) => trackId));
  const { entries, current: currentIndex } = shared.queue;
  const current = currentEntry(shared.queue);
  if (!current || !tracks.has(current.trackId)) {
    return null;
  }
  const view = (index: number): PlaybackQueueEntry => {
    const entry = entries[index]!;
    return { index, entryId: entry.id, trackId: entry.trackId, user: entry.user };
  };
  const previousIndex = entries
    .slice(0, currentIndex)
    .findLastIndex(({ trackId }) => tracks.has(trackId));
  const upcoming = upcomingEntries(shared, {
    repeat: state.repeat,
    shuffle: state.shuffled,
    resolve,
    has: (trackId) => tracks.has(trackId),
  });
  return {
    playing: Boolean(session.activeConnectionId && state.playing),
    positionMs: Math.round(playbackPositionMs(state, serverTime)),
    repeat: state.repeat,
    shuffled: state.shuffled,
    device:
      (session.activeConnectionId &&
        !session.dormant &&
        devices.find(({ deviceId }) => deviceId === session.activeDeviceId)) ||
      null,
    context: shared.queue.context,
    previous: previousIndex < 0 ? null : view(previousIndex),
    current: view(currentIndex),
    upcoming: upcoming.slice(0, PLAYER_VIEW_UPCOMING).map(view),
    upcomingCount: upcoming.length,
  };
}

/** Returns all track IDs referenced by `previous`, `current`, and `upcoming` in `player`. */
export function playerViewTrackIds(player: PlayerView): string[] {
  return [player.previous, player.current, ...player.upcoming].flatMap((entry) =>
    entry ? [entry.trackId] : [],
  );
}
