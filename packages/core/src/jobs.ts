import { z } from "zod";

import { SourceFileKindSchema } from "./entities.ts";
import { TransformCommandSchema } from "./media.ts";
import {
  AlbumIdSchema,
  ArtifactIdSchema,
  JobIdSchema,
  JobItemIdSchema,
  RevisionSchema,
  SourceFileIdSchema,
  SourceIdSchema,
  TimestampSchema,
  TrackIdSchema,
  UserIdSchema,
} from "./primitives.ts";

export const JobStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "partially_succeeded",
  "failed",
  "cancelled",
]);
export const JobItemStatusSchema = z.enum([
  "pending",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "cancelled",
]);
export const ArtifactStatusSchema = z.enum([
  "planned",
  "processing",
  "ready",
  "failed",
  "discarded",
]);

export type JobStatus = z.infer<typeof JobStatusSchema>;
export type JobItemStatus = z.infer<typeof JobItemStatusSchema>;
export type ArtifactStatus = z.infer<typeof ArtifactStatusSchema>;

const errorDetails = z.object({
  code: z.string().min(1).max(128),
  message: z.string().min(1).max(4000),
  retryable: z.boolean(),
});

export const ArtifactSchema = z.object({
  id: ArtifactIdSchema,
  itemId: JobItemIdSchema,
  kind: z.enum(["audio", "image", "metadata"]),
  status: ArtifactStatusSchema,
  objectKey: z.string().min(1).max(2048).nullable(),
  error: errorDetails.nullable(),
  revision: RevisionSchema,
  updatedAt: TimestampSchema,
});

export const JobItemSchema = z.object({
  id: JobItemIdSchema,
  jobId: JobIdSchema,
  sourceFileId: SourceFileIdSchema,
  status: JobItemStatusSchema,
  attempt: z.int().nonnegative(),
  artifactIds: z.array(ArtifactIdSchema),
  error: errorDetails.nullable(),
  revision: RevisionSchema,
  updatedAt: TimestampSchema,
});

export const JobSchema = z.object({
  id: JobIdSchema,
  userId: UserIdSchema,
  kind: z.enum(["ingest", "transform", "migration", "repair"]),
  status: JobStatusSchema,
  itemIds: z.array(JobItemIdSchema),
  requestedAt: TimestampSchema,
  startedAt: TimestampSchema.nullable(),
  finishedAt: TimestampSchema.nullable(),
  revision: RevisionSchema,
  updatedAt: TimestampSchema,
});

export const JobProgressSchema = z.object({
  processed: z.int().nonnegative(),
  total: z.int().nonnegative(),
  percent: z.number().min(0).max(100),
});

export const PublicJobSummarySchema = z.object({
  id: JobIdSchema,
  label: z.string().trim().min(1).max(1100),
  kind: JobSchema.shape.kind,
  status: JobStatusSchema,
  progress: JobProgressSchema,
  requestedAt: TimestampSchema,
  startedAt: TimestampSchema.nullable(),
  finishedAt: TimestampSchema.nullable(),
  updatedAt: TimestampSchema,
});

export const PublicJobFileSchema = z.object({
  filename: z.string().trim().min(1).max(1024),
  kind: SourceFileKindSchema,
  status: JobItemStatusSchema,
  attempt: z.int().nonnegative(),
  failure: z
    .object({
      code: z.string().min(1).max(128),
      retryable: z.boolean(),
    })
    .nullable(),
  updatedAt: TimestampSchema,
});

export const PublicJobDetailSchema = PublicJobSummarySchema.extend({
  files: z.array(PublicJobFileSchema),
  importedTracks: z
    .array(
      z.object({
        sourceId: SourceIdSchema,
        sourceFileId: SourceFileIdSchema,
        albumId: AlbumIdSchema,
        trackId: TrackIdSchema,
        revision: RevisionSchema,
      }),
    )
    .optional(),
});

