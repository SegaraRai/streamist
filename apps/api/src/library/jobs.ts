import {
  ArtifactSchema,
  JobItemSchema,
  JobSchema,
  PublicJobDetailSchema,
  PublicJobSummarySchema,
  TransformCommandSchema,
  plannedArtifacts,
  type Artifact,
  type Job,
  type JobItem,
  type RetryJobRequest,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core";

import { LOCAL_UPLOAD_URL_SECONDS, finalizeLeaseDecision } from "../jobs/job-lease.ts";
import { importedTracksQuery } from "../jobs/job-tracks.ts";
import { allPlannedArtifactsReady } from "../uploads/ingest-plan.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import {
  EMBEDDED_CUE_AMBIGUOUS,
  applyReplannedCommand,
  decodeBase64Bytes,
  embeddedCueAmbiguity,
  replanCommandForEmbeddedCue,
  resolveEmbeddedCueBytes,
} from "./embedded-cue.ts";
import {
  materializeIngest,
  recordIngestExpectations,
  recordSourceDigests,
  storeSourceFileTags,
  type CompletedArtifact,
} from "./ingest.ts";
import { requestedProfile } from "./profiles.ts";
import claimJobItemQuery from "./queries/jobs/claim-job-item.sql";
import clearPendingEmbeddedCue from "./queries/jobs/clear-pending-embedded-cue.sql";
import completeArtifact from "./queries/jobs/complete-artifact.sql";
import completeJobItemQuery from "./queries/jobs/complete-job-item.sql";
import countItemsByStatus from "./queries/jobs/count-items-by-status.sql";
import countJobItems from "./queries/jobs/count-job-items.sql";
import deleteItemArtifacts from "./queries/jobs/delete-item-artifacts.sql";
import deleteItemCommand from "./queries/jobs/delete-item-command.sql";
import deleteItem from "./queries/jobs/delete-item.sql";
import deleteJobCommands from "./queries/jobs/delete-job-commands.sql";
import deleteJob from "./queries/jobs/delete-job.sql";
import disableEmbeddedCue from "./queries/jobs/disable-embedded-cue.sql";
import failJobItemQuery from "./queries/jobs/fail-job-item.sql";
import getFailedItemId from "./queries/jobs/get-failed-item-id.sql";
import getFailedItemWithCommand from "./queries/jobs/get-failed-item-with-command.sql";
import getItemAttempt from "./queries/jobs/get-item-attempt.sql";
import getItemLease from "./queries/jobs/get-item-lease.sql";
import getJobByIdempotencyKey from "./queries/jobs/get-job-by-idempotency-key.sql";
import getJobCommand from "./queries/jobs/get-job-command.sql";
import getJobStatus from "./queries/jobs/get-job-status.sql";
import getVisibleJobStatus from "./queries/jobs/get-visible-job-status.sql";
import getVisibleJob from "./queries/jobs/get-visible-job.sql";
import hasLocalCommand from "./queries/jobs/has-local-command.sql";
import hideJob from "./queries/jobs/hide-job.sql";
import insertArtifactIfMissing from "./queries/jobs/insert-artifact-if-missing.sql";
import insertArtifact from "./queries/jobs/insert-artifact.sql";
import insertDiscardedDeletion from "./queries/jobs/insert-discarded-deletion.sql";
import insertJobCommand from "./queries/jobs/insert-job-command.sql";
import insertJobItem from "./queries/jobs/insert-job-item.sql";
import insertJob from "./queries/jobs/insert-job.sql";
import listFailedItemIds from "./queries/jobs/list-failed-item-ids.sql";
import listFailedItemsWithCommands from "./queries/jobs/list-failed-items-with-commands.sql";
import listItemArtifactIds from "./queries/jobs/list-item-artifact-ids.sql";
import listItemArtifactKeys from "./queries/jobs/list-item-artifact-keys.sql";
import listJobCommands from "./queries/jobs/list-job-commands.sql";
import listJobFilesByJobs from "./queries/jobs/list-job-files-by-jobs.sql";
import listJobFiles from "./queries/jobs/list-job-files.sql";
import listJobItemsWithCommands from "./queries/jobs/list-job-items-with-commands.sql";
import listJobsBeforeCursor from "./queries/jobs/list-jobs-before-cursor.sql";
import listJobsQuery from "./queries/jobs/list-jobs.sql";
import listRelatedSourceFiles from "./queries/jobs/list-related-source-files.sql";
import listUnfinishedItems from "./queries/jobs/list-unfinished-items.sql";
import setItemSkippedPictures from "./queries/jobs/set-item-skipped-pictures.sql";
import setJobExecutorCloud from "./queries/jobs/set-job-executor-cloud.sql";
import updateJobStatus from "./queries/jobs/update-job-status.sql";
import upsertLateUploadDeletion from "./queries/jobs/upsert-late-upload-deletion.sql";
import { fail, ok, type LibraryResult } from "./result.ts";
import { applySourceFileDeletes, unusedSourceFileDeletes } from "./source-cleanup.ts";
import type { LibraryCaller } from "./types.ts";

