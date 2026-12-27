import { z } from "zod";

import { RevisionSchema } from "../primitives.ts";

export const RepairReportSchema = z.object({
  revision: RevisionSchema,
  danglingPlaylistEntries: z.int().nonnegative(),
  danglingImageOwners: z.int().nonnegative(),
  danglingTrackAlbumIds: z.int().nonnegative(),
  danglingTrackArtistIds: z.int().nonnegative(),
  orphanVariants: z.int().nonnegative(),
  /** Imported supplemental files (logs, notes, lyrics, booklets) not yet attached to an album; omitted in older reports. */
  unattachedFiles: z.int().nonnegative().default(0),
  /** Unreferenced artists with no description; omitted in older reports. */
  unusedArtists: z.int().nonnegative().default(0),
  terminalJobsMissingEntities: z.int().nonnegative(),
  missingVariantObjects: z.int().nonnegative(),
  missingSourceObjects: z.int().nonnegative(),
  unreferencedArtifactObjects: z.int().nonnegative(),
  requeuedJobs: z.int().nonnegative(),
  queuedArtifactDeletions: z.int().nonnegative(),
  /** Images whose rendered variant widths do not match the current preset. */
  outdatedImages: z.int().nonnegative(),
  /** Subset of outdated images queued for re-rendering. */
  queuedImageRefreshes: z.int().nonnegative(),
  /** Sources missing current image placeholders, source technical info, or audio analysis. */
  outdatedMetadata: z.int().nonnegative(),
  /** Of those, the inspect jobs queued to backfill their metadata without re-encoding. */
  queuedMetadataBackfills: z.int().nonnegative(),
  /** Repair jobs created for local execution when `transcode: "local"` is requested. */
  localRepairJobIds: z.array(z.string()),
  /** True if the R2 object scan hit its pagination limit before inspecting every object. */
  objectScanTruncated: z.boolean(),
  /** Only a batch of unrecorded job expectations was backfilled during this check. */
  jobScanTruncated: z.boolean(),
  applied: z.boolean(),
  eventIds: z.array(z.string().min(1)),
});

export const RepairStatusSchema = z.object({
  checkedAt: z.iso.datetime(),
  applied: z.boolean(),
  trigger: z.enum(["manual", "scheduled"]),
  report: RepairReportSchema,
});

export const ActiveRepairJobSchema = z.object({
  jobId: z.string(),
  totalItems: z.int().nonnegative(),
  completedItems: z.int().nonnegative(),
  failedItems: z.int().nonnegative(),
  runningItems: z.int().nonnegative(),
  pendingItems: z.int().nonnegative(),
});
