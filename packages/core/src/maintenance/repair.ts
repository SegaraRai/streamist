import { z } from "zod";

import { RevisionSchema } from "../primitives.ts";

export const RepairReportSchema = z.object({
  revision: RevisionSchema,
  danglingPlaylistEntries: z.int().nonnegative(),
  danglingImageOwners: z.int().nonnegative(),
  danglingTrackAlbumIds: z.int().nonnegative(),
  danglingTrackArtistIds: z.int().nonnegative(),
  orphanVariants: z.int().nonnegative(),
  /** Imported logs, notes, lyrics and booklets that no album holds yet; missing from older reports. */
  unattachedFiles: z.int().nonnegative().default(0),
  /** Artists that nothing credits and no one described; missing from older reports. */
  unusedArtists: z.int().nonnegative().default(0),
  terminalJobsMissingEntities: z.int().nonnegative(),
  missingVariantObjects: z.int().nonnegative(),
  missingSourceObjects: z.int().nonnegative(),
  unreferencedArtifactObjects: z.int().nonnegative(),
  requeuedJobs: z.int().nonnegative(),
  queuedArtifactDeletions: z.int().nonnegative(),
  /** Images rendered at sizes other than the current ones. */
  outdatedImages: z.int().nonnegative(),
  /** Of those, the images queued to be rendered again. */
  queuedImageRefreshes: z.int().nonnegative(),
  /** Sources missing current image placeholders, source technical info, or audio analysis. */
  outdatedMetadata: z.int().nonnegative(),
  /** Of those, the inspect jobs queued to backfill their metadata without re-encoding. */
  queuedMetadataBackfills: z.int().nonnegative(),
  /** Repair jobs created for local execution when `transcode: "local"` is requested. */
  localRepairJobIds: z.array(z.string()),
  /** Some objects in the bucket were not looked at. */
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