export function jobFiles(
  lib: LibraryDurableObject,
  jobIds?: readonly string[],
): Map<string, unknown[]> {
  if (jobIds?.length === 0) {
    return new Map();
  }
  const rows = jobIds
    ? listJobFilesByJobs.runSync(lib.sql, {
        jobIdsJson: JSON.stringify(jobIds),
      })
    : listJobFiles.runSync(lib.sql);
  const files = new Map<string, unknown[]>();
  const sourceIdsByJob = new Map<string, Set<string>>();
  const itemFileIdsByJob = new Map<string, Set<string>>();
  for (const row of rows) {
    const item = JobItemSchema.parse({
      ...(JSON.parse(row.item_payload) as object),
      status: row.status,
      attempt: row.attempt,
    });
    const hasSource =
      row.source_file_id !== null &&
      row.source_id !== null &&
      row.filename !== null &&
      row.kind !== null;
    const filename = hasSource ? row.filename! : (item.filename ?? "Unknown file");
    const kind = hasSource ? row.kind! : "audio";
    // An import also lists the files of its sources that it made no item for, such as a CUE
    // sheet's. Other jobs, such as a refresh of images from many imports, list only their items.
    if (hasSource && row.job_kind === "ingest") {
      const sourceIds = sourceIdsByJob.get(row.job_id) ?? new Set<string>();
      sourceIds.add(row.source_id!);
      sourceIdsByJob.set(row.job_id, sourceIds);
      const itemFileIds = itemFileIdsByJob.get(row.job_id) ?? new Set<string>();
      itemFileIds.add(row.source_file_id!);
      itemFileIdsByJob.set(row.job_id, itemFileIds);
    }
    const list = files.get(row.job_id) ?? [];
    const embeddedCue =
      item.error?.code === EMBEDDED_CUE_AMBIGUOUS
        ? embeddedCueAmbiguity(item.pendingEmbeddedCue)
        : undefined;
    list.push({
      itemId: item.id,
      filename,
      kind,
      status: item.status,
      attempt: item.attempt,
      failure: item.error ? { code: item.error.code, retryable: item.error.retryable } : null,
      ...(embeddedCue ? { embeddedCue } : {}),
      ...(item.skippedPictures ? { skippedPictures: item.skippedPictures } : {}),
      updatedAt: item.updatedAt,
    });
    files.set(row.job_id, list);
  }
  const sourceIds = [...new Set([...sourceIdsByJob.values()].flatMap((ids) => [...ids]))];
  if (sourceIds.length > 0) {
    const related = listRelatedSourceFiles.runSync(lib.sql, {
      sourceIdsJson: JSON.stringify(sourceIds),
    });
    for (const [jobId, jobSourceIds] of sourceIdsByJob) {
      const list = files.get(jobId) ?? [];
      const itemFileIds = itemFileIdsByJob.get(jobId) ?? new Set<string>();
      const existingNames = new Set(list.map((file) => JSON.stringify(file)));
      for (const source of related) {
        if (!jobSourceIds.has(source.source_id) || itemFileIds.has(source.source_file_id)) {
          continue;
        }
        const file = {
          filename: source.filename,
          kind: source.kind,
          status: "succeeded",
          attempt: 0,
          failure: null,
          updatedAt: new Date(source.updated_at).toISOString(),
        };
        const key = JSON.stringify(file);
        if (!existingNames.has(key)) {
          list.push(file);
          existingNames.add(key);
        }
      }
      files.set(jobId, list);
    }
  }
  return files;
}

/** Who transcodes a job. Its items share one transcoder; a job without commands needs none. */
function jobExecutor(lib: LibraryDurableObject, jobId: string): "cloud" | "local" {
  return hasLocalCommand.runSync(lib.sql, {
    jobId,
  })
    ? "local"
    : "cloud";
}

export function publicJob(lib: LibraryDurableObject, job: Job, files: readonly unknown[]) {
  const parsedFiles = PublicJobDetailSchema.shape.files.parse(files);
  const completed = parsedFiles.filter((file) =>
    ["succeeded", "failed", "skipped", "cancelled"].includes(file.status),
  ).length;
  const total = parsedFiles.length;
  const filenames = [...new Set(parsedFiles.map((file) => file.filename))];
  const label =
    filenames.length === 0
      ? `${job.kind[0]!.toUpperCase()}${job.kind.slice(1)} job`
      : filenames.length === 1
        ? filenames[0]!
        : `${filenames[0]} + ${filenames.length - 1} more`;
  return PublicJobDetailSchema.parse({
    id: job.id,
    label,
    firstFilename: filenames[0] ?? null,
    fileCount: filenames.length,
    kind: job.kind,
    status: job.status,
    executor: jobExecutor(lib, job.id),
    progress: {
      processed: completed,
      total,
      percent: total === 0 ? 0 : Math.round((completed / total) * 100),
    },
    requestedAt: job.requestedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    updatedAt: job.updatedAt,
    files: parsedFiles,
  });
}

