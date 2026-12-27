import { z } from "zod";

import { contextTracksOf, type LibraryIndex } from "../library-part/library-index.ts";
import { PublicLibraryEntitySchema } from "../library/public-library.ts";
import type { ContextTrack } from "../library/track-order.ts";
import { currentEntry } from "./play-queue.ts";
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

/** Upcoming entries that a page comes with: more than its queue shows before it is scrolled. */
const PLAYER_VIEW_UPCOMING = 24;

/**
 * What a page shows of the playback before it has joined the hub: the entries around the current
 * one rather than the whole queue, which can be the whole library.
 */
export const PlayerViewSchema = z.object({
  playing: z.boolean(),
  /** Where the track stood when the server answered. */
  positionMs: z.int().nonnegative(),
  repeat: RepeatModeSchema,
  shuffled: z.boolean(),
  /** The device that plays, if one does and it is not dormant. */
  device: PlaybackDeviceSchema.nullable(),
  /** The entry that Previous leads to, if there is one. */
  previous: PlaybackQueueEntrySchema.nullable(),
  current: PlaybackQueueEntrySchema,
  /** The first of the entries that follow. */
  upcoming: z.array(PlaybackQueueEntrySchema),
  upcomingCount: z.int().nonnegative(),
  /** The tracks above and what they name, where the library that comes along is only a part. */
  entities: z.array(PublicLibraryEntitySchema).optional(),
  /** The words of the current track, on the page that shows them. */
  text: z
    .object({
      comment: z.string().nullable(),
      lyrics: z.string().nullable(),
    })
    .optional(),
});

export type PlayerView = z.infer<typeof PlayerViewSchema>;

/**
 * The playback of a profile's hub as its library shows it, or null when there is nothing to show:
 * nothing was played yet, or the library does not have the current track.
 */
export function playerView(
  overview: {
    serverTime: number;
    devices: readonly PlaybackDevice[];
    session: PlaybackSession;
  },
  library: LibraryIndex,
): PlayerView | null {
  const { serverTime, devices, session } = overview;
  const { state } = session;
  if (!state) {
    return null;
  }
  const tracks = new Set<string>(library.tracks.map(({ id }) => id));
  // Only a context made from the library needs its tracks in order; a listed one carries its own.
  let contextTracks: ContextTrack[] | undefined;
  const resolve: ContextResolver = (context, startedAt) =>
    referencedContextTrackIds((contextTracks ??= contextTracksOf(library)), context, startedAt);
  const shared = sharedQueueFromWire(state.queue, resolve);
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
    previous: previousIndex < 0 ? null : view(previousIndex),
    current: view(currentIndex),
    upcoming: upcoming.slice(0, PLAYER_VIEW_UPCOMING).map(view),
    upcomingCount: upcoming.length,
  };
}

/** The tracks that a player view shows. */
export function playerViewTrackIds(player: PlayerView): string[] {
  return [player.previous, player.current, ...player.upcoming].flatMap((entry) =>
    entry ? [entry.trackId] : [],
  );
}
