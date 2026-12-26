import {
  PLAY_PAGE,
  PlayPageSchema,
  PlaySchema,
  type Play,
  type PlayPurgeRange,
  type PlayPurgeRequest,
} from "@streamist/core/playback";
import { z } from "zod";

import type { LibraryDurableObject } from "./durable-object.ts";
import { ownerProfiles, projectedLibrary, requestedProfile } from "./profiles.ts";
import countPlaysSince from "./queries/plays/count-plays-since.sql";
import deletePlay from "./queries/plays/delete-play.sql";
import deletePlaysSince from "./queries/plays/delete-plays-since.sql";
import deleteProfilePlayPurges from "./queries/plays/delete-profile-play-purges.sql";
import deleteProfilePlays from "./queries/plays/delete-profile-plays.sql";
import getLatestPurge from "./queries/plays/get-latest-purge.sql";
import insertPlayPurge from "./queries/plays/insert-play-purge.sql";
import insertPlay from "./queries/plays/insert-play.sql";
import isPlayPurged from "./queries/plays/is-play-purged.sql";
import listPlayPage from "./queries/plays/list-play-page.sql";
import listPlaysAfter from "./queries/plays/list-plays-after.sql";
import { ok } from "./result.ts";
import { currentRevision } from "./store.ts";
import type { LibraryCaller } from "./types.ts";

/** The records one step of a copy reads, a few megabytes at most. */
const COPY_STEP = 2_000;

/** How far ahead the clock of a device may be before its times are taken for a mistake. */
const CLOCK_AHEAD_MILLIS = 24 * 60 * 60 * 1_000;

/**
 * A play at times that can be. A device whose clock is far ahead has the play end when it arrives:
 * refused, it would drop the record for good.
 */
function atPossibleTime(play: Play, receivedAt: number): Play {
  const latest = receivedAt + CLOCK_AHEAD_MILLIS;
  if (play.startedAt > latest) {
    const length = Math.min(Math.max(0, play.endedAt - play.startedAt), CLOCK_AHEAD_MILLIS);
    return {
      ...play,
      startedAt: receivedAt - length,
      endedAt: receivedAt,
    };
  }
  return {
    ...play,
    endedAt: Math.max(play.startedAt, Math.min(play.endedAt, latest)),
  };
}

/**
 * Keeps what a device of the caller's profile played. A record that is known already, or that
 * began within an erased part of the history, is dropped: the device need not send it again.
 * Recording leaves the library's revision alone, or every track played would have every device
 * sync.
 */
export function recordPlays(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  plays: readonly Play[],
) {
  const profile = requestedProfile(lib, caller);
  if (!ownerProfiles(lib).some(({ id }) => id === profile.id)) {
    // The profile was deleted, and its history with it.
    return ok(null);
  }
  const receivedAt = Date.now();
  lib.ctx.storage.transactionSync(() => {
    for (const sent of plays) {
      const play = atPossibleTime(sent, receivedAt);
      if (
        isPlayPurged.runSync(lib.sql, {
          profileId: profile.id,
          startedAt: play.startedAt,
        })
      ) {
        continue;
      }
      insertPlay.runSync(lib.sql, {
        ...play,
        profileId: profile.id,
        receivedAt,
        userQueued: play.userQueued ? 1 : 0,
        shuffled: play.shuffled ? 1 : 0,
      });
    }
  });
  return ok(null);
}

/**
 * The tracks whose plays the caller's profile may see, or null for all of them. A managed profile
 * sees none of a track that is hidden from it now, whatever it played before; that a deleted track
 * was once visible is not known any more, so those are left out as well.
 */
function visibleTracks(lib: LibraryDurableObject, caller: LibraryCaller): Set<string> | null {
  const profile = requestedProfile(lib, caller);
  return profile.kind === "owner"
    ? null
    : new Set(
        projectedLibrary(lib, profile).flatMap((entity) =>
          entity.entityType === "track" ? [entity.id] : [],
        ),
      );
}

/**
 * Names what a copy of the history was made from. It changes when records may have to leave the
 * copy: with every purge and, for a managed profile, with the library, which decides what is
 * hidden.
 */
function historyVersion(lib: LibraryDurableObject, caller: LibraryCaller): string {
  const profile = requestedProfile(lib, caller);
  const purge =
    getLatestPurge.runSync(lib.sql, {
      profileId: profile.id,
    })?.purge_id ?? 0;
  return profile.kind === "owner"
    ? String(purge)
    : `${String(purge)}:${String(currentRevision(lib))}`;
}

/** Where a copy of the history stands. */
export interface HistoryCursor {
  version: string;
  seq: number;
}

/**
 * The records that arrived after a copy's cursor. A copy of another version starts over: it drops
 * what it holds before it takes these.
 */
