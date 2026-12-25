import { z } from "zod";

import { EntitySchema, type Entity } from "../library/entities.ts";
import { AudioAnalysisSchema } from "../media/audio-analysis.ts";
import { SourceFileIdSchema, TrackIdSchema } from "../primitives.ts";
import { RawSourceTagSchema } from "./media.ts";

/** Entities, measurements or tag sets in one import batch, each counted on its own. */
export const LIBRARY_IMPORT_BATCH_LIMIT = 500;

export type LibraryImportEntity = Exclude<Entity, { entityType: "user" }>;

/** Any library entity. Accounts live outside the library and are never imported. */
export const LibraryImportEntitySchema = EntitySchema.refine(
  (entity): entity is LibraryImportEntity => entity.entityType !== "user",
  "Accounts cannot be imported",
);

/**
 * One batch of an import into a library, in the library's own data model, so that any music
 * library can be brought in by a tool its owner writes. Entities keep their IDs, `createdAt` and
 * `updatedAt`; an entity whose ID the library already has is replaced. Entities may refer to
 * entities of the same batch, in any order, or to ones the library already has.
 */
export const LibraryImportBatchSchema = z.object({
  entities: z.array(LibraryImportEntitySchema).max(LIBRARY_IMPORT_BATCH_LIMIT).default([]),
  /** The audio analysis of each imported track, unless the library already has one. */
  trackAnalyses: z
    .array(
      z.object({
        trackId: TrackIdSchema,
        analysis: AudioAnalysisSchema,
      }),
    )
    .max(LIBRARY_IMPORT_BATCH_LIMIT)
    .default([]),
  /** Every tag a source file carried, as it wrote them; replaces those already kept. */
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

export type LibraryImportBatch = z.infer<typeof LibraryImportBatchSchema>;

export const LibraryImportResultSchema = z.object({
  /** `duplicate` when a batch with the same idempotency key was already applied. */
  outcome: z.enum(["applied", "duplicate"]),
  /** The library revision after the batch. */
  revision: z.int().nonnegative(),
  count: z.int().nonnegative(),
});

export type LibraryImportResult = z.infer<typeof LibraryImportResultSchema>;
