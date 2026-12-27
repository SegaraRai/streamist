import { z } from "zod";

import { TimestampSchema } from "../primitives.ts";

/** How long the backup bucket and run history keep each daily backup generation. */
export const BACKUP_RETENTION_DAYS = 90;

/** A daily backup of the accounts database and every library. */
export const BackupRunSchema = z.object({
  startedAt: TimestampSchema,
  finishedAt: TimestampSchema.nullable(),
  /**
   * running: not finished yet; succeeded: every library written; partial: some libraries were
   * not; failed: stopped before it backed up everything; interrupted: stopped without saying why.
   */
  outcome: z.enum(["running", "succeeded", "partial", "failed", "interrupted"]),
  /** Libraries written. */
  libraries: z.int().nonnegative(),
  /** Why each library that was not written failed. */
  failures: z.array(z.string()),
  /** Why the run stopped, when it failed. */
  error: z.string().nullable(),
});

export const BackupStatusSchema = z.object({
  /** The most recent run, or null before the first. */
  latest: BackupRunSchema.nullable(),
  /** When the last run that wrote everything finished. */
  lastSucceededAt: TimestampSchema.nullable(),
  /** When the next run is due. */
  nextRunAt: TimestampSchema,
});

export type BackupStatus = z.infer<typeof BackupStatusSchema>;