export function playsAfter(lib: LibraryDurableObject, caller: LibraryCaller, from: HistoryCursor) {
  const version = historyVersion(lib, caller);
  const restart = from.version !== version;
  const rows = listPlaysAfter.runSync(lib.sql, {
    after: restart ? 0 : from.seq,
    profileId: requestedProfile(lib, caller).id,
    limit: COPY_STEP,
  });
  const visible = rows.length > 0 ? visibleTracks(lib, caller) : null;
  const plays: Play[] = rows
    .filter((row) => visible?.has(row.track_id) ?? true)
    .map((row) =>
      PlaySchema.parse({
        id: row.id,
        playId: row.play_id,
        trackId: row.track_id,
        albumId: row.album_id,
        trackTitle: row.track_title,
        artistName: row.artist_name,
        albumTitle: row.album_title,
        startedAt: row.started_at,
        utcOffsetMinutes: row.utc_offset_minutes,
        endedAt: row.ended_at,
        listenedMs: row.listened_ms,
        endPositionMs: row.end_position_ms,
        durationMs: row.duration_ms,
        startReason: row.start_reason,
        endReason: row.end_reason,
        userQueued: row.user_queued === 1,
        shuffled: row.shuffled === 1,
        contextKind: row.context_kind,
        contextId: row.context_id,
        deviceId: row.device_id,
        deviceKind: row.device_kind,
      }),
    );
  return {
    restart,
    plays,
    cursor: {
      version,
      seq: rows.at(-1)?.seq ?? (restart ? 0 : from.seq),
    } satisfies HistoryCursor,
    more: rows.length === COPY_STEP,
  };
}

/** The place in the history that a page follows: when a play began, and its place among those. */
export interface PlayPosition {
  startedAt: number;
  seq: number;
}

/** Before the first page: later than any play. */
const LATEST: PlayPosition = {
  startedAt: Number.MAX_SAFE_INTEGER,
  seq: 0,
};

/** The query of a page; `cursor` is the `nextCursor` of the page before it. */
export const PlayPageRequestSchema = z.object({
  cursor: z
    .string()
    .regex(/^\d{1,15}\.\d{1,15}$/u)
    .transform((value): PlayPosition => {
      const [startedAt, seq] = value.split(".");
      return {
        startedAt: Number(startedAt),
        seq: Number(seq),
      };
    })
    .optional(),
});

/** A page of the caller's plays, the latest first. */
export function listPlays(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  after: PlayPosition = LATEST,
) {
  let from = after;
  const profileId = requestedProfile(lib, caller).id;
  const visible = visibleTracks(lib, caller);
  const found: ReturnType<typeof listPlayPage.runSync> = [];
  for (;;) {
    const rows = listPlayPage.runSync(lib.sql, {
      profileId,
      ...from,
      limit: PLAY_PAGE + 1,
    });
    found.push(...rows.filter((row) => visible?.has(row.track_id) ?? true));
    const last = rows.at(-1);
    // What a managed profile may not see is left out, so its page may take several reads.
    if (!last || rows.length <= PLAY_PAGE || found.length > PLAY_PAGE) {
      break;
    }
    from = {
      startedAt: last.started_at,
      seq: last.seq,
    };
  }
  const page = found.slice(0, PLAY_PAGE);
  const last = page.at(-1);
  return ok(
    PlayPageSchema.parse({
      plays: page.map((row) => ({
        playId: row.play_id,
        trackId: row.track_id,
        trackTitle: row.track_title,
        artistName: row.artist_name,
        startedAt: row.started_at,
        listenedMs: row.listened_ms ?? 0,
        durationMs: row.duration_ms,
        deviceKind: row.device_kind,
      })),
      nextCursor:
        last && found.length > PLAY_PAGE ? `${String(last.started_at)}.${String(last.seq)}` : null,
    }),
  );
}

/** What a purge erased, as the profile's playback hub forgets it too. */
export interface ErasedPlays {
  playIds: string[];
  range: PlayPurgeRange | null;
}

/** Erases plays of the caller's profile for good, and says which. */
export function purgePlays(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  request: PlayPurgeRequest,
) {
  const profileId = requestedProfile(lib, caller).id;
  const purgedAt = Date.now();
  return lib.ctx.storage.transactionSync(() => {
    const remember = (startedFrom: number, startedUntil: number) =>
      insertPlayPurge.runSync(lib.sql, {
        profileId,
        startedFrom,
        startedUntil,
        purgedAt,
      });
    if ("playId" in request) {
      const rows = deletePlay.runSync(lib.sql, {
        profileId,
        playId: request.playId,
      });
      for (const { started_at: startedAt } of rows) {
        remember(startedAt, startedAt + 1);
      }
      const erased: ErasedPlays = {
        playIds: [request.playId],
        range: null,
      };
      return ok({
        purged: rows.length,
        erased,
      });
    }
    const since = request.since ?? 0;
    const purged =
      countPlaysSince.runSync(lib.sql, {
        profileId,
        since,
      })?.count ?? 0;
    // A device whose clock is ahead may have sent times still to come: those go too, but what is
    // played from now on stays.
    deletePlaysSince.runSync(lib.sql, {
      profileId,
      since,
    });
    const range = {
      from: since,
      until: Math.max(since, purgedAt),
    };
    remember(range.from, range.until);
    const erased: ErasedPlays = {
      playIds: [],
      range,
    };
    return ok({
      purged,
      erased,
    });
  });
}

/** Forgets what a deleted profile played. */
export function deletePlaysOfProfile(lib: LibraryDurableObject, profileId: string): void {
  deleteProfilePlays.runSync(lib.sql, {
    profileId,
  });
  deleteProfilePlayPurges.runSync(lib.sql, {
    profileId,
  });
}