export function jobCursor(lib: LibraryDurableObject, createdAt: number, jobId: string): string {
  return btoa(JSON.stringify([createdAt, jobId]))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

export function parseJobCursor(
  lib: LibraryDurableObject,
  value: string | null,
): [number, string] | null {
  if (!value) {
    return null;
  }
  try {
    const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
    const padding = "=".repeat((4 - (normalized.length % 4)) % 4);
    const parsed: unknown = JSON.parse(atob(normalized + padding));
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      !Number.isSafeInteger(parsed[0]) ||
      typeof parsed[1] !== "string"
    ) {
      return null;
    }
    return [parsed[0], parsed[1]];
  } catch {
    return null;
  }
}

export function listJobs(
  lib: LibraryDurableObject,
  page: { limit?: string | undefined; cursor?: string | undefined },
) {
  const requestedLimit = Number(page.limit ?? 30);
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
    return fail(400, "Invalid job page size");
  }
  const rawCursor = page.cursor ?? null;
  const cursor = parseJobCursor(lib, rawCursor);
  if (rawCursor && !cursor) {
    return fail(400, "Invalid job cursor");
  }
  const rows = cursor
    ? listJobsBeforeCursor.runSync(lib.sql, {
        createdAt: cursor[0],
        jobId: cursor[1],
        limit: requestedLimit + 1,
      })
    : listJobsQuery.runSync(lib.sql, {
        limit: requestedLimit + 1,
      });
  const hasMore = rows.length > requestedLimit;
  const pageRows = rows.slice(0, requestedLimit);
  const storedJobs = [...pageRows].map((row) =>
    JobSchema.parse({
      ...(JSON.parse(row.payload) as object),
      status: row.status,
    }),
  );
  const filesByJob = jobFiles(
    lib,
    storedJobs.map((job) => job.id),
  );
  const jobs = storedJobs.map((job) => {
    const { files: _files, ...summary } = publicJob(lib, job, filesByJob.get(job.id) ?? []);
    return PublicJobSummarySchema.parse(summary);
  });
  const last = pageRows.at(-1);
  return ok({
    jobs,
    page: {
      hasMore,
      nextCursor: hasMore && last ? jobCursor(lib, last.created_at, last.job_id!) : null,
    },
  });
}

export function getJob(lib: LibraryDurableObject, caller: LibraryCaller, jobId: string) {
  const row = getVisibleJob.runSync(lib.sql, {
    jobId,
  });
  if (!row) {
    return fail(404, "Job was not found");
  }
  const job = JobSchema.parse({
    ...(JSON.parse(row.payload) as object),
    status: row.status,
  });
  const detail = publicJob(lib, job, jobFiles(lib, [jobId]).get(jobId) ?? []);
  const profile = requestedProfile(lib, caller);
  if (profile.kind !== "owner") {
    return ok(detail);
  }
  const importedTracks = [...lib.sql.exec(importedTracksQuery, jobId)];
  return ok(PublicJobDetailSchema.parse({ ...detail, importedTracks }));
}

export interface CreatedJob {
  /** False when the idempotency key named a job that already existed. */
  created: boolean;
  job: Job;
  commands: TransformCommand[];
}

