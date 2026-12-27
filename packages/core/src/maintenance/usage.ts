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
  /** What the trash holds. */
  trash: z.object({
    entries: z.int().nonnegative(),
    bytes: z.int().nonnegative(),
  }),
  /** The size of the history the library keeps beside its music, for finding what grows. */
  records: z.object({
    /** Files of every import, and what was made of them. */
    jobItems: z.int().nonnegative(),
    artifacts: z.int().nonnegative(),
    /** The stored instructions of every import file, in bytes. */
    commandBytes: z.int().nonnegative(),
    /** Changes kept for apps that sync. */
    syncEvents: z.int().nonnegative(),
    /** What was played, one record for each stretch on a device. */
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
