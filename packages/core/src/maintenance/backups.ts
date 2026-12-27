import { z } from "zod";

import { TimestampSchema } from "../primitives.ts";

/** How long the backup bucket and run history keep each daily backup generation. */
export const BACKUP_RETENTION_DAYS = 90;

/** A daily backup of the accounts database and every library. */
export const BackupRunSchema = z.object({
  startedAt: TimestampSchema,
  finishedAt: TimestampSchema.nullable(),
  /**
   * Backup run outcome: `running` (in progress), `succeeded` (all libraries backed up),
   * `partial` (some libraries failed), `failed` (aborted with error), or `interrupted` (stopped unexpectedly).
   */
  outcome: z.enum(["running", "succeeded", "partial", "failed", "interrupted"]),
  /** Number of libraries backed up. */
  libraries: z.int().nonnegative(),
  /** Per-library error messages for libraries that failed to back up. */
  failures: z.array(z.string()),
  /** Top-level error message if the run failed. */
  error: z.string().nullable(),
});

export const BackupStatusSchema = z.object({
  /** The most recent run, or null before the first. */
  latest: BackupRunSchema.nullable(),
  /** Completion timestamp of the last fully succeeded backup run. */
  lastSucceededAt: TimestampSchema.nullable(),
  /** When the next run is due. */
  nextRunAt: TimestampSchema,
});

export type BackupStatus = z.infer<typeof BackupStatusSchema>;
