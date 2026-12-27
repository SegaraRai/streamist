import { z } from "zod";

import { RevisionSchema } from "../primitives.ts";
import { RepairStatusSchema, ActiveRepairJobSchema } from "./repair.ts";

export const LibraryUsageSchema = z.object({
  revision: RevisionSchema,
  entities: z.record(z.string(), z.int().nonnegative()),
  sourceBytes: z.int().nonnegative(),
  variantBytes: z.int().nonnegative(),
  pendingDeletionObjects: z.int().nonnegative(),
  deletionOutbox: z.object({
    pending: z.int().nonnegative(),
    leased: z.int().nonnegative(),
    retrying: z.int().nonnegative(),
    completed: z.int().nonnegative(),
    protected: z.int().nonnegative(),
  }),
  jobs: z.record(z.string(), z.int().nonnegative()),
  /** Soft-deleted entries currently held in trash. */
  trash: z.object({
    entries: z.int().nonnegative(),
    bytes: z.int().nonnegative(),
  }),
  /** Auxiliary table row counts and byte sizes tracked for storage diagnostics. */
  records: z.object({
    /** Total job items and produced artifacts across all imports. */
    jobItems: z.int().nonnegative(),
    artifacts: z.int().nonnegative(),
    /** Total stored bytes of serialized transform commands across all import items. */
    commandBytes: z.int().nonnegative(),
    /** Number of retained sync event log entries. */
    syncEvents: z.int().nonnegative(),
    /** Number of stored play-session records. */
    plays: z.int().nonnegative().default(0),
  }),
  /** Most recent check or repair summary stored by the library. */
  lastRepair: RepairStatusSchema.nullable(),
  /** Progress of currently running or queued repair jobs, if any. */
  activeRepairJob: ActiveRepairJobSchema.nullable(),
});

export const ObjectReconciliationReportSchema = z.object({
  attempted: z.int().nonnegative(),
  deleted: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  protected: z.int().nonnegative(),
  remaining: z.int().nonnegative(),
});