export function createJob(lib: LibraryDurableObject, request: unknown): LibraryResult<CreatedJob> {
  const candidate = request as {
    job?: unknown;
    items?: unknown[];
    artifacts?: unknown[];
    command?: unknown;
    commands?: unknown[];
    idempotencyKey?: string;
  };
  const parsedJob = JobSchema.safeParse(candidate.job);
  const parsedItems = (candidate.items ?? []).map((item) => JobItemSchema.safeParse(item));
  const parsedArtifacts = (candidate.artifacts ?? []).map((artifact) =>
    ArtifactSchema.safeParse(artifact),
  );
  const parsedCommands = (candidate.commands ?? (candidate.command ? [candidate.command] : [])).map(
    (command) => TransformCommandSchema.safeParse(command),
  );
  if (
    !parsedJob.success ||
    parsedCommands.length === 0 ||
    parsedCommands.some((result) => !result.success) ||
    typeof candidate.idempotencyKey !== "string" ||
    candidate.idempotencyKey.length < 16 ||
    candidate.idempotencyKey.length > 256 ||
    parsedItems.length === 0 ||
    parsedItems.some((result) => !result.success) ||
    parsedArtifacts.some((result) => !result.success) ||
    // Only an inspection, which measures a file without producing media, plans no artifact.
    (parsedArtifacts.length === 0 &&
      !parsedCommands.every((result) => result.success && result.data.inspectPlan !== undefined))
  ) {
    return fail(400, "Invalid job definition");
  }
  const body: {
    job: Job;
    items: JobItem[];
    artifacts: Artifact[];
    commands: TransformCommand[];
    idempotencyKey: string;
  } = {
    job: parsedJob.data,
    items: parsedItems.map((result) => {
      if (!result.success) {
        throw new Error("unreachable");
      }
      return result.data;
    }),
    artifacts: parsedArtifacts.map((result) => {
      if (!result.success) {
        throw new Error("unreachable");
      }
      return result.data;
    }),
    commands: parsedCommands.map((result) => {
      if (!result.success) {
        throw new Error("unreachable");
      }
      return result.data;
    }),
    idempotencyKey: candidate.idempotencyKey,
  };
  const itemIds = new Set(body.items.map((item) => item.id));
  if (
    itemIds.size !== body.items.length ||
    body.job.itemIds.length !== itemIds.size ||
    body.job.itemIds.some((id) => !itemIds.has(id)) ||
    body.items.some((item) => item.jobId !== body.job.id) ||
    body.artifacts.some((artifact) => !itemIds.has(artifact.itemId)) ||
    body.commands.length !== itemIds.size ||
    new Set(body.commands.map((command) => command.itemId)).size !== itemIds.size ||
    new Set(body.commands.map((command) => command.idempotencyKey)).size !== body.commands.length ||
    body.commands.some((command) => command.jobId !== body.job.id || !itemIds.has(command.itemId))
  ) {
    return fail(400, "Job relationships are inconsistent");
  }
  const existing = getJobByIdempotencyKey.runSync(lib.sql, {
    idempotencyKey: body.idempotencyKey,
  });
  if (existing) {
    const existingJob = JobSchema.parse(JSON.parse(existing.payload));
    return ok({
      created: false,
      job: existingJob,
      commands: listJobCommands
        .runSync(lib.sql, {
          jobId: existingJob.id,
        })
        .map((row) => TransformCommandSchema.parse(JSON.parse(row.command))),
    });
  }
  const now = Date.now();
  lib.ctx.storage.transactionSync(() => {
    insertJob.runSync(lib.sql, {
      jobId: body.job.id,
      payload: JSON.stringify(body.job),
      command: JSON.stringify(body.commands[0]),
      idempotencyKey: body.idempotencyKey,
      createdAt: now,
      updatedAt: now,
    });
    for (const item of body.items) {
      insertJobItem.runSync(lib.sql, {
        itemId: item.id,
        jobId: item.jobId,
        payload: JSON.stringify(item),
        updatedAt: now,
      });
    }
    for (const command of body.commands) {
      insertJobCommand.runSync(lib.sql, {
        itemId: command.itemId,
        jobId: command.jobId,
        command: JSON.stringify(command),
        idempotencyKey: command.idempotencyKey,
      });
    }
    for (const artifact of body.artifacts) {
      insertArtifact.runSync(lib.sql, {
        artifactId: artifact.id,
        itemId: artifact.itemId,
        payload: JSON.stringify(artifact),
        updatedAt: now,
      });
    }
  });
  lib.announceJobs();
  return ok({ created: true, job: body.job, commands: body.commands });
}

/** The transform commands of a job, with the status of each item. */
export function jobItems(lib: LibraryDurableObject, jobId: string) {
  return ok({
    items: listJobItemsWithCommands
      .runSync(lib.sql, {
        jobId,
      })
      .map((row) => ({
        status: row.status,
        command: TransformCommandSchema.parse(JSON.parse(row.command)),
      })),
  });
}

