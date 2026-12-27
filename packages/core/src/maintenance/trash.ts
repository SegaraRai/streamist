import { z } from "zod";

import { RevisionSchema } from "../primitives.ts";

/** How long a deletion stays in the trash, where it can be restored, before it is purged. */
export const TRASH_RETENTION_DAYS = 30;

/** One deletion in the trash: what a delete command removed, restorable until `purgeAt`. */
export const TrashEntrySchema = z.object({
  id: z.string().min(1),
  /** What was deleted: the kind of entity the delete command named. */
  kind: z.enum(["track", "album", "artist", "playlist", "image", "attachment", "tag"]),
  name: z.string(),
  /** Tracks it removed, the album's own included. */
  trackCount: z.int().nonnegative(),
  imageCount: z.int().nonnegative(),
  /** Stored bytes that go when it is purged. */
  byteSize: z.int().nonnegative(),
  deletedAt: z.iso.datetime(),
  purgeAt: z.iso.datetime(),
});

export const TrashListSchema = z.object({
  entries: z.array(TrashEntrySchema),
});

export const TrashRestoreResultSchema = z.object({
  revision: RevisionSchema,
  /** Entities put back. */
  restored: z.int().nonnegative(),
});

export const TrashPurgeResultSchema = z.object({
  purged: z.int().nonnegative(),
});

/**
 * A restore refused because what the deletion belonged to is gone: the deletions in the trash
 * that hold it, to restore first. Empty when it was purged.
 */
export const TRASH_RESTORE_REQUIRES = "restore_requires";

export type TrashEntry = z.infer<typeof TrashEntrySchema>;
