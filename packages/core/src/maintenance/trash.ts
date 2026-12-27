import { z } from "zod";

import { RevisionSchema } from "../primitives.ts";

/** Retention period in days before trashed deletions are permanently purged. */
export const TRASH_RETENTION_DAYS = 30;

/**
 * Error code returned when restoring a deletion requires restoring a deleted parent entity first.
 * The `requires` list contains prerequisite trash IDs (empty if the parent was already purged).
 */
export const TRASH_RESTORE_REQUIRES = "restore_requires";

/** Trash entry representing a soft-deleted entity set, restorable until `purgeAt`. */
const TrashEntrySchema = z.object({
  id: z.string().min(1),
  /** Entity type targeted by the original delete command. */
  kind: z.enum(["track", "album", "artist", "playlist", "image", "attachment", "tag"]),
  name: z.string(),
  /** Total tracks removed by this deletion (including tracks belonging to a deleted album). */
  trackCount: z.int().nonnegative(),
  imageCount: z.int().nonnegative(),
  /** Stored object bytes that will be freed upon purge. */
  byteSize: z.int().nonnegative(),
  deletedAt: z.iso.datetime(),
  purgeAt: z.iso.datetime(),
});

export type TrashEntry = z.infer<typeof TrashEntrySchema>;

export const TrashListSchema = z.object({
  entries: z.array(TrashEntrySchema),
});

export const TrashRestoreResultSchema = z.object({
  revision: RevisionSchema,
  /** Number of entities restored. */
  restored: z.int().nonnegative(),
});

export const TrashPurgeResultSchema = z.object({
  purged: z.int().nonnegative(),
});