/** Returns a failed job's failed items to pending, and their commands to send again. */
export function retryJob(lib: LibraryDurableObject, jobId: string, options?: RetryJobRequest) {
  const job = getJobStatus.runSync(lib.sql, {
    jobId,
  });
  if (!job) {
    return fail(404, "Transform job was not found");
  }
  if (!["failed", "partially_succeeded"].includes(job.status)) {
    return fail(409, "Only failed jobs can be retried");
  }
  const resolution = options?.embeddedCue;
  if (resolution?.mode === "encoding") {
    const failedRows = options?.itemId
      ? (() => {
          const row = getFailedItemWithCommand.runSync(lib.sql, {
            jobId,
            itemId: options.itemId,
          });
          return row ? [row] : [];
        })()
      : listFailedItemsWithCommands.runSync(lib.sql, {
          jobId,
        });
    const candidates = failedRows
      .map((row) => ({
        itemId: row.item_id,
        item: JobItemSchema.parse(JSON.parse(row.payload)),
        command: TransformCommandSchema.parse(JSON.parse(row.command)),
      }))
      .filter(({ item }) => Boolean(item.pendingEmbeddedCue));
    if (candidates.length === 0) {
      return fail(409, "No failed item is waiting for an embedded CUE encoding");
    }
    if (candidates.length > 1) {
      return fail(400, "itemId is required when multiple items have pending embedded CUE sheets");
    }
    const target = candidates[0]!;
    const pending = target.item.pendingEmbeddedCue!;
    const resolved = resolveEmbeddedCueBytes(
      decodeBase64Bytes(pending.rawBase64),
      pending.audioDurationMs,
      resolution.encoding,
    );
    if (resolved.status !== "ok") {
      return fail(
        422,
        resolved.status === "invalid"
          ? resolved.message
          : "Embedded CUE sheet encoding is still ambiguous",
      );
    }
    const replanned = replanCommandForEmbeddedCue(
      target.command,
      target.item.filename ?? "audio",
      resolved.sheet,
      resolved.cueFile,
      pending.sourceMetadata,
    );
    lib.ctx.storage.transactionSync(() => {
      applyReplannedCommand(lib, jobId, target.itemId, replanned, {
        keepRunning: false,
      });
    });
    return ok({ commands: pendingCommands(lib, jobId, [target.itemId]) });
  }

  if (resolution?.mode === "ignore") {
    const targetItemIds = options?.itemId
      ? (() => {
          const row = getFailedItemId.runSync(lib.sql, {
            jobId,
            itemId: options.itemId,
          });
          return row ? [row.item_id] : [];
        })()
      : listFailedItemIds
          .runSync(lib.sql, {
            jobId,
          })
          .flatMap(({ item_id }) => (item_id === null ? [] : [item_id]));
    if (targetItemIds.length === 0) {
      return fail(409, "No failed item matched the retry request");
    }
    lib.ctx.storage.transactionSync(() => {
      for (const itemId of targetItemIds) {
        disableEmbeddedCue.runSync(lib.sql, {
          jobId,
          itemId,
        });
        clearPendingEmbeddedCue.runSync(lib.sql, {
          jobId,
          itemId,
        });
      }
      restartItems(lib, jobId, ["failed"], targetItemIds);
    });
    return ok({
      commands: pendingCommands(lib, jobId, targetItemIds),
    });
  }

  const targetItemIds = options?.itemId ? [options.itemId] : undefined;
  lib.ctx.storage.transactionSync(() => {
    restartItems(lib, jobId, ["failed"], targetItemIds);
  });
  return ok({
    commands: pendingCommands(lib, jobId, targetItemIds),
  });
}

/**
 * Hands what remains of a job for local transcoding to the server, with the commands to send to
 * it. The computer that had begun on an item loses its claim, so its late result is refused.
 */
export function moveJobToCloud(lib: LibraryDurableObject, jobId: string) {
  const job = getVisibleJobStatus.runSync(lib.sql, {
    jobId,
  });
  if (!job) {
    return fail(404, "Transform job was not found");
  }
  if (jobExecutor(lib, jobId) !== "local") {
    return fail(409, "The server already transcodes this job");
  }
  if (["succeeded", "cancelled"].includes(job.status)) {
    return fail(409, "The job is finished");
  }
  lib.ctx.storage.transactionSync(() => {
    setJobExecutorCloud.runSync(lib.sql, { jobId });
    restartItems(lib, jobId, ["pending", "running", "failed"]);
  });
  return ok({ commands: pendingCommands(lib, jobId) });
}

/** Returns the items in `statuses` to pending, without what earlier attempts left. */
function restartItems(
  lib: LibraryDurableObject,
  jobId: string,
  statuses: readonly string[],
  itemIds?: readonly string[],
) {
  const now = Date.now();
  const itemFilter = itemIds?.length
    ? ` AND item_id IN (${itemIds.map(() => "?").join(", ")})`
    : "";
  const itemBindings = itemIds?.length ? itemIds : [];
  lib.sql.exec(
    `UPDATE job_items
        SET status = 'pending',
            payload = json_set(
              payload, '$.status', 'pending', '$.error', json('null'),
              '$.updatedAt', ?
            ),
            lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE job_id = ? AND status IN (${statuses.map(() => "?").join(", ")})${itemFilter}`,
    new Date(now).toISOString(),
    now,
    jobId,
    ...statuses,
    ...itemBindings,
  );
  lib.sql.exec(
    `UPDATE artifacts
        SET status = 'planned', object_key = NULL, checksum = NULL,
            payload = json_set(
              payload, '$.status', 'planned', '$.objectKey', json('null'),
              '$.error', json('null'), '$.updatedAt', ?
            ),
            updated_at = ?
      WHERE item_id IN (
        SELECT item_id FROM job_items WHERE job_id = ? AND status = 'pending'${itemFilter}
      )`,
    new Date(now).toISOString(),
    now,
    jobId,
    ...itemBindings,
  );
  recomputeJob(lib, jobId);
}

