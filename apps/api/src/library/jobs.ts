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
  type SourceFileKind,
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
  const where = jobIds ? "WHERE i.job_id IN (SELECT value FROM json_each(?))" : "";
  const rows = [
    ...lib.sql.exec<{
      job_id: string;
      item_payload: string;
      status: string;
      attempt: number;
      source_file_id: string | null;
      source_id: string | null;
      filename: string | null;
      kind: SourceFileKind | null;
      job_kind: string | null;
    }>(
      `SELECT i.job_id, i.payload AS item_payload, i.status, i.attempt,
              source.source_file_id, source.source_id, source.filename, source.kind,
              json_extract(job.payload, '$.kind') AS job_kind
         FROM job_items AS i
         LEFT JOIN jobs AS job ON job.job_id = i.job_id
         LEFT JOIN entities AS source_entity
           ON source_entity.entity_type = 'sourceFile'
          AND source_entity.entity_id = json_extract(i.payload, '$.sourceFileId')
          AND source_entity.deleted = 0
         LEFT JOIN source_files AS source
           ON source.source_file_id = source_entity.entity_id
         ${where}
        ORDER BY i.job_id, i.item_id`,
      ...(jobIds ? [JSON.stringify(jobIds)] : []),
    ),
  ];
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
    const related = [
      ...lib.sql.exec<{
        source_file_id: string;
        source_id: string;
        filename: string;
        kind: SourceFileKind;
        updated_at: number;
      }>(
        `SELECT source.source_file_id, source.source_id, source.filename, source.kind,
                entity.updated_at
           FROM source_files AS source
           JOIN entities AS entity
             ON entity.entity_type = 'sourceFile' AND entity.entity_id = source.source_file_id
          WHERE entity.deleted = 0 AND source.parent_source_file_id IS NULL
            AND source.source_id IN (SELECT value FROM json_each(?))
          ORDER BY entity.updated_at, source.source_file_id`,
        JSON.stringify(sourceIds),
      ),
    ];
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
  const local = [
    ...lib.sql.exec(
      `SELECT 1 FROM job_commands
        WHERE job_id = ? AND json_extract(command, '$.executor') = 'local' LIMIT 1`,
      jobId,
    ),
  ];
  return local.length ? "local" : "cloud";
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
    ? [
        ...lib.sql.exec<{ payload: string; status: string; created_at: number; job_id: string }>(
          `SELECT payload, status, created_at, job_id FROM jobs
            WHERE hidden_at IS NULL AND (created_at < ? OR (created_at = ? AND job_id < ?))
            ORDER BY created_at DESC, job_id DESC LIMIT ?`,
          cursor[0],
          cursor[0],
          cursor[1],
          requestedLimit + 1,
        ),
      ]
    : [
        ...lib.sql.exec<{ payload: string; status: string; created_at: number; job_id: string }>(
          `SELECT payload, status, created_at, job_id FROM jobs WHERE hidden_at IS NULL
            ORDER BY created_at DESC, job_id DESC LIMIT ?`,
          requestedLimit + 1,
        ),
      ];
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
      nextCursor: hasMore && last ? jobCursor(lib, last.created_at, last.job_id) : null,
    },
  });
}

export function getJob(lib: LibraryDurableObject, caller: LibraryCaller, jobId: string) {
  const row = [
    ...lib.sql.exec<{ payload: string; status: string }>(
      "SELECT payload, status FROM jobs WHERE job_id = ? AND hidden_at IS NULL",
      jobId,
    ),
  ][0];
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
    parsedArtifacts.length === 0 ||
    parsedArtifacts.some((result) => !result.success)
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
  const existing = [
    ...lib.sql.exec<{ payload: string; command: string }>(
      "SELECT payload, command FROM jobs WHERE idempotency_key = ?",
      body.idempotencyKey,
    ),
  ][0];
  if (existing) {
    const existingJob = JobSchema.parse(JSON.parse(existing.payload));
    return ok({
      created: false,
      job: existingJob,
      commands: [
        ...lib.sql.exec<{ command: string }>(
          "SELECT command FROM job_commands WHERE job_id = ? ORDER BY item_id",
          existingJob.id,
        ),
      ].map((row) => TransformCommandSchema.parse(JSON.parse(row.command))),
    });
  }
  const now = Date.now();
  lib.ctx.storage.transactionSync(() => {
    lib.sql.exec(
      `INSERT INTO jobs(job_id, payload, command, status, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, 'queued', ?, ?, ?)`,
      body.job.id,
      JSON.stringify(body.job),
      JSON.stringify(body.commands[0]),
      body.idempotencyKey,
      now,
      now,
    );
    for (const item of body.items) {
      lib.sql.exec(
        `INSERT INTO job_items(item_id, job_id, payload, status, updated_at)
         VALUES (?, ?, ?, 'pending', ?)`,
        item.id,
        item.jobId,
        JSON.stringify(item),
        now,
      );
    }
    for (const command of body.commands) {
      lib.sql.exec(
        `INSERT INTO job_commands(item_id, job_id, command, idempotency_key)
         VALUES (?, ?, ?, ?)`,
        command.itemId,
        command.jobId,
        JSON.stringify(command),
        command.idempotencyKey,
      );
    }
    for (const artifact of body.artifacts) {
      lib.sql.exec(
        `INSERT INTO artifacts(artifact_id, item_id, payload, status, updated_at)
         VALUES (?, ?, ?, 'planned', ?)`,
        artifact.id,
        artifact.itemId,
        JSON.stringify(artifact),
        now,
      );
    }
  });
  lib.announceJobs();
  return ok({ created: true, job: body.job, commands: body.commands });
}

