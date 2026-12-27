import { z } from "zod";

import { EntitySchema, type Entity } from "../library/entities.ts";
import { AudioAnalysisSchema } from "../media/audio-analysis.ts";
import { SourceFileIdSchema, TrackIdSchema } from "../primitives.ts";
import { RawSourceTagSchema } from "./media.ts";

/** Maximum number of entities, track analyses, or source tag sets per import batch. */
const LIBRARY_IMPORT_BATCH_LIMIT = 500;

export type LibraryImportEntity = Exclude<Entity, { entityType: "user" }>;

/** Any importable library entity (`user` accounts are excluded). */
const LibraryImportEntitySchema = EntitySchema.refine(
  (entity): entity is LibraryImportEntity => entity.entityType !== "user",
  "Accounts cannot be imported",
);

/**
 * Library import batch in Streamist's native entity schema, enabling custom migration tools.
 * Preserves entity IDs, `createdAt`, and `updatedAt`; existing IDs are overwritten.
 * Entities may reference other entities in the same batch (in any order) or already in the library.
 */
export const LibraryImportBatchSchema = z.object({
  entities: z.array(LibraryImportEntitySchema).max(LIBRARY_IMPORT_BATCH_LIMIT).default([]),
  /** Audio analysis records to attach to imported tracks that do not already have one. */
  trackAnalyses: z
    .array(
      z.object({
        trackId: TrackIdSchema,
        analysis: AudioAnalysisSchema,
      }),
    )
    .max(LIBRARY_IMPORT_BATCH_LIMIT)
    .default([]),
  /** Raw tags extracted from source files; replaces any existing tags for those source files. */
  sourceFileTags: z
    .array(
      z.object({
        sourceFileId: SourceFileIdSchema,
        tags: z.array(RawSourceTagSchema).max(2_000),
      }),
    )
    .max(LIBRARY_IMPORT_BATCH_LIMIT)
    .default([]),
});

export const LibraryImportResultSchema = z.object({
  /** `duplicate` when a batch with the same idempotency key was already applied. */
  outcome: z.enum(["applied", "duplicate"]),
  /** The library revision after the batch. */
  revision: z.int().nonnegative(),
  count: z.int().nonnegative(),
});

export type LibraryImportResult = z.infer<typeof LibraryImportResultSchema>;