function pendingCommands(
  lib: LibraryDurableObject,
  jobId: string,
  itemIds?: readonly string[],
): TransformCommand[] {
  const itemFilter = itemIds?.length
    ? ` AND commands.item_id IN (${itemIds.map(() => "?").join(", ")})`
    : "";
  return [
    ...lib.sql.exec<{ command: string }>(
      `SELECT commands.command
           FROM job_commands commands
           JOIN job_items items ON items.item_id = commands.item_id
          WHERE commands.job_id = ? AND items.status = 'pending'${itemFilter}
          ORDER BY commands.item_id`,
      jobId,
      ...(itemIds?.length ? itemIds : []),
    ),
  ].map((row) => TransformCommandSchema.parse(JSON.parse(row.command)));
}

/**
 * Gives up the items of a job that did not succeed: they leave the job, and their uploaded
 * files are deleted unless a track or image uses them. A job left with no item is removed.
 * Returns the source files deleted, for the upload records to follow.
 */
function discardUnfinishedItems(lib: LibraryDurableObject, jobId: string) {
  const items = listUnfinishedItems.runSync(lib.sql, {
    jobId,
  });
  const commands = items.map(({ command }) => TransformCommandSchema.parse(JSON.parse(command)));
  const sourceFileIds = commands.map(({ sourceFileId }) => sourceFileId);
  // A device that converts the job may still upload what it was converting, until its upload
  // URLs expire; whatever it uploads then belongs to nothing, and is deleted once it can no
  // longer arrive.
  const lateUploads = commands
    .filter(({ executor }) => executor === "local")
    .flatMap((command) =>
      plannedArtifacts(command).map((artifact) => artifact.destinationObjectKey),
    );
  const afterUploads = Date.now() + LOCAL_UPLOAD_URL_SECONDS * 1_000 + 10 * 60 * 1_000;
  let deleted: string[] = [];
  let removed = false;
  lib.ctx.storage.transactionSync(() => {
    for (const { item_id: itemId } of items) {
      // Outputs of a failed attempt are queued already; this catches any left behind, and the
      // deletion consumer keeps every object an entity still references.
      for (const { object_key: objectKey } of listItemArtifactKeys.runSync(lib.sql, {
        itemId,
      })) {
        if (objectKey !== null) {
          insertDiscardedDeletion.runSync(lib.sql, {
            objectKey,
            nextAttemptAt: Date.now(),
          });
        }
      }
      deleteItemArtifacts.runSync(lib.sql, {
        itemId,
      });
      deleteItemCommand.runSync(lib.sql, {
        itemId,
      });
      deleteItem.runSync(lib.sql, {
        itemId,
      });
    }
    for (const objectKey of lateUploads) {
      // An output uploaded already waits with the rest, which deletes it all at once.
      upsertLateUploadDeletion.runSync(lib.sql, {
        objectKey,
        nextAttemptAt: afterUploads,
      });
    }
    const remaining = countJobItems.runSync(lib.sql, {
      jobId,
    })?.count;
    removed = !remaining;
    if (removed) {
      deleteJobCommands.runSync(lib.sql, {
        jobId,
      });
      deleteJob.runSync(lib.sql, {
        jobId,
      });
    } else {
      recomputeJob(lib, jobId);
    }
    const deletes = unusedSourceFileDeletes(lib, sourceFileIds);
    applySourceFileDeletes(lib, deletes, "discarded_job");
    deleted = deletes.map(({ entityId }) => entityId);
  });
  return { removed, deletedSourceFileIds: deleted };
}

/**
 * Removes a job from the import history that is finished, or that waits for the computer which
 * imported it. Files it did not import are deleted; what it imported stays in the library.
 */
export function removeJob(lib: LibraryDurableObject, jobId: string) {
  const job = getVisibleJobStatus.runSync(lib.sql, {
    jobId,
  });
  if (!job) {
    return fail(404, "Transform job was not found");
  }
  const unfinished = ["queued", "running"].includes(job.status);
  if (unfinished && jobExecutor(lib, jobId) !== "local") {
    return fail(409, "The server still works on this job");
  }
  let deletedSourceFileIds: string[] = [];
  if (unfinished || ["failed", "partially_succeeded"].includes(job.status)) {
    const discarded = discardUnfinishedItems(lib, jobId);
    deletedSourceFileIds = discarded.deletedSourceFileIds;
    if (discarded.removed) {
      return ok({ removed: true, deletedSourceFileIds });
    }
  }
  hideJob.runSync(lib.sql, {
    hiddenAt: Date.now(),
    jobId,
  });
  return ok({ removed: true, deletedSourceFileIds });
}