/** The transform commands of a job, with the status of each item. */
export function jobItems(lib: LibraryDurableObject, jobId: string) {
  return ok({
    items: [
      ...lib.sql.exec<{ status: string; command: string }>(
        `SELECT items.status, commands.command
             FROM job_commands commands
             JOIN job_items items ON items.item_id = commands.item_id
            WHERE commands.job_id = ?
            ORDER BY commands.item_id`,
        jobId,
      ),
    ].map((row) => ({
      status: row.status,
      command: TransformCommandSchema.parse(JSON.parse(row.command)),
    })),
  });
}

/** Returns a failed job's failed items to pending, and their commands to send again. */
export function retryJob(lib: LibraryDurableObject, jobId: string, options?: RetryJobRequest) {
  const job = [
    ...lib.sql.exec<{ status: string }>("SELECT status FROM jobs WHERE job_id = ?", jobId),
  ][0];
  if (!job) {
    return fail(404, "Transform job was not found");
  }
  if (!["failed", "partially_succeeded"].includes(job.status)) {
    return fail(409, "Only failed jobs can be retried");
  }
  const resolution = options?.embeddedCue;
  if (resolution?.mode === "encoding") {
    const failedRows = [
      ...lib.sql.exec<{ item_id: string; payload: string; command: string }>(
        `SELECT i.item_id, i.payload, c.command
           FROM job_items i
           JOIN job_commands c ON c.item_id = i.item_id
          WHERE i.job_id = ? AND i.status = 'failed'
            ${options?.itemId ? "AND i.item_id = ?" : ""}`,
        ...(options?.itemId ? [jobId, options.itemId] : [jobId]),
      ),
    ];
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
    const targetItemIds = [
      ...lib.sql.exec<{ item_id: string }>(
        `SELECT item_id FROM job_items
          WHERE job_id = ? AND status = 'failed'
            ${options?.itemId ? "AND item_id = ?" : ""}`,
        ...(options?.itemId ? [jobId, options.itemId] : [jobId]),
      ),
    ].map(({ item_id }) => item_id);
    if (targetItemIds.length === 0) {
      return fail(409, "No failed item matched the retry request");
    }
    lib.ctx.storage.transactionSync(() => {
      for (const itemId of targetItemIds) {
        lib.sql.exec(
          `UPDATE job_commands
              SET command = json_set(command, '$.allowEmbeddedCue', json('false'))
            WHERE job_id = ? AND item_id = ?`,
          jobId,
          itemId,
        );
        lib.sql.exec(
          `UPDATE job_items
              SET payload = json_remove(payload, '$.pendingEmbeddedCue')
            WHERE job_id = ? AND item_id = ?`,
          jobId,
          itemId,
        );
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
  const job = [
    ...lib.sql.exec<{ status: string }>(
      "SELECT status FROM jobs WHERE job_id = ? AND hidden_at IS NULL",
      jobId,
    ),
  ][0];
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
    lib.sql.exec(
      "UPDATE job_commands SET command = json_set(command, '$.executor', 'cloud') WHERE job_id = ?",
      jobId,
    );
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
  const items = [
    ...lib.sql.exec<{ item_id: string; command: string }>(
      `SELECT items.item_id, commands.command
         FROM job_items items
         JOIN job_commands commands ON commands.item_id = items.item_id
        WHERE items.job_id = ? AND items.status NOT IN ('succeeded', 'skipped')`,
      jobId,
    ),
  ];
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
      for (const { object_key: objectKey } of lib.sql.exec<{ object_key: string }>(
        "SELECT object_key FROM artifacts WHERE item_id = ? AND object_key IS NOT NULL",
        itemId,
      )) {
        lib.sql.exec(
          `INSERT INTO deletion_outbox(object_key, reason, attempt, next_attempt_at)
           VALUES (?, 'discarded_job', 0, ?)
           ON CONFLICT(object_key) DO NOTHING`,
          objectKey,
          Date.now(),
        );
      }
      lib.sql.exec("DELETE FROM artifacts WHERE item_id = ?", itemId);
      lib.sql.exec("DELETE FROM job_commands WHERE item_id = ?", itemId);
      lib.sql.exec("DELETE FROM job_items WHERE item_id = ?", itemId);
    }
    for (const objectKey of lateUploads) {
      // An output uploaded already waits with the rest, which deletes it all at once.
      lib.sql.exec(
        `INSERT INTO deletion_outbox(object_key, reason, attempt, next_attempt_at)
         VALUES (?, 'discarded_job', 0, ?)
         ON CONFLICT(object_key) DO UPDATE SET
           next_attempt_at = MAX(next_attempt_at, excluded.next_attempt_at),
           completed_at = NULL, attempt = 0`,
        objectKey,
        afterUploads,
      );
    }
    const remaining = [
      ...lib.sql.exec<{ count: number }>(
        "SELECT COUNT(*) AS count FROM job_items WHERE job_id = ?",
        jobId,
      ),
    ][0]?.count;
    removed = !remaining;
    if (removed) {
      lib.sql.exec("DELETE FROM job_commands WHERE job_id = ?", jobId);
      lib.sql.exec("DELETE FROM jobs WHERE job_id = ?", jobId);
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
  const job = [
    ...lib.sql.exec<{ status: string }>(
      "SELECT status FROM jobs WHERE job_id = ? AND hidden_at IS NULL",
      jobId,
    ),
  ][0];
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
  lib.sql.exec("UPDATE jobs SET hidden_at = ? WHERE job_id = ?", Date.now(), jobId);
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
  const cursor = lib.sql.exec(
    `UPDATE job_items
        SET status = 'running',
            payload = json_set(payload, '$.status', 'running', '$.updatedAt', ?),
            lease_owner = ?, lease_expires_at = ?,
            attempt = attempt + 1, updated_at = ?
      WHERE job_id = ? AND item_id = ?
        AND (
          status = 'pending'
          OR (status = 'running' AND lease_expires_at < ?)
        )`,
    new Date(now).toISOString(),
    body.owner,
    leaseExpiresAt,
    now,
    jobId,
    body.itemId,
    now,
  );
  if (cursor.rowsWritten > 0) {
    recomputeJob(lib, jobId);
  }
  const claimedItem = [
    ...lib.sql.exec<{ attempt: number }>(
      "SELECT attempt FROM job_items WHERE job_id = ? AND item_id = ?",
      jobId,
      body.itemId,
    ),
  ][0];
  return ok({
    claimed: cursor.rowsWritten > 0,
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
  const item = [
    ...lib.sql.exec<{ status: string; lease_owner: string | null; attempt: number }>(
      "SELECT status, lease_owner, attempt FROM job_items WHERE job_id = ? AND item_id = ?",
      jobId,
      body.itemId,
    ),
  ][0];
  const leaseDecision = finalizeLeaseDecision(
    item && {
      status: item.status,
      leaseOwner: item.lease_owner,
      attempt: item.attempt,
    },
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
    [
      ...lib.sql.exec<{ artifact_id: string }>(
        "SELECT artifact_id FROM artifacts WHERE item_id = ?",
        body.itemId,
      ),
    ].map(({ artifact_id }) => artifact_id),
  );
  const jobRow = [
    ...lib.sql.exec<{ command: string }>(
      "SELECT command FROM job_commands WHERE job_id = ? AND item_id = ?",
      jobId,
      body.itemId,
    ),
  ][0];
  if (!jobRow) {
    return fail(404, "Transform job was not found");
  }
  const command = TransformCommandSchema.parse(JSON.parse(jobRow.command));
  // Besides what was planned, a result holds the outputs of the pictures the file embeds.
  const planned = new Map(
    plannedArtifacts(command).map((artifact) => [artifact.artifactId as string, artifact]),
  );
  const resultIds = new Set<string>(body.result.artifacts?.map(({ artifactId }) => artifactId));
  const pictureOutputs = (body.result.artifacts ?? []).filter(
    ({ artifactId }) => !artifactIds.has(artifactId),
  );
  if (
    !body.result.artifacts ||
    resultIds.size !== body.result.artifacts.length ||
    [...artifactIds].some((artifactId) => !resultIds.has(artifactId)) ||
    pictureOutputs.some(
      ({ artifactId, outcome }) => outcome !== "ready" || !planned.has(artifactId),
    )
  ) {
    return fail(400, "Transform result does not match planned artifacts");
  }
  const allReady = allPlannedArtifactsReady(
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
          lib.sql.exec(
            `INSERT INTO artifacts(artifact_id, item_id, payload, status, updated_at)
             VALUES (?, ?, ?, 'planned', ?)
             ON CONFLICT(artifact_id) DO NOTHING`,
            artifactId,
            body.itemId,
            JSON.stringify(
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
            Date.now(),
          );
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
      for (const artifact of artifacts) {
        lib.sql.exec(
          `UPDATE artifacts
            SET status = ?, object_key = ?, checksum = ?,
                payload = json_set(
                  payload, '$.status', ?, '$.objectKey', json(?),
                  '$.updatedAt', ?
                ),
                updated_at = ?
          WHERE artifact_id = ? AND item_id = ?`,
          artifact.outcome,
          artifact.objectKey ?? null,
          artifact.sha256 ?? null,
          artifact.outcome,
          JSON.stringify(artifact.objectKey ?? null),
          new Date().toISOString(),
          Date.now(),
          artifact.artifactId,
          body.itemId,
        );
      }
      lib.sql.exec(
        `UPDATE job_items SET status = ?,
          payload = json_set(payload, '$.status', ?, '$.error', json('null'),
                             '$.updatedAt', ?),
          lease_owner = NULL,
          lease_expires_at = NULL, updated_at = ?
        WHERE job_id = ? AND item_id = ? AND status = 'running'
          AND lease_owner = ? AND attempt = ?`,
        itemStatus,
        itemStatus,
        new Date().toISOString(),
        Date.now(),
        jobId,
        body.itemId,
        body.owner,
        body.fence,
      );
      if (allReady) {
        // The outputs are recorded above, so what the file made can be told from them.
        recordIngestExpectations(lib, command);
      }
      if (body.result.skippedPictures) {
        lib.sql.exec(
          `UPDATE job_items SET payload = json_set(payload, '$.skippedPictures', ?)
            WHERE job_id = ? AND item_id = ?`,
          body.result.skippedPictures,
          jobId,
          body.itemId,
        );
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
  const item = [
    ...lib.sql.exec<{ status: string; lease_owner: string | null; attempt: number }>(
      "SELECT status, lease_owner, attempt FROM job_items WHERE job_id = ? AND item_id = ?",
      jobId,
      body.itemId,
    ),
  ][0];
  if (
    finalizeLeaseDecision(
      item && {
        status: item.status,
        leaseOwner: item.lease_owner,
        attempt: item.attempt,
      },
      body.owner,
      body.fence,
    ) !== "apply"
  ) {
    return fail(409, "Job item lease is not owned by this workflow");
  }
  lib.ctx.storage.transactionSync(() => {
    lib.sql.exec(
      `UPDATE job_items SET status = ?,
          payload = json_set(payload, '$.status', ?, '$.error', json(?),
                             '$.updatedAt', ?),
          lease_owner = NULL,
          lease_expires_at = NULL, updated_at = ?
        WHERE job_id = ? AND item_id = ? AND status = 'running'
          AND lease_owner = ? AND attempt = ?`,
      body.retryable ? "pending" : "failed",
      body.retryable ? "pending" : "failed",
      JSON.stringify(body.error),
      new Date().toISOString(),
      Date.now(),
      jobId,
      body.itemId,
      body.owner,
      body.fence,
    );
    recomputeJob(lib, jobId);
  });
  return ok(null);
}

/** Brings a job's status up to date with its files, and tells the open pages it moved on. */
export function recomputeJob(lib: LibraryDurableObject, jobId: string): void {
  lib.announceJobs();
  const counts = [
    ...lib.sql.exec<{ status: string; count: number }>(
      "SELECT status, COUNT(*) AS count FROM job_items WHERE job_id = ? GROUP BY status",
      jobId,
    ),
  ];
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
  lib.sql.exec(
    `UPDATE jobs SET status = ?,
        payload = json_set(
          payload, '$.status', ?, '$.updatedAt', ?,
          '$.startedAt', CASE
            WHEN ? = 'running' AND json_extract(payload, '$.startedAt') IS NULL THEN ?
            ELSE json_extract(payload, '$.startedAt')
          END,
          '$.finishedAt', json(?)
        ),
        updated_at = ? WHERE job_id = ?`,
    status,
    status,
    now,
    status,
    now,
    JSON.stringify(terminalTimestamp),
    Date.now(),
    jobId,
  );
}
