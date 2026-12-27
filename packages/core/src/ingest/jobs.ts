import { z } from "zod";

import { CueTextEncodingSchema } from "../cue/cue-encoding.ts";
import { SourceFileKindSchema } from "../media/upload-formats.ts";
import {
  AlbumIdSchema,
  JobIdSchema,
  JobItemIdSchema,
  RevisionSchema,
  SourceFileIdSchema,
  SourceIdSchema,
  TimestampSchema,
  TrackIdSchema,
} from "../primitives.ts";
import {
  ERROR_CODE_MAX_LENGTH,
  ERROR_MESSAGE_MAX_LENGTH,
  FILENAME_MAX_LENGTH,
} from "../text/text.ts";

const JobStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "partially_succeeded",
  "failed",
  "cancelled",
]);

export type JobStatus = z.infer<typeof JobStatusSchema>;

export const JobItemStatusSchema = z.enum([
  "pending",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "cancelled",
]);

export const JobItemErrorSchema = z.object({
  code: z.string().min(1).max(ERROR_CODE_MAX_LENGTH),
  message: z.string().min(1).max(ERROR_MESSAGE_MAX_LENGTH),
  retryable: z.boolean(),
});

/** Raw embedded CUE sheet held until the user selects its text encoding. */
export const PendingEmbeddedCueSchema = z.object({
  rawBase64: z.string().min(1),
  audioDurationMs: z.int().nonnegative().nullable().optional(),
  sourceMetadata: z.record(z.string(), z.unknown()).optional(),
});

export type PendingEmbeddedCue = z.infer<typeof PendingEmbeddedCueSchema>;

const JobProgressSchema = z.object({
  processed: z.int().nonnegative(),
  total: z.int().nonnegative(),
  percent: z.number().min(0).max(100),
});

export const PublicJobSummarySchema = z.object({
  id: JobIdSchema,
  label: z.string().trim().min(1).max(1100),
  /** First filename in the job, used by clients to construct localized job labels. */
  firstFilename: z.string().trim().min(1).max(FILENAME_MAX_LENGTH).nullable(),
  fileCount: z.int().nonnegative(),
  kind: z.enum(["ingest", "transform", "migration", "repair"]),
  status: JobStatusSchema,
  /** Execution target for transcoding: server-side (`cloud`) or client-side (`local`). */
  executor: z.enum(["cloud", "local"]),
  progress: JobProgressSchema,
  requestedAt: TimestampSchema,
  startedAt: TimestampSchema.nullable(),
  finishedAt: TimestampSchema.nullable(),
  updatedAt: TimestampSchema,
});

export type PublicJobSummary = z.infer<typeof PublicJobSummarySchema>;

const EmbeddedCueAmbiguitySchema = z.object({
  encoding: CueTextEncodingSchema,
  readings: z
    .array(
      z.object({
        encoding: CueTextEncodingSchema,
        text: z.string(),
      }),
    )
    .min(1),
});

export type EmbeddedCueAmbiguity = z.infer<typeof EmbeddedCueAmbiguitySchema>;

const PublicJobFileSchema = z.object({
  /** Present for files that have a transform job item; absent for CUE sheets and supplemental files. */
  itemId: JobItemIdSchema.optional(),
  filename: z.string().trim().min(1).max(FILENAME_MAX_LENGTH),
  kind: SourceFileKindSchema,
  status: JobItemStatusSchema,
  attempt: z.int().nonnegative(),
  failure: z
    .object({
      code: z.string().min(1).max(ERROR_CODE_MAX_LENGTH),
      retryable: z.boolean(),
    })
    .nullable(),
  /** Candidate readings when an embedded CUE sheet's text encoding needs confirmation. */
  embeddedCue: EmbeddedCueAmbiguitySchema.optional(),
  /** Number of embedded pictures in the file exceeding the per-file import limit. */
  skippedPictures: z.int().positive().optional(),
  updatedAt: TimestampSchema,
});

export const PublicJobDetailSchema = PublicJobSummarySchema.extend({
  files: z.array(PublicJobFileSchema),
  importedTracks: z.array(
    z.object({
      sourceId: SourceIdSchema,
      sourceFileId: SourceFileIdSchema,
      albumId: AlbumIdSchema,
      trackId: TrackIdSchema,
      revision: RevisionSchema,
    }),
  ),
});

export type PublicJobDetail = z.infer<typeof PublicJobDetailSchema>;
