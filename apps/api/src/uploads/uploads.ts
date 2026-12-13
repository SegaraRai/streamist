import {
  CheckpointUploadPartsRequestSchema,
  CommitUploadSourceRequestSchema,
  CompleteUploadRequestSchema,
  CreateUploadRequestSchema,
  CueAudioBindingSchema,
  PendingUploadSchema,
  PushMutationsResponseSchema,
  SignUploadPartsRequestSchema,
  TransformCommandSchema,
  cueFileForBinding,
  decodeCueSheet,
  parseCueSheet,
  validateCueSheet,
  type CueFile,
  type SourceFileKind,
  type TransformCommand,
} from "@streamist/core";
import { Hono } from "hono";

import type { Env, SessionUser } from "../env.ts";
import { signR2Object } from "../media/storage.ts";
import { structuredLog } from "../ops/observability.ts";
import { requireMediaTransform } from "../ops/readiness.ts";
import { safeObjectKey, uuidV7 } from "../utils.ts";
import { resolveIngestCollectionIds, sameDestination } from "./ingest-plan.ts";
import { planImageVariants, planUploadTracks } from "./transform-variants.ts";
import { normalizeCompleteMultipartParts } from "./upload-plan.ts";

type Variables = { user: SessionUser };
export const uploads = new Hono<{ Bindings: Env; Variables: Variables }>();

const MULTIPART_THRESHOLD = 64 * 1024 * 1024;
const PART_SIZE = 64 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const STALE_UPLOAD_AGE_MS = 24 * 60 * 60 * 1_000;

interface PendingUploadRow {
  user_id: string;
  source_id: string;
  source_file_id: string;
  upload_id: string | null;
  filename: string;
  kind: SourceFileKind;
  media_type: string;
  byte_size: number;
  created_at: number;
  last_activity_at: number;
  object_key: string;
  cue_binding: string | null;
}

interface CompletedCueUploadRow {
  source_id: string;
  source_file_id: string;
  object_key: string;
  filename: string;
  media_type: string;
  byte_size: number;
  expected_sha256: string;
  created_at: number;
}

interface CompletedUploadRow {
  source_id: string;
  source_file_id: string;
  object_key: string;
  filename: string;
  kind: SourceFileKind;
  media_type: string;
  byte_size: number;
  expected_sha256: string;
  image_owner: string | null;
  cue_binding: string | null;
  status: "pending" | "completed" | "aborted";
  created_at: number;
}

export async function mutationBatchSucceeded(
  response: Response,
  expectedReceipts: number,
): Promise<boolean> {
  if (!response.ok) {
    return false;
  }
  const parsed = PushMutationsResponseSchema.safeParse(await response.json());
  return (
    parsed.success &&
    parsed.data.ok &&
    parsed.data.data.receipts.length === expectedReceipts &&
    parsed.data.data.receipts.every(({ outcome }) => ["applied", "duplicate"].includes(outcome))
  );
}

function parseStoredCueBinding(value: string | null) {
  if (value === null) {
    return null;
  }
  return CueAudioBindingSchema.parse(JSON.parse(value));
}

function cueReleaseDate(cue: ReturnType<typeof parseCueSheet> | null): string | null {
  const declared = cue?.rems.find(({ key }) => key === "DATE")?.value ?? null;
  const match = declared?.match(/^(\d{4})(?:[-/.](\d{2})(?:[-/.](\d{2}))?)?/u);
  return match ? `${match[1]}-${match[2] ?? "01"}-${match[3] ?? "01"}` : null;
}

async function loadCheckpointedParts(env: Env, sourceFileId: string) {
  const rows = await env.ACCOUNTS.prepare(
    `SELECT part_number, etag, byte_size FROM upload_parts
      WHERE source_file_id = ? ORDER BY part_number`,
  )
    .bind(sourceFileId)
    .all<{ part_number: number; etag: string; byte_size: number }>();
  return rows.results.map((row) => ({
    partNumber: row.part_number,
    etag: row.etag,
    byteSize: row.byte_size,
  }));
}

async function pendingUploadResponse(env: Env, row: PendingUploadRow) {
  if (!safeObjectKey(row.user_id, row.object_key)) {
    throw new Error("Invalid upload object key");
  }
  const expiresAt = new Date(Date.now() + 900_000).toISOString();
  return PendingUploadSchema.parse({
    sourceId: row.source_id,
    sourceFileId: row.source_file_id,
    mode: row.upload_id ? "multipart" : "single",
    uploadId: row.upload_id,
    filename: row.filename,
    kind: row.kind,
    cueBinding: parseStoredCueBinding(row.cue_binding),
    mediaType: row.media_type,
    byteSize: row.byte_size,
    createdAt: new Date(row.created_at).toISOString(),
    lastActivityAt: new Date(row.last_activity_at).toISOString(),
    uploadUrl: row.upload_id ? null : await signR2Object(env, row.object_key, "PUT"),
    expiresAt: row.upload_id ? null : expiresAt,
    checkpointedParts: await loadCheckpointedParts(env, row.source_file_id),
  });
}

async function abortPendingUpload(
  env: Env,
  row: Pick<PendingUploadRow, "object_key" | "upload_id">,
  userId: string,
) {
  if (!safeObjectKey(userId, row.object_key)) {
    throw new Error("Invalid upload object key");
  }
  if (row.upload_id) {
    await env.MEDIA.resumeMultipartUpload(row.object_key, row.upload_id).abort();
  } else {
    await env.MEDIA.delete(row.object_key);
  }
}

export async function cleanupStaleUploads(
  env: Env,
  staleBefore = Date.now() - STALE_UPLOAD_AGE_MS,
): Promise<{ aborted: number; failed: number }> {
  const rows = await env.ACCOUNTS.prepare(
    `SELECT source_file_id, user_id, object_key, upload_id FROM uploads
      WHERE status = 'pending' AND last_activity_at < ?
      ORDER BY last_activity_at LIMIT 100`,
  )
    .bind(staleBefore)
    .all<{
      source_file_id: string;
      user_id: string;
      object_key: string;
      upload_id: string | null;
    }>();
  let aborted = 0;
  let failed = 0;
  for (const row of rows.results) {
    try {
      await abortPendingUpload(env, row, row.user_id);
      const result = await env.ACCOUNTS.prepare(
        `UPDATE uploads SET status = 'aborted', aborted_at = ?, last_activity_at = ?
          WHERE source_file_id = ? AND status = 'pending'`,
      )
        .bind(Date.now(), Date.now(), row.source_file_id)
        .run();
      aborted += result.meta.changes;
    } catch {
      failed += 1;
    }
  }
  return { aborted, failed };
}