export interface JobItemClaim {
  itemId: string;
  owner: string;
  leaseMillis?: number;
}

/** Leases a pending item, or one whose lease ran out, to the transcoder named `owner`. */
export function claimJobItem(lib: LibraryDurableObject, jobId: string, claim: JobItemClaim) {
  const body = claim;
  if (!body.itemId || !body.owner || body.owner.length > 256) {
    return fail(400, "Invalid claim request");
  }
  const now = Date.now();
  const requestedLease = body.leaseMillis ?? 21_600_000;
  if (!Number.isSafeInteger(requestedLease) || requestedLease < 60_000) {
    return fail(400, "Invalid lease duration");
  }
  const leaseExpiresAt = now + Math.min(requestedLease, 21_600_000);
  const claimed =
    claimJobItemQuery.runSync(lib.sql, {
      updatedAtIso: new Date(now).toISOString(),
      owner: body.owner,
      leaseExpiresAt,
      now,
      jobId,
      itemId: body.itemId,
    }) !== null;
  if (claimed) {
    recomputeJob(lib, jobId);
  }
  const claimedItem = getItemAttempt.runSync(lib.sql, {
    jobId,
    itemId: body.itemId,
  });
  return ok({
    claimed,
    leaseExpiresAt,
    fence: claimedItem?.attempt ?? 0,
  });
}

export interface JobItemCompletion {
  itemId: string;
  owner: string;
  fence: number;
  result: TransformResult;
}

/** Records a leased item's result, and imports what it produced when every artifact is ready. */
export function completeJobItem(
  lib: LibraryDurableObject,
  jobId: string,
  completion: JobItemCompletion,
) {
  const body = completion;
  const item = getItemLease.runSync(lib.sql, {
    jobId,
    itemId: body.itemId,
  });
  const leaseDecision = finalizeLeaseDecision(
    item
      ? {
          status: item.status,
          leaseOwner: item.lease_owner,
          attempt: item.attempt,
        }
      : undefined,
    body.owner,
    body.fence,
  );
  if (leaseDecision === "duplicate") {
    return ok({ duplicate: true });
  }
  if (leaseDecision === "reject") {
    return fail(409, "Job item lease is not owned by this workflow");
  }
  const artifactIds = new Set(
    listItemArtifactIds
      .runSync(lib.sql, {
        itemId: body.itemId,
      })
      .map(({ artifact_id }) => artifact_id!),
  );
  const jobRow = getJobCommand.runSync(lib.sql, {
    jobId,
    itemId: body.itemId,
  });
  if (!jobRow) {
    return fail(404, "Transform job was not found");
  }
  const command = TransformCommandSchema.parse(JSON.parse(jobRow.command));
  // Besides what was planned, a result holds the outputs of the pictures the file embeds.
  const isInspect = command.inspectPlan !== undefined;
  const planned = new Map(
    plannedArtifacts(command).map((artifact) => [artifact.artifactId as string, artifact]),
  );
  const resultIds = new Set<string>(body.result.artifacts?.map(({ artifactId }) => artifactId));
  const pictureOutputs = isInspect
    ? []
    : (body.result.artifacts ?? []).filter(({ artifactId }) => !artifactIds.has(artifactId));
  const inspectExpectedIds =
    command.inspectPlan?.kind === "image"
      ? [command.inspectPlan.imageId]
      : (command.inspectPlan?.tracks.map(({ trackId }) => trackId) ?? []);
  if (
    !body.result.artifacts ||
    resultIds.size !== body.result.artifacts.length ||
    (isInspect
      ? resultIds.size !== inspectExpectedIds.length ||
        inspectExpectedIds.some((id) => !resultIds.has(id))
      : [...artifactIds].some((artifactId) => !resultIds.has(artifactId)) ||
        pictureOutputs.some(
          ({ artifactId, outcome }) => outcome !== "ready" || !planned.has(artifactId),
        ))
  ) {
    return fail(400, "Transform result does not match planned artifacts");
  }
  const allReady = isInspect
    ? body.result.artifacts.every((artifact) => artifact.outcome === "ready")
    : allPlannedArtifactsReady(
        body.result.artifacts.map(({ artifactId }) => planned.get(artifactId)!),
        body.result.artifacts,
      );
  const itemStatus = allReady ? "succeeded" : "failed";
  // Failed and discarded artifacts carry no object; only their outcome is stored.
  const artifacts: CompletedArtifact[] = body.result.artifacts.map((artifact) =>
    artifact.outcome === "ready"
      ? artifact
      : { outcome: artifact.outcome, artifactId: artifact.artifactId },
  );
  try {
    lib.ctx.storage.transactionSync(() => {
      if (allReady) {
        // Only now is there a record of the pictures, so room the file did not use costs nothing.
        for (const { artifactId } of pictureOutputs) {
          const spec = planned.get(artifactId)!.spec;
          insertArtifactIfMissing.runSync(lib.sql, {
            artifactId,
            itemId: body.itemId,
            payload: JSON.stringify(
              ArtifactSchema.parse({
                id: artifactId,
                itemId: body.itemId,
                kind: spec.kind,
                status: "planned",
                objectKey: null,
                error: null,
                revision: 0,
                updatedAt: new Date().toISOString(),
              }),
            ),
            updatedAt: Date.now(),
          });
        }
        materializeIngest(
          lib,
          command,
          artifacts,
          body.result.sourceMetadata,
          body.result.source,
          body.result.pictures,
        );
        storeSourceFileTags(lib, command.sourceFileId, body.result.rawSourceTags);
        recordSourceDigests(lib, command, body.result.source);
      }
      if (!isInspect) {
        for (const artifact of artifacts) {
          completeArtifact.runSync(lib.sql, {
            status: artifact.outcome,
            objectKey: artifact.objectKey ?? null,
            checksum: artifact.sha256 ?? null,
            objectKeyJson: JSON.stringify(artifact.objectKey ?? null),
            updatedAtIso: new Date().toISOString(),
            updatedAt: Date.now(),
            artifactId: artifact.artifactId,
            itemId: body.itemId,
          });
        }
      }
      completeJobItemQuery.runSync(lib.sql, {
        status: itemStatus,
        updatedAtIso: new Date().toISOString(),
        updatedAt: Date.now(),
        jobId,
        itemId: body.itemId,
        owner: body.owner,
        fence: body.fence,
      });
      if (allReady) {
        // The outputs are recorded above, so what the file made can be told from them.
        recordIngestExpectations(lib, command);
      }
      if (body.result.skippedPictures) {
        setItemSkippedPictures.runSync(lib.sql, {
          skippedPicturesJson: JSON.stringify(body.result.skippedPictures),
          jobId,
          itemId: body.itemId,
        });
      }
      recomputeJob(lib, jobId);
    });
  } catch (error) {
    return fail(
      409,
      error instanceof Error ? error.message : "Failed to materialize ingest result",
    );
  }
  return ok({ duplicate: false });
}

