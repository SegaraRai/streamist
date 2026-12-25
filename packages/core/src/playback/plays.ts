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
 * What was played. A device writes one record for each stretch in which it played a track, and
 * sends it once that ends. A record says what happened, never what it means: whether a play
 * counts or was a skip is worked out by whoever reads it, so that the rule can change.
 */

export const PLAY_PAGE = 50;

/** A play counts once it sounded for this long, or for half of the track. */
export const PLAY_COUNTED_MILLIS = 4 * 60_000;

/** Why a stretch began. `resumed`: after another device, or this one before a reload, played it. */
export const PlayStartReasonSchema = z.enum([
  "selected",
  "auto",
  "next",
  "previous",
  "repeat",
  "resumed",
]);

/** Why it ended. `interrupted`: the page went away; `replaced`: something else was chosen. */
export const PlayEndReasonSchema = z.enum([
  "finished",
  "next",
  "previous",
  "replaced",
  "transfer",
  "error",
  "interrupted",
]);

const MillisSchema = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** Milliseconds since the epoch, within what ISO 8601 writes with a four-digit year. */
const MomentSchema = z
  .int()
  .nonnegative()
  .max(Date.UTC(9999, 0, 1));

export const PlaySchema = z.object({
  /** Minted by the device, so that a record sent twice is kept once. */
  id: z.uuidv7(),
  /** The same for every stretch of one play, which may move between devices. */
  playId: z.string().min(1).max(CLIENT_ID_MAX_LENGTH),
  trackId: TrackIdSchema,
  albumId: AlbumIdSchema.nullable(),
  /** The names as they were, which outlive the track. */
  trackTitle: NonEmptyTextSchema,
  artistName: z.string().trim().max(TEXT_MAX_LENGTH),
  albumTitle: z.string().trim().max(TEXT_MAX_LENGTH).nullable(),
  /** On the device's clock, like `endedAt`. */
  startedAt: MomentSchema,
  utcOffsetMinutes: z.int().min(-1_440).max(1_440),
  endedAt: MomentSchema,
  /** How long it sounded, without pauses and what was skipped over. */
  listenedMs: MillisSchema,
  endPositionMs: MillisSchema,
  durationMs: MillisSchema,
  startReason: PlayStartReasonSchema,
  endReason: PlayEndReasonSchema,
  /** The listener queued it, rather than it being part of what was playing. */
  userQueued: z.boolean(),
  shuffled: z.boolean(),
  contextKind: PlaybackContextKindSchema.nullable(),
  contextId: z.string().max(CLIENT_ID_MAX_LENGTH).nullable(),
  deviceId: DeviceIdSchema,
  deviceKind: PlaybackDeviceKindSchema,
});

export type Play = z.infer<typeof PlaySchema>;
export type PlayStartReason = z.infer<typeof PlayStartReasonSchema>;
export type PlayEndReason = z.infer<typeof PlayEndReasonSchema>;

/** The records one request carries at most. */
export const PLAY_BATCH = 100;

export const RecordPlaysRequestSchema = z.object({
  plays: z.array(PlaySchema).min(1).max(PLAY_BATCH),
});

/** A play as the history lists it, however many devices it moved across. */
export const PlaySummarySchema = z.object({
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

/** What to erase from the history: one play, or everything that began since a time. */
export const PlayPurgeRequestSchema = z.union([
  z.strictObject({
    playId: z.string().min(1).max(CLIENT_ID_MAX_LENGTH),
  }),
  /** Milliseconds since the epoch; null erases it all. */
  z.strictObject({
    since: MomentSchema.nullable(),
  }),
]);

export type PlayPurgeRequest = z.infer<typeof PlayPurgeRequestSchema>;

/** Which plays a purge covers, by when they began: from `from` until before `until`. */
export interface PlayPurgeRange {
  from: number;
  until: number;
}

export const PlayPurgeResultSchema = z.object({
  /** How many records are gone. */
  purged: z.int().nonnegative(),
});