uploads.get("/", async (context) => {
  const user = context.get("user");
  const rows = await context.env.ACCOUNTS.prepare(
    `SELECT user_id, source_id, source_file_id, upload_id, filename, kind, media_type, byte_size,
            created_at, last_activity_at, object_key, cue_binding
       FROM uploads WHERE user_id = ? AND status = 'pending'
       ORDER BY last_activity_at DESC LIMIT 100`,
  )
    .bind(user.id)
    .all<PendingUploadRow>();
  return context.json({
    ok: true,
    data: {
      uploads: await Promise.all(
        rows.results.map((row) => pendingUploadResponse(context.env, row)),
      ),
    },
  });
});

uploads.get("/:sourceFileId", async (context) => {
  const user = context.get("user");
  const row = await context.env.ACCOUNTS.prepare(
    `SELECT user_id, source_id, source_file_id, upload_id, filename, kind, media_type, byte_size,
            created_at, last_activity_at, object_key, cue_binding
       FROM uploads WHERE source_file_id = ? AND user_id = ? AND status = 'pending'`,
  )
    .bind(context.req.param("sourceFileId"), user.id)
    .first<PendingUploadRow>();
  if (!row) {
    return context.json({ error: "pending upload was not found" }, 404);
  }
  const now = Date.now();
  await context.env.ACCOUNTS.prepare(
    "UPDATE uploads SET last_activity_at = ? WHERE source_file_id = ? AND user_id = ?",
  )
    .bind(now, row.source_file_id, user.id)
    .run();
  row.last_activity_at = now;
  return context.json({ ok: true, data: await pendingUploadResponse(context.env, row) });
});

uploads.post("/", async (context) => {
  const unavailable = await requireMediaTransform(context.env);
  if (unavailable) {
    return unavailable;
  }
  const parsed = CreateUploadRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: parsed.error.flatten() }, 400);
  }
  if (parsed.data.byteSize > MAX_UPLOAD_BYTES) {
    return context.json({ error: "files larger than 2 GiB are not supported" }, 413);
  }
  const user = context.get("user");
  const sourceId = parsed.data.sourceId ?? uuidV7();
  const sourceFileId = uuidV7();
  const key = `users/${user.id}/sources/${sourceId}/${sourceFileId}`;
  if (parsed.data.byteSize < MULTIPART_THRESHOLD) {
    await context.env.ACCOUNTS.prepare(
      `INSERT INTO uploads
        (source_file_id, user_id, source_id, object_key, filename, kind, media_type,
         byte_size, expected_sha256, image_owner, cue_binding, status, created_at,
         last_activity_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
      .bind(
        sourceFileId,
        user.id,
        sourceId,
        key,
        parsed.data.filename,
        parsed.data.kind,
        parsed.data.mediaType,
        parsed.data.byteSize,
        parsed.data.sha256,
        parsed.data.imageOwner
          ? JSON.stringify({
              ...parsed.data.imageOwner,
              name: parsed.data.imageName ?? parsed.data.filename,
              role: parsed.data.imageRole === undefined ? "artwork" : parsed.data.imageRole,
            })
          : null,
        parsed.data.cueBinding ? JSON.stringify(parsed.data.cueBinding) : null,
        Date.now(),
        Date.now(),
      )
      .run();
    return context.json({
      ok: true,
      data: {
        mode: "single",
        sourceId,
        sourceFileId,
        uploadUrl: await signR2Object(context.env, key, "PUT"),
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
      },
    });
  }
  const upload = await context.env.MEDIA.createMultipartUpload(key, {
    httpMetadata: {
      contentType: parsed.data.mediaType,
      cacheControl: "private, max-age=14400, immutable",
    },
    customMetadata: {
      userId: user.id,
      sourceId,
      sourceFileId,
      filename: parsed.data.filename,
      expectedSha256: parsed.data.sha256,
    },
  });
  await context.env.ACCOUNTS.prepare(
    `INSERT INTO uploads
      (source_file_id, user_id, source_id, object_key, upload_id, filename,
       kind, media_type, byte_size, expected_sha256, image_owner, cue_binding, status,
       created_at, last_activity_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
  )
    .bind(
      sourceFileId,
      user.id,
      sourceId,
      key,
      upload.uploadId,
      parsed.data.filename,
      parsed.data.kind,
      parsed.data.mediaType,
      parsed.data.byteSize,
      parsed.data.sha256,
      parsed.data.imageOwner
        ? JSON.stringify({
            ...parsed.data.imageOwner,
            name: parsed.data.imageName ?? parsed.data.filename,
            role: parsed.data.imageRole === undefined ? "artwork" : parsed.data.imageRole,
          })
        : null,
      parsed.data.cueBinding ? JSON.stringify(parsed.data.cueBinding) : null,
      Date.now(),
      Date.now(),
    )
    .run();
  return context.json({
    ok: true,
    data: {
      mode: "multipart",
      sourceId,
      sourceFileId,
      uploadId: upload.uploadId,
      partSize: PART_SIZE,
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    },
  });
});

uploads.post("/parts", async (context) => {
  const parsed = SignUploadPartsRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: parsed.error.flatten() }, 400);
  }
  const user = context.get("user");
  const pending = await context.env.ACCOUNTS.prepare(
    `SELECT object_key, byte_size FROM uploads
      WHERE source_file_id = ? AND user_id = ? AND upload_id = ? AND status = 'pending'`,
  )
    .bind(parsed.data.sourceFileId, user.id, parsed.data.uploadId)
    .first<{ object_key: string; byte_size: number }>();
  if (!pending) {
    return context.json({ error: "pending multipart upload was not found" }, 404);
  }
  if (!safeObjectKey(user.id, pending.object_key)) {
    return context.json({ error: "invalid object key" }, 400);
  }
  const expectedPartCount = Math.ceil(pending.byte_size / PART_SIZE);
  if (
    new Set(parsed.data.parts.map(({ partNumber }) => partNumber)).size !==
      parsed.data.parts.length ||
    parsed.data.parts.some(({ partNumber, byteSize }) => {
      const expectedByteSize =
        partNumber === expectedPartCount
          ? pending.byte_size - PART_SIZE * (expectedPartCount - 1)
          : PART_SIZE;
      return partNumber > expectedPartCount || byteSize !== expectedByteSize;
    })
  ) {
    return context.json({ error: "upload parts do not match the declared file size" }, 400);
  }
  const key = pending.object_key;
  const parts = await Promise.all(
    parsed.data.parts.map(async (part) => ({
      partNumber: part.partNumber,
      uploadUrl: await signR2Object(context.env, key, "PUT", {
        uploadId: parsed.data.uploadId,
        partNumber: part.partNumber,
      }),
    })),
  );
  await context.env.ACCOUNTS.prepare(
    "UPDATE uploads SET last_activity_at = ? WHERE source_file_id = ? AND user_id = ?",
  )
    .bind(Date.now(), parsed.data.sourceFileId, user.id)
    .run();
  return context.json({ ok: true, data: { parts } });
});