export interface JobItemFailure {
  itemId: string;
  owner: string;
  fence: number;
  error: unknown;
  retryable: boolean;
}

/** Records that a leased item failed, returning it to pending when the failure is retryable. */
export function failJobItem(lib: LibraryDurableObject, jobId: string, failure: JobItemFailure) {
  const body = failure;
  const item = getItemLease.runSync(lib.sql, {
    jobId,
    itemId: body.itemId,
  });
  if (
    finalizeLeaseDecision(
      item
        ? {
            status: item.status,
            leaseOwner: item.lease_owner,
            attempt: item.attempt,
          }
        : undefined,
      body.owner,
      body.fence,
    ) !== "apply"
  ) {
    return fail(409, "Job item lease is not owned by this workflow");
  }
  lib.ctx.storage.transactionSync(() => {
    failJobItemQuery.runSync(lib.sql, {
      status: body.retryable ? "pending" : "failed",
      errorJson: JSON.stringify(body.error),
      updatedAtIso: new Date().toISOString(),
      updatedAt: Date.now(),
      jobId,
      itemId: body.itemId,
      owner: body.owner,
      fence: body.fence,
    });
    recomputeJob(lib, jobId);
  });
  return ok(null);
}

/** Brings a job's status up to date with its files, and tells the open pages it moved on. */
export function recomputeJob(lib: LibraryDurableObject, jobId: string): void {
  lib.announceJobs();
  const counts = countItemsByStatus.runSync(lib.sql, {
    jobId,
  });
  const map = new Map(counts.map(({ status, count }) => [status, count]));
  const total = counts.reduce((sum, item) => sum + item.count, 0);
  const succeeded = map.get("succeeded") ?? 0;
  const failed = map.get("failed") ?? 0;
  const cancelled = map.get("cancelled") ?? 0;
  const terminal = succeeded + failed + cancelled + (map.get("skipped") ?? 0);
  const status =
    terminal === total
      ? succeeded > 0 && terminal > succeeded
        ? "partially_succeeded"
        : failed > 0
          ? "failed"
          : succeeded > 0
            ? "succeeded"
            : "cancelled"
      : (map.get("pending") ?? 0) === total
        ? "queued"
        : "running";
  const now = new Date().toISOString();
  const terminalTimestamp = terminal === total ? now : null;
  updateJobStatus.runSync(lib.sql, {
    status,
    updatedAtIso: now,
    finishedAtJson: JSON.stringify(terminalTimestamp),
    updatedAt: Date.now(),
    jobId,
  });
}
