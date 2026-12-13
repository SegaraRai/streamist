import {
  ArtifactSchema,
  EntitySchema,
  JobDiagnosticsSchema,
  JobItemSchema,
  JobSchema,
  PublicJobDetailSchema,
  PublicJobSummarySchema,
  TransformCommandSchema,
  type Artifact,
  type Job,
  type JobItem,
  type SourceFileKind,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core";

import { finalizeLeaseDecision } from "../jobs/job-lease.ts";
import { importedTracksQuery } from "../jobs/job-tracks.ts";
import { sanitizeDiagnosticMessage } from "../ops/diagnostics.ts";
import { allPlannedArtifactsReady } from "../uploads/ingest-plan.ts";
import { jsonError } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { persistEntity } from "./entities.ts";
import { materializeIngest } from "./ingest.ts";
import { requestedProfile } from "./profiles.ts";
import { currentRevision } from "./store.ts";

export function jobFiles(
  lib: LibraryDurableObject,
  jobIds?: readonly string[],
): Map<string, unknown[]> {
  if (jobIds?.length === 0) {
    return new Map();
  }
  const where = jobIds ? `WHERE i.job_id IN (${jobIds.map(() => "?").join(", ")})` : "";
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
    }>(
      `SELECT i.job_id, i.payload AS item_payload, i.status, i.attempt,
              source.source_file_id, source.source_id, source.filename, source.kind
         FROM job_items AS i
         LEFT JOIN entities AS source_entity
           ON source_entity.entity_type = 'sourceFile'
          AND source_entity.entity_id = json_extract(i.payload, '$.sourceFileId')
          AND source_entity.deleted = 0
         LEFT JOIN source_files AS source
           ON source.source_file_id = source_entity.entity_id
         ${where}
        ORDER BY i.job_id, i.item_id`,
      ...(jobIds ?? []),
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
    const filename = hasSource ? row.filename! : "Unknown file";
    const kind = hasSource ? row.kind! : "audio";
    if (hasSource) {
      const sourceIds = sourceIdsByJob.get(row.job_id) ?? new Set<string>();
      sourceIds.add(row.source_id!);
      sourceIdsByJob.set(row.job_id, sourceIds);
      const itemFileIds = itemFileIdsByJob.get(row.job_id) ?? new Set<string>();
      itemFileIds.add(row.source_file_id!);
      itemFileIdsByJob.set(row.job_id, itemFileIds);
    }
    const list = files.get(row.job_id) ?? [];
    list.push({
      filename,
      kind,
      status: item.status,
      attempt: item.attempt,
      failure: item.error ? { code: item.error.code, retryable: item.error.retryable } : null,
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
          WHERE entity.deleted = 0
            AND source.source_id IN (${sourceIds.map(() => "?").join(", ")})
          ORDER BY entity.updated_at, source.source_file_id`,
        ...sourceIds,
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
    kind: job.kind,
    status: job.status,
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

export function listJobs(lib: LibraryDurableObject, url: URL): Response {
  const requestedLimit = Number(url.searchParams.get("limit") ?? 30);
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
    return jsonError("Invalid job page size", 400);
  }
  const rawCursor = url.searchParams.get("cursor");
  const cursor = parseJobCursor(lib, rawCursor);
  if (rawCursor && !cursor) {
    return jsonError("Invalid job cursor", 400);
  }
  const rows = cursor
    ? [
        ...lib.sql.exec<{ payload: string; status: string; created_at: number; job_id: string }>(
          `SELECT payload, status, created_at, job_id FROM jobs
            WHERE created_at < ? OR (created_at = ? AND job_id < ?)
            ORDER BY created_at DESC, job_id DESC LIMIT ?`,
          cursor[0],
          cursor[0],
          cursor[1],
          requestedLimit + 1,
        ),
      ]
    : [
        ...lib.sql.exec<{ payload: string; status: string; created_at: number; job_id: string }>(
          "SELECT payload, status, created_at, job_id FROM jobs ORDER BY created_at DESC, job_id DESC LIMIT ?",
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
  return Response.json({
    ok: true,
    data: {
      jobs,
      page: {
        hasMore,
        nextCursor: hasMore && last ? jobCursor(lib, last.created_at, last.job_id) : null,
      },
    },
  });
}

export function getJob(lib: LibraryDurableObject, jobId: string, request: Request): Response {
  const row = [
    ...lib.sql.exec<{ payload: string; status: string }>(
      "SELECT payload, status FROM jobs WHERE job_id = ?",
      jobId,
    ),
  ][0];
  if (!row) {
    return jsonError("Job was not found", 404);
  }
  const job = JobSchema.parse({
    ...(JSON.parse(row.payload) as object),
    status: row.status,
  });
  const detail = publicJob(lib, job, jobFiles(lib, [jobId]).get(jobId) ?? []);
  const profile = requestedProfile(
    lib,
    request,
    request.headers.get("x-streamist-owner-name") ?? undefined,
  );
  if (profile.kind !== "owner") {
    return Response.json({ ok: true, data: detail });
  }
  const importedTracks = [...lib.sql.exec(importedTracksQuery, jobId)];
  return Response.json({
    ok: true,
    data: PublicJobDetailSchema.parse({ ...detail, importedTracks }),
  });
}

export function jobDiagnostics(lib: LibraryDurableObject, jobId: string): Response {
  const jobRow = [
    ...lib.sql.exec<{
      payload: string;
      command: string;
      status: string;
      idempotency_key: string;
    }>(
      `SELECT payload, command, status, idempotency_key
         FROM jobs WHERE job_id = ?`,
      jobId,
    ),
  ][0];
  if (!jobRow) {
    return jsonError("Job was not found", 404);
  }
  const job = JobSchema.parse({
    ...(JSON.parse(jobRow.payload) as object),
    status: jobRow.status,
  });
  const now = Date.now();
  const items = [
    ...lib.sql.exec<{
      payload: string;
      status: string;
      attempt: number;
      lease_owner: string | null;
      lease_expires_at: number | null;
    }>(
      `SELECT payload, status, attempt, lease_owner, lease_expires_at
         FROM job_items WHERE job_id = ? ORDER BY item_id`,
      jobId,
    ),
  ].map((row) => {
    const item = JobItemSchema.parse({
      ...(JSON.parse(row.payload) as object),
      status: row.status,
      attempt: row.attempt,
    });
    return {
      ...item,
      error: item.error
        ? { ...item.error, message: sanitizeDiagnosticMessage(item.error.message) }
        : null,
      leased:
        row.lease_owner !== null && row.lease_expires_at !== null && row.lease_expires_at > now,
      leaseExpiresAt:
        row.lease_expires_at === null ? null : new Date(row.lease_expires_at).toISOString(),
    };
  });
  const artifacts = [
    ...lib.sql.exec<{
      payload: string;
      status: string;
      object_key: string | null;
    }>(
      `SELECT a.payload, a.status, a.object_key
         FROM artifacts a
         JOIN job_items i ON i.item_id = a.item_id
        WHERE i.job_id = ?
        ORDER BY a.item_id, a.artifact_id`,
      jobId,
    ),
  ].map((row) => {
    const artifact = ArtifactSchema.parse({
      ...(JSON.parse(row.payload) as object),
      status: row.status,
      objectKey: row.object_key,
    });
    return {
      ...artifact,
      error: artifact.error
        ? { ...artifact.error, message: sanitizeDiagnosticMessage(artifact.error.message) }
        : null,
    };
  });
  const commands = [
    ...lib.sql.exec<{ command: string }>(
      "SELECT command FROM job_commands WHERE job_id = ? ORDER BY item_id",
      jobId,
    ),
  ].map((row) => TransformCommandSchema.parse(JSON.parse(row.command)));
  const plans = commands.map(
    ({ expectedSourceSha256: _checksum, idempotencyKey: _idempotencyKey, ...plan }) => plan,
  );
  const diagnostics = JobDiagnosticsSchema.parse({
    job,
    items,
    artifacts,
    idempotencyKey: jobRow.idempotency_key,
    plan: plans[0],
    plans,
  });
  return Response.json({ ok: true, data: diagnostics });
}

export async function createJob(lib: LibraryDurableObject, request: Request): Promise<Response> {
  const candidate = await request.json<{
    job?: unknown;
    items?: unknown[];
    artifacts?: unknown[];
    command?: unknown;
    commands?: unknown[];
    idempotencyKey?: string;
  }>();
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
    return jsonError("Invalid job definition", 400);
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
    return jsonError("Job relationships are inconsistent", 400);
  }
  const existing = [
    ...lib.sql.exec<{ payload: string; command: string }>(
      "SELECT payload, command FROM jobs WHERE idempotency_key = ?",
      body.idempotencyKey,
    ),
  ][0];
  if (existing) {
    const existingJob = JobSchema.parse(JSON.parse(existing.payload));
    return Response.json({
      created: false,
      job: existingJob,
      command: JSON.parse(existing.command),
      commands: [
        ...lib.sql.exec<{ command: string }>(
          "SELECT command FROM job_commands WHERE job_id = ? ORDER BY item_id",
          existingJob.id,
        ),
      ].map((row) => JSON.parse(row.command)),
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
  return Response.json(
    { created: true, job: body.job, command: body.commands[0], commands: body.commands },
    { status: 201 },
  );
}

export async function importMigrationBatch(
  lib: LibraryDurableObject,
  request: Request,
): Promise<Response> {
  const body = await request.json<{ batchId?: string; userId?: string; entities?: unknown[] }>();
  if (!body.batchId || !body.userId || !Array.isArray(body.entities)) {
    return jsonError("Invalid migration batch", 400);
  }
  const existing = [
    ...lib.sql.exec<{ batch_id: string; end_revision: number }>(
      "SELECT batch_id, end_revision FROM migration_batches WHERE batch_id = ?",
      body.batchId,
    ),
  ][0];
  if (existing) {
    return Response.json({ outcome: "duplicate", revision: existing.end_revision });
  }
  const parsedEntities = body.entities.map((candidate) => EntitySchema.safeParse(candidate));
  if (parsedEntities.some((result) => !result.success)) {
    return jsonError("Migration contains an invalid entity", 400);
  }
  const entities = parsedEntities
    .map((result) => {
      if (!result.success) {
        throw new Error("unreachable");
      }
      return result.data;
    })
    .toSorted(
      (left, right) => Number(left.entityType === "image") - Number(right.entityType === "image"),
    );
  if (
    entities.some((entity) =>
      entity.entityType === "user" ? entity.id !== body.userId : entity.userId !== body.userId,
    )
  ) {
    return jsonError("Migration entity ownership mismatch", 400);
  }
  const startRevision = currentRevision(lib);
  let revision = startRevision;
  lib.ctx.storage.transactionSync(() => {
    for (const entity of entities) {
      revision += 1;
      const migrated = {
        ...entity,
        revision,
        updatedAt: new Date().toISOString(),
      };
      const entityId = "id" in migrated ? migrated.id : body.userId;
      persistEntity(lib, EntitySchema.parse(migrated), revision, Date.now());
      lib.sql.exec(
        `INSERT INTO sync_events(revision, event_id, mutation_id, operation, occurred_at)
         VALUES (?, ?, NULL, ?, ?)`,
        revision,
        crypto.randomUUID(),
        JSON.stringify({
          type: "put",
          entityType: migrated.entityType,
          entityId,
          value: migrated,
        }),
        new Date().toISOString(),
      );
    }
    lib.sql.exec(
      "UPDATE library_state SET revision = ?, updated_at = ? WHERE singleton = 1",
      revision,
      Date.now(),
    );
    lib.sql.exec(
      `INSERT INTO migration_batches
        (batch_id, start_revision, end_revision, entity_count, applied_at)
       VALUES (?, ?, ?, ?, ?)`,
      body.batchId,
      startRevision,
      revision,
      entities.length,
      Date.now(),
    );
  });
  return Response.json({ outcome: "applied", revision, count: entities.length });
}

export async function handleJobCommand(
  lib: LibraryDurableObject,
  request: Request,
  url: URL,
): Promise<Response> {
  const [, , , jobId, action] = url.pathname.split("/");
  if (!jobId || !action) {
    return jsonError("Invalid job command", 400);
  }
  if (action === "commands") {
    return Response.json({
      ok: true,
      data: {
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
      },
    });
  }
  if (action === "retry") {
    const job = [
      ...lib.sql.exec<{ status: string }>("SELECT status FROM jobs WHERE job_id = ?", jobId),
    ][0];
    if (!job) {
      return jsonError("Transform job was not found", 404);
    }
    if (!["failed", "partially_succeeded"].includes(job.status)) {
      return jsonError("Only failed jobs can be retried", 409);
    }
    const now = Date.now();
    lib.ctx.storage.transactionSync(() => {
      lib.sql.exec(
        `UPDATE job_items
            SET status = 'pending',
                payload = json_set(
                  payload, '$.status', 'pending', '$.error', json('null'),
                  '$.updatedAt', ?
                ),
                lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
          WHERE job_id = ? AND status = 'failed'`,
        new Date(now).toISOString(),
        now,
        jobId,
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
            SELECT item_id FROM job_items WHERE job_id = ? AND status = 'pending'
          )`,
        new Date(now).toISOString(),
        now,
        jobId,
      );
      recomputeJob(lib, jobId);
    });
    return Response.json({
      ok: true,
      data: {
        commands: [
          ...lib.sql.exec<{ command: string }>(
            `SELECT commands.command
               FROM job_commands commands
               JOIN job_items items ON items.item_id = commands.item_id
              WHERE commands.job_id = ? AND items.status = 'pending'
              ORDER BY commands.item_id`,
            jobId,
          ),
        ].map((row) => TransformCommandSchema.parse(JSON.parse(row.command))),
      },
    });
  }
  if (action === "claim") {
    const body = await request.json<{ itemId: string; owner: string; leaseMillis?: number }>();
    if (!body.itemId || !body.owner || body.owner.length > 256) {
      return jsonError("Invalid claim request", 400);
    }
    const now = Date.now();
    const requestedLease = body.leaseMillis ?? 21_600_000;
    if (!Number.isSafeInteger(requestedLease) || requestedLease < 60_000) {
      return jsonError("Invalid lease duration", 400);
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
    return Response.json({
      claimed: cursor.rowsWritten > 0,
      leaseExpiresAt,
      fence: claimedItem?.attempt ?? 0,
    });
  }
  if (action === "complete") {
    const body = await request.json<{
      itemId: string;
      owner: string;
      fence: number;
      result: {
        sourceMetadata?: TransformResult["sourceMetadata"];
        artifacts?: Array<{
          outcome: "ready" | "failed" | "discarded";
          artifactId: string;
          objectKey?: string;
          byteSize?: number;
          sha256?: string;
          durationMs?: number;
          width?: number;
          height?: number;
        }>;
      };
    }>();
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
      return Response.json({ ok: true, duplicate: true });
    }
    if (leaseDecision === "reject") {
      return jsonError("Job item lease is not owned by this workflow", 409);
    }
    const artifactIds = new Set(
      [
        ...lib.sql.exec<{ artifact_id: string }>(
          "SELECT artifact_id FROM artifacts WHERE item_id = ?",
          body.itemId,
        ),
      ].map(({ artifact_id }) => artifact_id),
    );
    if (
      !body.result.artifacts ||
      body.result.artifacts.length !== artifactIds.size ||
      body.result.artifacts.some((artifact) => !artifactIds.has(artifact.artifactId))
    ) {
      return jsonError("Transform result does not match planned artifacts", 400);
    }
    const jobRow = [
      ...lib.sql.exec<{ command: string }>(
        "SELECT command FROM job_commands WHERE job_id = ? AND item_id = ?",
        jobId,
        body.itemId,
      ),
    ][0];
    if (!jobRow) {
      return jsonError("Transform job was not found", 404);
    }
    const command = TransformCommandSchema.parse(JSON.parse(jobRow.command));
    const allReady = allPlannedArtifactsReady(command.artifacts, body.result.artifacts);
    const itemStatus = allReady ? "succeeded" : "failed";
    try {
      lib.ctx.storage.transactionSync(() => {
        if (allReady) {
          materializeIngest(lib, command, body.result.artifacts ?? [], body.result.sourceMetadata);
        }
        for (const artifact of body.result.artifacts ?? []) {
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
        recomputeJob(lib, jobId);
      });
    } catch (error) {
      return jsonError(
        error instanceof Error ? error.message : "Failed to materialize ingest result",
        409,
      );
    }
    return Response.json({ ok: true });
  }
  if (action === "fail") {
    const body = await request.json<{
      itemId: string;
      owner: string;
      fence: number;
      error: unknown;
      retryable: boolean;
    }>();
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
      return jsonError("Job item lease is not owned by this workflow", 409);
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
    return Response.json({ ok: true });
  }
  return jsonError("Unknown job command", 404);
}

export function recomputeJob(lib: LibraryDurableObject, jobId: string): void {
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