uploads.put("/:sourceFileId/parts", async (context) => {
  const parsed = CheckpointUploadPartsRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: parsed.error.flatten() }, 400);
  }
  const user = context.get("user");
  const sourceFileId = context.req.param("sourceFileId");
  const pending = await context.env.ACCOUNTS.prepare(
    `SELECT byte_size FROM uploads
      WHERE source_file_id = ? AND user_id = ? AND upload_id = ? AND status = 'pending'`,
  )
    .bind(sourceFileId, user.id, parsed.data.uploadId)
    .first<{ byte_size: number }>();
  if (!pending) {
    return context.json({ error: "pending multipart upload was not found" }, 404);
  }
  if (
    new Set(parsed.data.parts.map(({ partNumber }) => partNumber)).size !== parsed.data.parts.length
  ) {
    return context.json({ error: "duplicate part number" }, 400);
  }
  const existing = new Map(
    (await loadCheckpointedParts(context.env, sourceFileId)).map((part) => [part.partNumber, part]),
  );
  for (const part of parsed.data.parts) {
    existing.set(part.partNumber, part);
  }
  if ([...existing.values()].reduce((sum, part) => sum + part.byteSize, 0) > pending.byte_size) {
    return context.json({ error: "checkpointed parts exceed the declared file size" }, 400);
  }
  const now = Date.now();
  await context.env.ACCOUNTS.batch([
    ...parsed.data.parts.map((part) =>
      context.env.ACCOUNTS.prepare(
        `INSERT INTO upload_parts(source_file_id, part_number, etag, byte_size, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(source_file_id, part_number) DO UPDATE SET
           etag = excluded.etag, byte_size = excluded.byte_size, updated_at = excluded.updated_at`,
      ).bind(sourceFileId, part.partNumber, part.etag, part.byteSize, now),
    ),
    context.env.ACCOUNTS.prepare(
      "UPDATE uploads SET last_activity_at = ? WHERE source_file_id = ? AND user_id = ?",
    ).bind(now, sourceFileId, user.id),
  ]);
  return context.json({
    ok: true,
    data: { checkpointedParts: await loadCheckpointedParts(context.env, sourceFileId) },
  });
});

uploads.delete("/:sourceFileId", async (context) => {
  const user = context.get("user");
  const sourceFileId = context.req.param("sourceFileId");
  const row = await context.env.ACCOUNTS.prepare(
    `SELECT object_key, upload_id FROM uploads
      WHERE source_file_id = ? AND user_id = ? AND status = 'pending'`,
  )
    .bind(sourceFileId, user.id)
    .first<{ object_key: string; upload_id: string | null }>();
  if (!row) {
    return context.json({ error: "pending upload was not found" }, 404);
  }
  try {
    await abortPendingUpload(context.env, row, user.id);
  } catch {
    return context.json({ error: "object storage abort failed" }, 502);
  }
  await context.env.ACCOUNTS.prepare(
    `UPDATE uploads SET status = 'aborted', aborted_at = ?, last_activity_at = ?
      WHERE source_file_id = ? AND user_id = ? AND status = 'pending'`,
  )
    .bind(Date.now(), Date.now(), sourceFileId, user.id)
    .run();
  return context.json({ ok: true, data: { aborted: true } });
});