export const JobItemDiagnosticSchema = JobItemSchema.extend({
  leased: z.boolean(),
  leaseExpiresAt: TimestampSchema.nullable(),
});

export const TransformPlanDiagnosticSchema = TransformCommandSchema.omit({
  idempotencyKey: true,
  expectedSourceSha256: true,
});

export const JobDiagnosticsSchema = z.object({
  job: JobSchema,
  items: z.array(JobItemDiagnosticSchema),
  artifacts: z.array(ArtifactSchema),
  idempotencyKey: z.string().min(16).max(256),
  plan: TransformPlanDiagnosticSchema,
  plans: z.array(TransformPlanDiagnosticSchema).min(1),
});

export type Artifact = z.infer<typeof ArtifactSchema>;
export type JobItem = z.infer<typeof JobItemSchema>;
export type Job = z.infer<typeof JobSchema>;
export type PublicJobSummary = z.infer<typeof PublicJobSummarySchema>;
export type PublicJobDetail = z.infer<typeof PublicJobDetailSchema>;

const transitions = {
  job: {
    queued: ["running", "cancelled"],
    running: ["succeeded", "partially_succeeded", "failed", "cancelled"],
    succeeded: [],
    partially_succeeded: [],
    failed: [],
    cancelled: [],
  },
  item: {
    pending: ["running", "skipped", "cancelled"],
    running: ["succeeded", "failed", "cancelled"],
    succeeded: [],
    failed: [],
    skipped: [],
    cancelled: [],
  },
  artifact: {
    planned: ["processing", "discarded"],
    processing: ["ready", "failed", "discarded"],
    ready: [],
    failed: [],
    discarded: [],
  },
} as const satisfies {
  job: Record<JobStatus, readonly JobStatus[]>;
  item: Record<JobItemStatus, readonly JobItemStatus[]>;
  artifact: Record<ArtifactStatus, readonly ArtifactStatus[]>;
};

export class InvalidTransitionError extends Error {
  override readonly name = "InvalidTransitionError";

  readonly subject: keyof typeof transitions;
  readonly from: string;
  readonly to: string;

  constructor(subject: keyof typeof transitions, from: string, to: string) {
    super(`Invalid ${subject} transition: ${from} -> ${to}`);

    this.subject = subject;
    this.from = from;
    this.to = to;
  }
}

function transition<S extends string>(
  subject: keyof typeof transitions,
  allowed: Record<string, readonly string[]>,
  from: S,
  to: S,
): S {
  if (from === to) {
    return from;
  }
  if (!allowed[from]?.includes(to)) {
    throw new InvalidTransitionError(subject, from, to);
  }
  return to;
}

export const transitionJob = (from: JobStatus, to: JobStatus): JobStatus =>
  transition("job", transitions.job, from, to);
export const transitionJobItem = (from: JobItemStatus, to: JobItemStatus): JobItemStatus =>
  transition("item", transitions.item, from, to);
export const transitionArtifact = (from: ArtifactStatus, to: ArtifactStatus): ArtifactStatus =>
  transition("artifact", transitions.artifact, from, to);

export function retryJobItem(item: JobItem): JobItem {
  if (item.status !== "failed") {
    throw new InvalidTransitionError("item", item.status, "pending");
  }
  return {
    ...item,
    status: "pending",
    attempt: item.attempt + 1,
    error: null,
    revision: item.revision + 1,
  };
}

export function deriveJobStatus(statuses: readonly JobItemStatus[]): JobStatus {
  if (statuses.every((status) => status === "pending")) {
    return "queued";
  }
  if (statuses.some((status) => status === "pending" || status === "running")) {
    return "running";
  }
  if (statuses.every((status) => status === "cancelled")) {
    return "cancelled";
  }
  const succeeded = statuses.some((status) => status === "succeeded");
  const failed = statuses.some((status) => status === "failed" || status === "skipped");
  if (succeeded && failed) {
    return "partially_succeeded";
  }
  if (succeeded) {
    return "succeeded";
  }
  return "failed";
}
