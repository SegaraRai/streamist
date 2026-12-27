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

/** Maximum play records read per incremental sandbox sync step. */
const COPY_STEP = 2_000;

/** Maximum allowed forward clock skew (ms) before clamping a device's play timestamps. */
const CLOCK_AHEAD_MILLIS = 24 * 60 * 60 * 1_000;

/**
 * Clamps future play timestamps from devices with skewed clocks so valid plays are preserved
 * instead of being rejected with 400 and permanently dropped by the client.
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
 * Records plays for the caller's profile, silently ignoring duplicates and plays falling within
 * a previously purged range. Does not bump the library revision so playback does not trigger
 * library syncs across devices.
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
 * Returns the set of track IDs visible to a managed profile, or null for the owner (all tracks).
 * Managed profiles cannot see plays for currently hidden or deleted tracks.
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
 * Computes the history version token for a sandbox copy. Changes on every purge (and on library
 * revision changes for managed profiles, since visibility rules may hide previously visible tracks).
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

/** Incremental sync cursor for a query sandbox's play history copy. */
export interface HistoryCursor {
  version: string;
  seq: number;
}

/**
 * Returns plays recorded after `from`. Sets `restart: true` when `from.version` is stale so the
 * sandbox truncates and rebuilds its history copy.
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

/** Keyset pagination cursor for play history (`startedAt` and tie-breaking `seq`). */
export interface PlayPosition {
  startedAt: number;
  seq: number;
}

/** Sentinel cursor preceding the most recent play. */
const LATEST: PlayPosition = {
  startedAt: Number.MAX_SAFE_INTEGER,
  seq: 0,
};

/** Query schema for paginated play history (`cursor` is the previous page's `nextCursor`). */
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
    // Managed profiles filter out hidden tracks, which may require multiple DB reads to fill a page.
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

/** Summary of purged plays passed to the profile's playback hub to clear last-played state. */
export interface ErasedPlays {
  playIds: string[];
  range: PlayPurgeRange | null;
}

/** Permanently deletes matching plays for the caller's profile and records a purge tombstone. */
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
    // Also removes future-dated plays from clock-skewed devices while keeping subsequent plays.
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

/** Deletes all play history and purge records for a deleted profile. */
export function deletePlaysOfProfile(lib: LibraryDurableObject, profileId: string): void {
  deleteProfilePlays.runSync(lib.sql, {
    profileId,
  });
  deleteProfilePlayPurges.runSync(lib.sql, {
    profileId,
  });
}