uploads.post("/:sourceId/:sourceFileId/complete", async (context) => {
  const parsed = CompleteUploadRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: parsed.error.flatten() }, 400);
  }
  const user = context.get("user");
  const sourceId = context.req.param("sourceId");
  const sourceFileId = context.req.param("sourceFileId");
  if (parsed.data.sourceFileId !== sourceFileId) {
    return context.json({ error: "sourceFileId does not match request path" }, 400);
  }
  const uploadRecord = await context.env.ACCOUNTS.prepare(
    `SELECT object_key, upload_id, filename, kind, media_type, byte_size, expected_sha256,
            image_owner, cue_binding
       FROM uploads
      WHERE source_file_id = ? AND source_id = ? AND user_id = ? AND status = 'pending'`,
  )
    .bind(sourceFileId, sourceId, user.id)
    .first<{
      object_key: string;
      upload_id: string | null;
      filename: string;
      kind: SourceFileKind;
      media_type: string;
      byte_size: number;
      expected_sha256: string;
      image_owner: string | null;
      cue_binding: string | null;
    }>();
  if (!uploadRecord) {
    return context.json({ error: "pending upload was not found" }, 404);
  }
  const imageOwner = uploadRecord.image_owner
    ? (JSON.parse(uploadRecord.image_owner) as {
        type: "album" | "artist" | "playlist";
        id: string;
        name: string;
        role: "artwork" | "heroBackground" | null;
      })
    : undefined;
  let cueBinding: ReturnType<typeof parseStoredCueBinding>;
  try {
    cueBinding = parseStoredCueBinding(uploadRecord.cue_binding);
  } catch {
    return context.json({ error: "stored CUE binding is invalid" }, 409);
  }
  const key = uploadRecord.object_key;
  if (!safeObjectKey(user.id, key)) {
    return context.json({ error: "invalid object key" }, 400);
  }

  let completionParts = parsed.data.parts;
  if (uploadRecord.upload_id && completionParts.length === 0) {
    const checkpointed = await loadCheckpointedParts(context.env, sourceFileId);
    const expectedPartCount = Math.ceil(uploadRecord.byte_size / PART_SIZE);
    const completeCheckpoint =
      checkpointed.length === expectedPartCount &&
      checkpointed.every(
        (part, index) =>
          part.partNumber === index + 1 &&
          part.byteSize ===
            (part.partNumber === expectedPartCount
              ? uploadRecord.byte_size - PART_SIZE * (expectedPartCount - 1)
              : PART_SIZE),
      );
    if (!completeCheckpoint) {
      return context.json({ error: "multipart checkpoint is incomplete" }, 409);
    }
    completionParts = checkpointed.map(({ partNumber, etag }) => ({ partNumber, etag }));
  }
  if (uploadRecord.upload_id) {
    const normalizedParts = normalizeCompleteMultipartParts(
      completionParts,
      uploadRecord.byte_size,
      PART_SIZE,
    );
    if (!normalizedParts) {
      return context.json({ error: "multipart upload parts are incomplete" }, 409);
    }
    completionParts = normalizedParts;
  }
  let object = await context.env.MEDIA.head(key);
  if (uploadRecord.upload_id && !object) {
    if (parsed.data.uploadId !== uploadRecord.upload_id || completionParts.length === 0) {
      return context.json({ error: "multipart upload identity or parts are invalid" }, 400);
    }
    const upload = context.env.MEDIA.resumeMultipartUpload(key, parsed.data.uploadId);
    await upload.complete(completionParts);
  } else if (parsed.data.uploadId || completionParts.length > 0) {
    if (!uploadRecord.upload_id) {
      return context.json({ error: "single-part upload cannot include multipart data" }, 400);
    }
  }
  object ??= await context.env.MEDIA.head(key);
  if (!object) {
    return context.json({ error: "uploaded object was not found" }, 409);
  }
  if (object.size !== uploadRecord.byte_size) {
    return context.json({ error: "uploaded object size does not match declaration" }, 409);
  }
  if (uploadRecord.expected_sha256 !== parsed.data.sha256) {
    return context.json({ error: "checksum does not match upload declaration" }, 409);
  }
  if (["audio", "image", "cueSheet", "supplemental"].includes(uploadRecord.kind)) {
    const storedCueBinding = parseStoredCueBinding(uploadRecord.cue_binding);
    const library = context.env.LIBRARIES.getByName(user.durableObjectName);
    const snapshotResponse = await library.fetch("https://library.internal/snapshot");
    const snapshot = await snapshotResponse.json<{
      data: { revision: number; entities: Array<Record<string, unknown>> };
    }>();
    const existingSource = snapshot.data.entities.find(
      (entity) => entity.entityType === "source" && entity.id === sourceId,
    );
    const sourceFileIds = new Set<string>(
      Array.isArray(existingSource?.fileIds)
        ? existingSource.fileIds.filter((value): value is string => typeof value === "string")
        : [],
    );
    sourceFileIds.add(sourceFileId);
    const now = new Date().toISOString();
    const response = await library.fetch(
      `https://library.internal/mutations?userId=${encodeURIComponent(user.id)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mutations: [
            {
              mutationId: uuidV7(),
              deviceId: uuidV7(),
              userId: user.id,
              baseRevision: snapshot.data.revision,
              createdAt: now,
              operation: {
                type: "put",
                entityType: "source",
                entityId: sourceId,
                value: {
                  entityType: "source",
                  id: sourceId,
                  userId: user.id,
                  kind: "upload",
                  filename: uploadRecord.filename,
                  fileIds: [...sourceFileIds],
                  revision: snapshot.data.revision + 1,
                  createdAt:
                    typeof existingSource?.createdAt === "string" ? existingSource.createdAt : now,
                  updatedAt: now,
                },
              },
            },
            {
              mutationId: uuidV7(),
              deviceId: uuidV7(),
              userId: user.id,
              baseRevision: snapshot.data.revision + 1,
              createdAt: now,
              operation: {
                type: "put",
                entityType: "sourceFile",
                entityId: sourceFileId,
                value: {
                  entityType: "sourceFile",
                  id: sourceFileId,
                  sourceId,
                  userId: user.id,
                  kind: uploadRecord.kind,
                  filename: uploadRecord.filename,
                  mediaType: uploadRecord.media_type,
                  byteSize: object.size,
                  sha256: parsed.data.sha256,
                  objectKey: key,
                  parentSourceFileId: null,
                  cueSheetFileId: storedCueBinding?.cueSheetSourceFileId ?? null,
                  cueFileIndex: storedCueBinding?.cueFileIndex ?? null,
                  cueFileName: storedCueBinding?.cueFileName ?? null,
                  revision: snapshot.data.revision + 2,
                  createdAt: now,
                  updatedAt: now,
                },
              },
            },
          ],
        }),
      },
    );
    if (!(await mutationBatchSucceeded(response, 2))) {
      console.error(
        structuredLog("error", "upload.metadata_failed", {
          userId: user.id,
          sourceId,
          sourceFileId,
          kind: uploadRecord.kind,
        }),
      );
      return context.json({ error: "file metadata update failed" }, 409);
    }
    await context.env.ACCOUNTS.prepare(
      `UPDATE uploads SET status = 'completed', completed_at = ?
        WHERE source_file_id = ? AND user_id = ? AND status = 'pending'`,
    )
      .bind(Date.now(), sourceFileId, user.id)
      .run();
    console.info(
      structuredLog("info", "upload.stored", {
        userId: user.id,
        sourceId,
        sourceFileId,
        kind: uploadRecord.kind,
      }),
    );
    return context.json({ ok: true, data: { outcome: "stored" } });
  }
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const snapshotResponse = await library.fetch("https://library.internal/snapshot");
  const snapshot = await snapshotResponse.json<{
    data: { revision: number; entities: Array<Record<string, unknown>> };
  }>();
  const jobId = uuidV7();
  const itemId = uuidV7();
  let cueFile: CueFile | undefined;
  let cueTitle: string | null = null;
  let cuePerformer: string | null = null;
  let cueGenre: string | null = null;
  let cueDate: string | null = null;
  let cueCatalog: string | null = null;
  let cueSongwriter: string | null = null;
  let cueSheetFileId: string | null = null;
  let boundCueUpload: CompletedCueUploadRow | null = null;
  let repairBoundCueEntity = false;
  if (uploadRecord.kind === "audio") {
    const cueEntities = snapshot.data.entities.filter(
      (entity) =>
        entity.entityType === "sourceFile" &&
        entity.sourceId === sourceId &&
        entity.kind === "cueSheet" &&
        typeof entity.objectKey === "string",
    );
    if (!cueBinding && cueEntities.length > 0) {
      return context.json({ error: "audio in a CUE source requires an explicit binding" }, 422);
    }
    if (cueBinding) {
      boundCueUpload = await context.env.ACCOUNTS.prepare(
        `SELECT source_id, source_file_id, object_key, filename, media_type, byte_size,
                expected_sha256, created_at
           FROM uploads
          WHERE source_file_id = ? AND source_id = ? AND user_id = ?
            AND kind = 'cueSheet' AND status = 'completed'`,
      )
        .bind(cueBinding.cueSheetSourceFileId, sourceId, user.id)
        .first<CompletedCueUploadRow>();
      if (!boundCueUpload || !safeObjectKey(user.id, boundCueUpload.object_key)) {
        return context.json({ error: "bound CUE source file was not found" }, 409);
      }
      repairBoundCueEntity = !cueEntities.some(
        (entity) => entity.id === cueBinding.cueSheetSourceFileId && entity.userId === user.id,
      );
      const cueObject = await context.env.MEDIA.get(boundCueUpload.object_key);
      if (!cueObject) {
        return context.json({ error: "bound CUE object was not found" }, 409);
      }
      try {
        const cue = parseCueSheet(decodeCueSheet(await cueObject.arrayBuffer()));
        validateCueSheet(cue);
        cueFile = cueFileForBinding(cue, cueBinding);
        cueTitle = cue.title;
        cuePerformer = cue.performer;
        cueCatalog = cue.catalog;
        cueSongwriter = cue.songwriter;
        cueGenre = cue.rems.find(({ key: cueKey }) => cueKey === "GENRE")?.value ?? null;
        const declaredDate = cue.rems.find(({ key: cueKey }) => cueKey === "DATE")?.value ?? null;
        const matchedDate = declaredDate?.match(/^(\d{4})(?:[-/.](\d{2})(?:[-/.](\d{2}))?)?/u);
        cueDate = matchedDate
          ? `${matchedDate[1]}-${matchedDate[2] ?? "01"}-${matchedDate[3] ?? "01"}`
          : null;
      } catch {
        return context.json({ error: "bound CUE file is invalid or no longer matches" }, 422);
      }
      cueSheetFileId = cueBinding.cueSheetSourceFileId;
    }
  }
  const plannedTracks =
    uploadRecord.kind === "audio"
      ? planUploadTracks(user.id, uploadRecord.filename, cueFile, cuePerformer)
      : [];
  const albumTitle = cueTitle ?? uploadRecord.filename.replace(/\.[^.]+$/u, "");
  const { artistIds, primaryArtistId } = resolveIngestCollectionIds(
    snapshot.data.entities,
    plannedTracks.map(({ artistName }) => artistName),
    cuePerformer,
    uuidV7,
  );
  const albumId = uuidV7();
  const imageId = uploadRecord.kind === "image" ? uuidV7() : undefined;
  const embeddedArtworkId = uploadRecord.kind === "audio" ? uuidV7() : undefined;
  const imageVariants = imageId ? planImageVariants(user.id, imageId, "input") : [];
  const audioVariants = plannedTracks.flatMap(({ variants }) => variants);
  const embeddedArtworkVariants = embeddedArtworkId
    ? planImageVariants(user.id, embeddedArtworkId, "embedded_artwork")
    : [];
  const variants = [...audioVariants, ...imageVariants, ...embeddedArtworkVariants];
  const command: TransformCommand = TransformCommandSchema.parse({
    schemaVersion: 1,
    idempotencyKey: `transform:${user.id}:${sourceFileId}:${parsed.data.sha256}`,
    userId: user.id,
    jobId,
    itemId,
    sourceFileId,
    sourceObjectKey: key,
    expectedSourceSha256: parsed.data.sha256,
    artifacts: variants,
    ingestPlan:
      uploadRecord.kind === "audio"
        ? {
            useSourceMetadata: !cueFile,
            artists: [...artistIds].map(([name, id]) => ({ id, name, sortName: null })),
            album: {
              id: albumId,
              title: albumTitle,
              primaryArtistId,
              artistIds: [primaryArtistId],
              catalog: cueCatalog,
              songwriter: cueSongwriter,
            },
            tracks: plannedTracks.map(({ id, track, artistName, durationMs, artifactIds }) => ({
              id,
              title: track.title ?? cueTitle ?? uploadRecord.filename.replace(/\.[^.]+$/u, ""),
              primaryArtistId: artistIds.get(artistName),
              artistIds: [artistIds.get(artistName)],
              trackNumber: track.number,
              discNumber: 1,
              durationMs,
              artifactIds,
              genre: track.rems.find(({ key: cueKey }) => cueKey === "GENRE")?.value ?? cueGenre,
              releaseDate: cueDate,
              comment: track.rems.find(({ key: cueKey }) => cueKey === "COMMENT")?.value ?? null,
              isrc: track.isrc,
              songwriter: track.songwriter ?? cueSongwriter,
              cueFlags: track.flags,
              pregapFrames: track.pregapFrames,
              postgapFrames: track.postgapFrames,
              gapPolicy: "appendToPrevious",
            })),
          }
        : undefined,
    imageIngestPlan:
      uploadRecord.kind === "image" && imageId
        ? {
            imageId,
            artifactIds: imageVariants.map(({ artifactId }) => artifactId),
            name: imageOwner?.name ?? uploadRecord.filename,
            role: imageOwner?.role ?? "artwork",
            ...(imageOwner
              ? {
                  owner: { type: imageOwner.type, id: imageOwner.id },
                }
              : {}),
          }
        : uploadRecord.kind === "audio" && embeddedArtworkId
          ? {
              imageId: embeddedArtworkId,
              artifactIds: embeddedArtworkVariants.map(({ artifactId }) => artifactId),
              owner: { type: "album", id: albumId },
              name: `${albumTitle} artwork`,
              role: "artwork",
            }
          : undefined,
  });
  const now = new Date().toISOString();
  const job = {
    id: jobId,
    userId: user.id,
    kind: "ingest",
    status: "queued",
    itemIds: [itemId],
    requestedAt: now,
    startedAt: null,
    finishedAt: null,
    revision: 0,
    updatedAt: now,
  };
  const existingSource = snapshot.data.entities.find(
    (entity) => entity.entityType === "source" && entity.id === sourceId,
  );
  const sourceFileIds = new Set<string>(
    Array.isArray(existingSource?.fileIds)
      ? existingSource.fileIds.filter((value): value is string => typeof value === "string")
      : [],
  );
  if (cueBinding) {
    sourceFileIds.add(cueBinding.cueSheetSourceFileId);
  }
  sourceFileIds.add(sourceFileId);
  const sourceRevision = snapshot.data.revision + 1;
  const mutations: Array<Record<string, unknown>> = [
    {
      mutationId: uuidV7(),
      deviceId: uuidV7(),
      userId: user.id,
      baseRevision: snapshot.data.revision,
      createdAt: now,
      operation: {
        type: "put",
        entityType: "source",
        entityId: sourceId,
        value: {
          entityType: "source",
          id: sourceId,
          userId: user.id,
          kind: "upload",
          filename: uploadRecord.filename,
          fileIds: [...sourceFileIds],
          revision: sourceRevision,
          createdAt: typeof existingSource?.createdAt === "string" ? existingSource.createdAt : now,
          updatedAt: now,
        },
      },
    },
  ];
  let mutationRevision = sourceRevision;
  if (repairBoundCueEntity && boundCueUpload) {
    const cueRevision = mutationRevision + 1;
    mutations.push({
      mutationId: uuidV7(),
      deviceId: uuidV7(),
      userId: user.id,
      baseRevision: mutationRevision,
      createdAt: now,
      operation: {
        type: "put",
        entityType: "sourceFile",
        entityId: boundCueUpload.source_file_id,
        value: {
          entityType: "sourceFile",
          id: boundCueUpload.source_file_id,
          sourceId: boundCueUpload.source_id,
          userId: user.id,
          kind: "cueSheet",
          filename: boundCueUpload.filename,
          mediaType: boundCueUpload.media_type,
          byteSize: boundCueUpload.byte_size,
          sha256: boundCueUpload.expected_sha256,
          objectKey: boundCueUpload.object_key,
          parentSourceFileId: null,
          cueSheetFileId: null,
          cueFileIndex: null,
          cueFileName: null,
          revision: cueRevision,
          createdAt: new Date(boundCueUpload.created_at).toISOString(),
          updatedAt: now,
        },
      },
    });
    mutationRevision = cueRevision;
  }
  const sourceFileRevision = mutationRevision + 1;
  mutations.push({
    mutationId: uuidV7(),
    deviceId: uuidV7(),
    userId: user.id,
    baseRevision: mutationRevision,
    createdAt: now,
    operation: {
      type: "put",
      entityType: "sourceFile",
      entityId: sourceFileId,
      value: {
        entityType: "sourceFile",
        id: sourceFileId,
        sourceId,
        userId: user.id,
        kind: uploadRecord.kind,
        filename: uploadRecord.filename,
        mediaType: uploadRecord.media_type,
        byteSize: object.size,
        sha256: parsed.data.sha256,
        objectKey: key,
        parentSourceFileId: null,
        cueSheetFileId,
        cueFileIndex: cueBinding?.cueFileIndex ?? null,
        cueFileName: cueBinding?.cueFileName ?? null,
        revision: sourceFileRevision,
        createdAt: now,
        updatedAt: now,
      },
    },
  });
  const libraryMutations = await library.fetch(
    `https://library.internal/mutations?userId=${encodeURIComponent(user.id)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mutations }),
    },
  );
  if (!(await mutationBatchSucceeded(libraryMutations, mutations.length))) {
    console.error(
      structuredLog("error", "upload.metadata_failed", {
        userId: user.id,
        sourceId,
        sourceFileId,
        kind: uploadRecord.kind,
      }),
    );
    return context.json({ error: "library metadata update failed" }, 409);
  }
  const createJobResponse = await library.fetch("https://library.internal/internal/jobs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      job,
      items: [
        {
          id: itemId,
          jobId,
          sourceFileId,
          status: "pending",
          attempt: 0,
          artifactIds: variants.map(({ artifactId }) => artifactId),
          error: null,
          revision: 0,
          updatedAt: now,
        },
      ],
      artifacts: variants.map(({ artifactId, spec }) => ({
        id: artifactId,
        itemId,
        kind: spec.kind,
        status: "planned",
        objectKey: null,
        error: null,
        revision: 0,
        updatedAt: now,
      })),
      command,
      idempotencyKey: command.idempotencyKey,
    }),
  });
  if (!createJobResponse.ok) {
    return context.json({ error: "transform job creation failed" }, 503);
  }
  const persisted = await createJobResponse.json<{
    job: typeof job;
    command: TransformCommand;
  }>();
  await context.env.TRANSFORM_QUEUE.send(persisted.command);
  console.info(
    structuredLog("info", "upload.transform_queued", {
      userId: user.id,
      sourceId,
      sourceFileId,
      kind: uploadRecord.kind,
      jobId,
      itemId,
      artifactCount: variants.length,
    }),
  );
  await context.env.ACCOUNTS.prepare(
    `UPDATE uploads SET status = 'completed', completed_at = ?
      WHERE source_file_id = ? AND user_id = ? AND status = 'pending'`,
  )
    .bind(Date.now(), sourceFileId, user.id)
    .run();
  return context.json({
    ok: true,
    data: {
      outcome: "queued",
      job: {
        id: persisted.job.id,
        label: uploadRecord.filename,
        kind: persisted.job.kind,
        status: persisted.job.status,
        progress: { processed: 0, total: 1, percent: 0 },
        requestedAt: persisted.job.requestedAt,
        startedAt: persisted.job.startedAt,
        finishedAt: persisted.job.finishedAt,
        updatedAt: persisted.job.updatedAt,
      },
    },
  });
});

