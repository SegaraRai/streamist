import { z } from "zod";

import {
  AlbumIdSchema,
  CLIENT_ID_MAX_LENGTH,
  DeviceIdSchema,
  NonEmptyTextSchema,
  TrackIdSchema,
} from "../primitives.ts";
import { TEXT_MAX_LENGTH } from "../text/text.ts";
import { PlaybackContextKindSchema } from "./play-queue.ts";
import { PlaybackDeviceKindSchema } from "./playback.ts";

/*
 * Play-history recording schemas. Clients emit one record per continuous playback segment when
 * it ends. Records store raw facts without pre-classifying plays vs. skips so aggregation rules
 * can evolve independently.
 */

export const PLAY_PAGE = 50;

/** Minimum listened duration (ms) for a play to count, alongside the 50%-of-track rule. */
export const PLAY_COUNTED_MILLIS = 4 * 60_000;

/** Maximum play records accepted in a single batch upload request. */
export const PLAY_BATCH = 100;

/** Reason a playback segment started (`resumed` covers device transfers and page reloads). */
const PlayStartReasonSchema = z.enum(["selected", "auto", "next", "previous", "repeat", "resumed"]);

export type PlayStartReason = z.infer<typeof PlayStartReasonSchema>;

/** Reason a playback segment ended (`interrupted`: page unload/crash; `replaced`: another track selected). */
const PlayEndReasonSchema = z.enum([
  "finished",
  "next",
  "previous",
  "replaced",
  "transfer",
  "error",
  "interrupted",
]);

export type PlayEndReason = z.infer<typeof PlayEndReasonSchema>;

const MillisSchema = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** Epoch milliseconds bounded to four-digit ISO 8601 years. */
const MomentSchema = z
  .int()
  .nonnegative()
  .max(Date.UTC(9999, 0, 1));

export const PlaySchema = z.object({
  /** Client-generated UUIDv7 for idempotent deduplication on retries. */
  id: z.uuidv7(),
  /** Shared identifier grouping segments of the same logical play across device transfers. */
  playId: z.string().min(1).max(CLIENT_ID_MAX_LENGTH),
  trackId: TrackIdSchema,
  albumId: AlbumIdSchema.nullable(),
  /** Denormalized metadata snapshot preserved even if the track is later renamed or deleted. */
  trackTitle: NonEmptyTextSchema,
  artistName: z.string().trim().max(TEXT_MAX_LENGTH),
  albumTitle: z.string().trim().max(TEXT_MAX_LENGTH).nullable(),
  /** On the device's clock, like `endedAt`. */
  startedAt: MomentSchema,
  utcOffsetMinutes: z.int().min(-1_440).max(1_440),
  endedAt: MomentSchema,
  /** Actual audible playback duration in milliseconds, excluding pauses and seeks. */
  listenedMs: MillisSchema,
  endPositionMs: MillisSchema,
  durationMs: MillisSchema,
  startReason: PlayStartReasonSchema,
  endReason: PlayEndReasonSchema,
  /** True if the track was manually queued by the user rather than part of the context. */
  userQueued: z.boolean(),
  shuffled: z.boolean(),
  contextKind: PlaybackContextKindSchema.nullable(),
  contextId: z.string().max(CLIENT_ID_MAX_LENGTH).nullable(),
  deviceId: DeviceIdSchema,
  deviceKind: PlaybackDeviceKindSchema,
});

export type Play = z.infer<typeof PlaySchema>;

export const RecordPlaysRequestSchema = z.object({
  plays: z.array(PlaySchema).min(1).max(PLAY_BATCH),
});

/** Aggregated play summary returned by the history list endpoint (grouped by `playId`). */
const PlaySummarySchema = z.object({
  playId: z.string(),
  trackId: TrackIdSchema,
  trackTitle: z.string(),
  artistName: z.string(),
  startedAt: MillisSchema,
  listenedMs: MillisSchema,
  durationMs: MillisSchema,
  deviceKind: PlaybackDeviceKindSchema,
});

export type PlaySummary = z.infer<typeof PlaySummarySchema>;

export const PlayPageSchema = z.object({
  plays: z.array(PlaySummarySchema),
  nextCursor: z.string().nullable(),
});

/** Request payload to purge either a single play by `playId` or all plays starting at or after `since`. */
export const PlayPurgeRequestSchema = z.union([
  z.strictObject({
    playId: z.string().min(1).max(CLIENT_ID_MAX_LENGTH),
  }),
  /** Epoch milliseconds cutoff; null purges all play history. */
  z.strictObject({
    since: MomentSchema.nullable(),
  }),
]);

export type PlayPurgeRequest = z.infer<typeof PlayPurgeRequestSchema>;

/** Half-open `[from, until)` timestamp range of purged plays. */
export interface PlayPurgeRange {
  from: number;
  until: number;
}

export const PlayPurgeResultSchema = z.object({
  /** Number of play records deleted. */
  purged: z.int().nonnegative(),
});