uploads.post("/:sourceId/commit", async (context) => {
  const parsed = CommitUploadSourceRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: parsed.error.flatten() }, 400);
  }
  const executor = parsed.data.transcode ?? "cloud";
  if (executor === "cloud") {
    const unavailable = await requireMediaTransform(context.env);
    if (unavailable) {
      return unavailable;
    }
  }
  const user = context.get("user");
  const sourceId = context.req.param("sourceId");
  const requestedIds = [...new Set(parsed.data.sourceFileIds)].toSorted((left, right) =>
    left.localeCompare(right),
  );
  if (requestedIds.length !== parsed.data.sourceFileIds.length) {
    return context.json({ error: "sourceFileIds must be unique" }, 400);
  }
  const { targetAlbumId, discNumber } = parsed.data;
  const existingCommit = await context.env.ACCOUNTS.prepare(
    "SELECT job_summary, source_file_ids FROM source_commits WHERE user_id = ? AND source_id = ?",
  )
    .bind(user.id, sourceId)
    .first<{ job_summary: string; source_file_ids: string }>();
  if (existingCommit) {
    const committedIds = (JSON.parse(existingCommit.source_file_ids) as string[]).toSorted(
      (left, right) => left.localeCompare(right),
    );
    if (
      committedIds.length !== requestedIds.length ||
      committedIds.some((sourceFileId, index) => sourceFileId !== requestedIds[index])
    ) {
      return context.json(
        { error: "this source was already committed with another file set" },
        409,
      );
    }
    const {
      destination,
      executor: committedExecutor = "cloud",
      ...job
    } = JSON.parse(existingCommit.job_summary);
    if (!sameDestination(destination, parsed.data)) {
      return context.json(
        { error: "this source was already committed to another destination" },
        409,
      );
    }
    if (committedExecutor !== executor) {
      return context.json(
        { error: "this source was already committed for another transcoder" },
        409,
      );
    }
    return context.json({ ok: true, data: { job } });
  }
  const rows = await context.env.ACCOUNTS.prepare(
    `SELECT source_id, source_file_id, object_key, filename, kind, media_type, byte_size,
            expected_sha256, image_owner, cue_binding, status, created_at
       FROM uploads
      WHERE user_id = ? AND source_id = ? AND status <> 'aborted'
      ORDER BY created_at, source_file_id`,
  )
    .bind(user.id, sourceId)
    .all<CompletedUploadRow>();
  const actualIds = rows.results.map((row) => row.source_file_id).toSorted();
  if (
    actualIds.length !== requestedIds.length ||
    actualIds.some((sourceFileId, index) => sourceFileId !== requestedIds[index])
  ) {
    return context.json({ error: "the committed file set does not match the source" }, 409);
  }
  if (rows.results.some((row) => row.status !== "completed")) {
    return context.json({ error: "all source files must finish uploading before commit" }, 409);
  }
  const audioRows = rows.results.filter((row) => row.kind === "audio");
  const imageRows = rows.results.filter((row) => row.kind === "image");
  const explicitlyOwnedImages = imageRows.filter((row) => row.image_owner !== null);
  if (audioRows.length === 0 && explicitlyOwnedImages.length !== imageRows.length) {
    return context.json({ error: "an import source must contain at least one audio file" }, 422);
  }

  const cueRows = rows.results.filter((row) => row.kind === "cueSheet");
  const cueSheets = new Map<string, ReturnType<typeof parseCueSheet>>();
  for (const row of cueRows) {
    if (!safeObjectKey(user.id, row.object_key)) {
      return context.json({ error: "invalid CUE object key" }, 400);
    }
    const object = await context.env.MEDIA.get(row.object_key);
    if (!object) {
      return context.json({ error: "CUE object was not found" }, 409);
    }
    try {
      const cue = parseCueSheet(decodeCueSheet(await object.arrayBuffer()));
      validateCueSheet(cue);
      cueSheets.set(row.source_file_id, cue);
    } catch {
      return context.json({ error: `invalid CUE sheet: ${row.filename}` }, 422);
    }
  }
  const boundSections = new Set<string>();
  const audioPlans: Array<{
    row: CompletedUploadRow;
    cueFile?: CueFile;
    cue: ReturnType<typeof parseCueSheet> | null;
    tracks: ReturnType<typeof planUploadTracks>;
  }> = [];
  for (const row of audioRows) {
    const binding = parseStoredCueBinding(row.cue_binding);
    if (!binding && cueRows.length > 0) {
      return context.json({ error: `audio is missing a CUE binding: ${row.filename}` }, 422);
    }
    let cue: ReturnType<typeof parseCueSheet> | null = null;
    let cueFile: CueFile | undefined;
    if (binding) {
      cue = cueSheets.get(binding.cueSheetSourceFileId) ?? null;
      if (!cue) {
        return context.json({ error: "bound CUE source file was not found" }, 422);
      }
      try {
        cueFile = cueFileForBinding(cue, binding);
      } catch {
        return context.json({ error: `CUE binding no longer matches: ${row.filename}` }, 422);
      }
      boundSections.add(`${binding.cueSheetSourceFileId}:${String(binding.cueFileIndex)}`);
    }
    audioPlans.push({
      row,
      cue,
      ...(cueFile ? { cueFile } : {}),
      tracks: planUploadTracks(user.id, row.filename, cueFile, cue?.performer),
    });
  }
  for (const row of cueRows) {
    const cue = cueSheets.get(row.source_file_id)!;
    for (const fileIndex of cue.files.keys()) {
      if (!boundSections.has(`${row.source_file_id}:${String(fileIndex)}`)) {
        return context.json(
          {
            error: `CUE references audio that was not uploaded: ${cue.files[fileIndex]!.filename}`,
          },
          422,
        );
      }
    }
  }

  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const snapshotResponse = await library.fetch("https://library.internal/snapshot");
  const snapshot = await snapshotResponse.json<{
    data: { revision: number; entities: Array<Record<string, unknown>> };
  }>();
  if (
    targetAlbumId &&
    !snapshot.data.entities.some(
      (entity) => entity.entityType === "album" && entity.id === targetAlbumId,
    )
  ) {
    return context.json({ error: "target album not found" }, 404);
  }
  if (!audioPlans.length && (targetAlbumId || discNumber)) {
    return context.json({ error: "album destination requires audio" }, 400);
  }
  const destination = { targetAlbumId, discNumber };
  const firstCue = audioPlans.find((plan) => plan.cue)?.cue ?? null;
  const albumTitle =
    firstCue?.title ?? audioRows[0]?.filename.replace(/\.[^.]+$/u, "") ?? "Artwork";
  const performers = audioPlans.flatMap((plan) => plan.tracks.map(({ artistName }) => artistName));
  if (performers.length === 0) {
    performers.push("Unknown Artist");
  }
  const { artistIds, primaryArtistId } = resolveIngestCollectionIds(
    snapshot.data.entities,
    performers,
    firstCue?.performer ?? null,
    uuidV7,
  );
  const artists = [...artistIds].map(([name, id]) => ({ id, name, sortName: null }));
  const album = {
    id: targetAlbumId ?? uuidV7(),
    title: albumTitle,
    primaryArtistId,
    artistIds: [primaryArtistId],
    catalog: firstCue?.catalog ?? null,
    songwriter: firstCue?.songwriter ?? null,
  };
  const jobId = uuidV7();
  const now = new Date().toISOString();
  const commands: TransformCommand[] = [];
  const items: Array<Record<string, unknown>> = [];
  const artifacts: Array<Record<string, unknown>> = [];

  for (const plan of audioPlans) {
    const itemId = uuidV7();
    const plannedTracks = plan.tracks;
    const audioVariants = plannedTracks.flatMap(({ variants }) => variants);
    const embeddedArtworkId = uuidV7();
    const embeddedArtworkVariants = planImageVariants(
      user.id,
      embeddedArtworkId,
      "embedded_artwork",
    );
    const variants = [...audioVariants, ...embeddedArtworkVariants];
    const command = TransformCommandSchema.parse({
      schemaVersion: 1,
      idempotencyKey: `transform:${user.id}:${plan.row.source_file_id}:${plan.row.expected_sha256}`,
      userId: user.id,
      jobId,
      itemId,
      sourceFileId: plan.row.source_file_id,
      sourceObjectKey: plan.row.object_key,
      expectedSourceSha256: plan.row.expected_sha256,
      executor,
      artifacts: variants,
      ingestPlan: {
        useSourceMetadata: !plan.cueFile,
        ...destination,
        artists,
        album,
        tracks: plannedTracks.map((plannedTrack) => ({
          id: plannedTrack.id,
          title:
            plannedTrack.track.title ??
            plan.cue?.title ??
            plan.row.filename.replace(/\.[^.]+$/u, ""),
          primaryArtistId: artistIds.get(plannedTrack.artistName)!,
          artistIds: [artistIds.get(plannedTrack.artistName)!],
          trackNumber: plannedTrack.track.number,
          discNumber: 1,
          durationMs: plannedTrack.durationMs,
          artifactIds: plannedTrack.artifactIds,
          genre:
            plannedTrack.track.rems.find(({ key }) => key === "GENRE")?.value ??
            plan.cue?.rems.find(({ key }) => key === "GENRE")?.value ??
            null,
          releaseDate: cueReleaseDate(plan.cue),
          comment: plannedTrack.track.rems.find(({ key }) => key === "COMMENT")?.value ?? null,
          isrc: plannedTrack.track.isrc,
          songwriter: plannedTrack.track.songwriter ?? plan.cue?.songwriter ?? null,
          cueFlags: plannedTrack.track.flags,
          pregapFrames: plannedTrack.track.pregapFrames,
          postgapFrames: plannedTrack.track.postgapFrames,
          gapPolicy: "appendToPrevious",
        })),
      },
      imageIngestPlan: {
        imageId: embeddedArtworkId,
        artifactIds: embeddedArtworkVariants.map(({ artifactId }) => artifactId),
        owner: { type: "album", id: album.id },
        name: `${album.title} artwork`,
        role: "artwork",
      },
    });
    commands.push(command);
    items.push({
      id: itemId,
      jobId,
      sourceFileId: plan.row.source_file_id,
      status: "pending",
      attempt: 0,
      artifactIds: variants.map(({ artifactId }) => artifactId),
      error: null,
      revision: 0,
      updatedAt: now,
    });
    artifacts.push(
      ...variants.map(({ artifactId, spec }) => ({
        id: artifactId,
        itemId,
        kind: spec.kind,
        status: "planned",
        objectKey: null,
        error: null,
        revision: 0,
        updatedAt: now,
      })),
    );
  }

  for (const row of imageRows) {
    const itemId = uuidV7();
    const imageId = uuidV7();
    const variants = planImageVariants(user.id, imageId, "input");
    const explicitOwner = row.image_owner
      ? (JSON.parse(row.image_owner) as {
          type: "album" | "artist" | "playlist";
          id: string;
          name: string;
          role: "artwork" | "heroBackground" | null;
        })
      : null;
    const owner = explicitOwner
      ? { type: explicitOwner.type, id: explicitOwner.id }
      : { type: "album" as const, id: album.id };
    const command = TransformCommandSchema.parse({
      schemaVersion: 1,
      idempotencyKey: `transform:${user.id}:${row.source_file_id}:${row.expected_sha256}`,
      userId: user.id,
      jobId,
      itemId,
      sourceFileId: row.source_file_id,
      sourceObjectKey: row.object_key,
      expectedSourceSha256: row.expected_sha256,
      executor,
      artifacts: variants,
      ...(!explicitOwner
        ? { ingestPlan: { useSourceMetadata: false, ...destination, artists, album, tracks: [] } }
        : {}),
      imageIngestPlan: {
        imageId,
        artifactIds: variants.map(({ artifactId }) => artifactId),
        owner,
        name: explicitOwner?.name ?? row.filename,
        role: explicitOwner ? explicitOwner.role : "artwork",
      },
    });
    commands.push(command);
    items.push({
      id: itemId,
      jobId,
      sourceFileId: row.source_file_id,
      status: "pending",
      attempt: 0,
      artifactIds: variants.map(({ artifactId }) => artifactId),
      error: null,
      revision: 0,
      updatedAt: now,
    });
    artifacts.push(
      ...variants.map(({ artifactId }) => ({
        id: artifactId,
        itemId,
        kind: "image",
        status: "planned",
        objectKey: null,
        error: null,
        revision: 0,
        updatedAt: now,
      })),
    );
  }
  if (commands.length === 0) {
    return context.json({ error: "the source contains no transformable files" }, 422);
  }
  const job = {
    id: jobId,
    userId: user.id,
    kind: "ingest",
    status: "queued",
    itemIds: items.map(({ id }) => id),
    requestedAt: now,
    startedAt: null,
    finishedAt: null,
    revision: 0,
    updatedAt: now,
  };
  const bundleIdempotencyKey = `bundle:${user.id}:${sourceId}`;
  const createJobResponse = await library.fetch("https://library.internal/internal/jobs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ job, items, artifacts, commands, idempotencyKey: bundleIdempotencyKey }),
  });
  if (!createJobResponse.ok) {
    console.error(
      structuredLog("error", "upload.bundle_job_create_failed", {
        userId: user.id,
        sourceId,
        fileCount: rows.results.length,
        outcome: String(createJobResponse.status),
      }),
    );
    return context.json({ error: "transform job creation failed" }, 503);
  }
  const persisted = await createJobResponse.json<{
    created: boolean;
    job: typeof job;
    commands: TransformCommand[];
  }>();
  const original = persisted.commands.find((item) => item.ingestPlan?.tracks.length)?.ingestPlan;
  if (!persisted.created && !sameDestination(original, destination)) {
    return context.json({ error: "this source was already committed to another destination" }, 409);
  }
  if (!persisted.created && persisted.commands.some((command) => command.executor !== executor)) {
    return context.json({ error: "this source was already committed for another transcoder" }, 409);
  }
  const summary = {
    id: persisted.job.id,
    label: albumTitle,
    kind: persisted.job.kind,
    status: persisted.job.status,
    progress: { processed: 0, total: persisted.job.itemIds.length, percent: 0 },
    requestedAt: persisted.job.requestedAt,
    startedAt: persisted.job.startedAt,
    finishedAt: persisted.job.finishedAt,
    updatedAt: persisted.job.updatedAt,
  };
  if (persisted.created && executor === "cloud") {
    for (let offset = 0; offset < persisted.commands.length; offset += 100) {
      await context.env.TRANSFORM_QUEUE.sendBatch(
        persisted.commands.slice(offset, offset + 100).map((body) => ({ body })),
      );
    }
  }
  await context.env.ACCOUNTS.prepare(
    `INSERT OR IGNORE INTO source_commits
       (source_id, user_id, job_id, job_summary, source_file_ids, committed_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      sourceId,
      user.id,
      persisted.job.id,
      JSON.stringify({ ...summary, destination, executor }),
      JSON.stringify(requestedIds),
      Date.now(),
    )
    .run();
  console.info(
    structuredLog("info", "upload.bundle_committed", {
      userId: user.id,
      sourceId,
      jobId: persisted.job.id,
      fileCount: rows.results.length,
      transformItemCount: commands.length,
    }),
  );
  return context.json({ ok: true, data: { job: summary } });
});
