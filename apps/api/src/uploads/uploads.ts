import {
  CheckpointUploadPartsRequestSchema,
  CommitUploadSourceRequestSchema,
  CompleteUploadRequestSchema,
  CreateUploadRequestSchema,
  CueAudioBindingSchema,
  CueTextEncodingSchema,
  LIMITS,
  LIMIT_EXCEEDED,
  PendingUploadSchema,
  SignUploadPartsRequestSchema,
  crc32,
  decodeCueSheet,
  imageLimit,
  parseCueSheet,
  uploadMediaType,
  validateCueSheet,
  type SourceFileKind,
} from "@streamist/core";
import { Hono } from "hono";
import { z } from "zod";

import { authenticate, defineAppHandler, requireScope, type AppEnv } from "../auth/principal.ts";
import type { Env } from "../env.ts";
import { sendTransforms } from "../jobs/queue-send.ts";
import { ownerCaller, requireOwnerView } from "../library/caller.ts";
import { signR2Object } from "../media/storage.ts";
import { structuredLog } from "../ops/observability.ts";
import { limitSigning } from "../ops/rate-limit.ts";
import { requireMediaTransform } from "../ops/readiness.ts";
import { jsonError, safeObjectKey, sha256Hex, uuidV7 } from "../utils.ts";
import { normalizeCompleteMultipartParts } from "./upload-plan.ts";

const MULTIPART_THRESHOLD = 64 * 1024 * 1024;

const PART_SIZE = 64 * 1024 * 1024;

const STALE_UPLOAD_AGE_MS = 24 * 60 * 60 * 1_000;

/**
 * How long finished uploads wait to be committed. An interrupted import resumes from the
 * browser's upload queue, so its files are kept for a week before they are discarded.
 */
const UNCOMMITTED_UPLOAD_AGE_MS = 7 * 24 * 60 * 60 * 1_000;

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

interface CompletedUploadRow {
  source_id: string;
  source_file_id: string;
  object_key: string;
  filename: string;
  kind: SourceFileKind;
  media_type: string;
  byte_size: number;
  expected_sha256: string | null;
  image_owner: string | null;
  cue_binding: string | null;
  text_encoding: string | null;
  status: "pending" | "completed" | "aborted";
  created_at: number;
}

/** The owner an image upload declared, as `image_owner` stores it. */
const ImageOwnerSchema = z.object({
  type: z.enum(["album", "artist", "playlist"]),
  id: z.string(),
  name: z.string(),
  role: z.enum(["artwork", "heroBackground"]).nullable(),
});

/** Refuses an upload that would take an account past one of the instance's ceilings. */
async function refuseUploadPastLimits(
  env: Env,
  user: AppEnv["Variables"]["principal"]["user"],
  request: { sourceId?: string | undefined; imageOwner?: { type: string; id: string } | undefined },
): Promise<Response | null> {
  const counts = await env.ACCOUNTS.prepare(
    `SELECT
       (SELECT COUNT(*) FROM uploads WHERE user_id = ?1 AND status = 'pending') AS pending,
       (SELECT COUNT(*) FROM uploads
         WHERE user_id = ?1 AND source_id = ?2 AND status <> 'aborted') AS in_source,
       (SELECT COUNT(*) FROM uploads
         WHERE user_id = ?1 AND status = 'pending' AND image_owner IS NOT NULL
           AND json_extract(image_owner, '$.type') = ?3
           AND json_extract(image_owner, '$.id') = ?4) AS pending_images`,
  )
    .bind(
      user.id,
      request.sourceId ?? "",
      request.imageOwner?.type ?? "",
      request.imageOwner?.id ?? "",
    )
    .first<{ pending: number; in_source: number; pending_images: number }>();
  if ((counts?.pending ?? 0) >= LIMITS.pendingUploads) {
    return jsonError(
      `At most ${String(LIMITS.pendingUploads)} uploads can be in progress`,
      409,
      LIMIT_EXCEEDED,
    );
  }
  if ((counts?.in_source ?? 0) >= LIMITS.filesPerImport) {
    return jsonError(
      `An import has at most ${String(LIMITS.filesPerImport)} files`,
      413,
      LIMIT_EXCEEDED,
    );
  }
  const owner = request.imageOwner;
  if (owner) {
    const limit = imageLimit(owner.type as Parameters<typeof imageLimit>[0]);
    const stored = await env.LIBRARIES.getByName(user.durableObjectName).imageCount(owner);
    if (stored + (counts?.pending_images ?? 0) >= limit) {
      return jsonError(`This item has at most ${String(limit)} images`, 409, LIMIT_EXCEEDED);
    }
  }
  return null;
}

function parseStoredCueBinding(value: string | null) {
  if (value === null) {
    return null;
  }
  return CueAudioBindingSchema.parse(JSON.parse(value));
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
): Promise<{ aborted: number; failed: number; discarded: number }> {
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
  return { aborted, failed, ...(await discardUncommittedUploads(env)) };
}

/** Discards the sources whose files finished uploading a week ago but were never committed. */
async function discardUncommittedUploads(
  env: Env,
  completedBefore = Date.now() - UNCOMMITTED_UPLOAD_AGE_MS,
): Promise<{ discarded: number }> {
  const sources = await env.ACCOUNTS.prepare(
    `SELECT DISTINCT uploads.user_id, uploads.source_id, users.durable_object_name
       FROM uploads JOIN users ON users.id = uploads.user_id
      WHERE uploads.status = 'completed' AND uploads.committed_at IS NULL
        AND uploads.completed_at < ?
      LIMIT 50`,
  )
    .bind(completedBefore)
    .all<{ user_id: string; source_id: string; durable_object_name: string }>();
  let discarded = 0;
  for (const source of sources.results) {
    const result = await env.LIBRARIES.getByName(
      source.durable_object_name,
    ).discardUncommittedSource(source.user_id, source.source_id);
    const now = Date.now();
    await env.ACCOUNTS.prepare(
      result.committed
        ? `UPDATE uploads SET committed_at = ?1
            WHERE user_id = ?2 AND source_id = ?3 AND status = 'completed'`
        : `UPDATE uploads SET status = 'aborted', aborted_at = ?1, last_activity_at = ?1
            WHERE user_id = ?2 AND source_id = ?3 AND status = 'completed'`,
    )
      .bind(now, source.user_id, source.source_id)
      .run();
    if (!result.committed) {
      discarded += 1;
      console.info(
        structuredLog("info", "upload.uncommitted_discarded", {
          userId: source.user_id,
          sourceId: source.source_id,
          files: result.discarded,
        }),
      );
    }
  }
  return { discarded };
}

export const uploads = new Hono<AppEnv>();

uploads.use("*", authenticate, requireScope("uploads"), requireOwnerView);

uploads.get("/", async (context) => {
  const user = context.var.principal.user;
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
  const user = context.var.principal.user;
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
  return context.json({
    ok: true,
    data: await pendingUploadResponse(context.env, row),
  });
});

uploads.post(
  "/",
  limitSigning,
  defineAppHandler({ json: CreateUploadRequestSchema })(async (context, { json }) => {
    const unavailable = await requireMediaTransform(context.env);
    if (unavailable) {
      return unavailable;
    }
    if (json.byteSize > LIMITS.uploadBytes) {
      return context.json({ error: "files larger than 2 GiB are not supported" }, 413);
    }
    // Media is served from the app's origin, so its type comes from the known formats only.
    const mediaType = uploadMediaType(json.kind, json.filename, json.mediaType);
    const user = context.var.principal.user;
    const refused = await refuseUploadPastLimits(context.env, user, json);
    if (refused) {
      return refused;
    }
    const sourceId = json.sourceId ?? uuidV7();
    const sourceFileId = uuidV7();
    const key = `users/${user.id}/sources/${sourceId}/${sourceFileId}`;
    if (json.byteSize < MULTIPART_THRESHOLD) {
      await context.env.ACCOUNTS.prepare(
        `INSERT INTO uploads
          (source_file_id, user_id, source_id, object_key, filename, kind, media_type,
           byte_size, expected_sha256, image_owner, cue_binding, text_encoding, status,
           created_at, last_activity_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
        .bind(
          sourceFileId,
          user.id,
          sourceId,
          key,
          json.filename,
          json.kind,
          mediaType,
          json.byteSize,
          json.sha256 ?? null,
          json.imageOwner
            ? JSON.stringify({
                ...json.imageOwner,
                name: json.imageName ?? json.filename,
                role: json.imageRole === undefined ? "artwork" : json.imageRole,
              })
            : null,
          json.cueBinding ? JSON.stringify(json.cueBinding) : null,
          json.textEncoding ?? null,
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
        contentType: mediaType,
        cacheControl: "private, max-age=14400, immutable",
      },
      customMetadata: {
        userId: user.id,
        sourceId,
        sourceFileId,
        filename: json.filename,
        ...(json.sha256 ? { expectedSha256: json.sha256 } : {}),
      },
    });
    await context.env.ACCOUNTS.prepare(
      `INSERT INTO uploads
        (source_file_id, user_id, source_id, object_key, upload_id, filename,
         kind, media_type, byte_size, expected_sha256, image_owner, cue_binding, text_encoding,
         status, created_at, last_activity_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
      .bind(
        sourceFileId,
        user.id,
        sourceId,
        key,
        upload.uploadId,
        json.filename,
        json.kind,
        mediaType,
        json.byteSize,
        json.sha256 ?? null,
        json.imageOwner
          ? JSON.stringify({
              ...json.imageOwner,
              name: json.imageName ?? json.filename,
              role: json.imageRole === undefined ? "artwork" : json.imageRole,
            })
          : null,
        json.cueBinding ? JSON.stringify(json.cueBinding) : null,
        json.textEncoding ?? null,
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
  }),
);

uploads.post(
  "/parts",
  limitSigning,
  defineAppHandler({ json: SignUploadPartsRequestSchema })(async (context, { json }) => {
    const user = context.var.principal.user;
    const pending = await context.env.ACCOUNTS.prepare(
      `SELECT object_key, byte_size FROM uploads
        WHERE source_file_id = ? AND user_id = ? AND upload_id = ? AND status = 'pending'`,
    )
      .bind(json.sourceFileId, user.id, json.uploadId)
      .first<{ object_key: string; byte_size: number }>();
    if (!pending) {
      return context.json({ error: "pending multipart upload was not found" }, 404);
    }
    if (!safeObjectKey(user.id, pending.object_key)) {
      return context.json({ error: "invalid object key" }, 400);
    }
    const expectedPartCount = Math.ceil(pending.byte_size / PART_SIZE);
    if (
      new Set(json.parts.map(({ partNumber }) => partNumber)).size !== json.parts.length ||
      json.parts.some(({ partNumber, byteSize }) => {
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
      json.parts.map(async (part) => ({
        partNumber: part.partNumber,
        uploadUrl: await signR2Object(context.env, key, "PUT", {
          uploadId: json.uploadId,
          partNumber: part.partNumber,
        }),
      })),
    );
    await context.env.ACCOUNTS.prepare(
      "UPDATE uploads SET last_activity_at = ? WHERE source_file_id = ? AND user_id = ?",
    )
      .bind(Date.now(), json.sourceFileId, user.id)
      .run();
    return context.json({
      ok: true,
      data: {
        parts,
      },
    });
  }),
);

uploads.put(
  "/:sourceFileId/parts",
  defineAppHandler({
    param: z.object({ sourceFileId: z.string().min(1) }),
    json: CheckpointUploadPartsRequestSchema,
  })(async (context, { param, json }) => {
    const user = context.var.principal.user;
    const { sourceFileId } = param;
    const pending = await context.env.ACCOUNTS.prepare(
      `SELECT byte_size FROM uploads
        WHERE source_file_id = ? AND user_id = ? AND upload_id = ? AND status = 'pending'`,
    )
      .bind(sourceFileId, user.id, json.uploadId)
      .first<{ byte_size: number }>();
    if (!pending) {
      return context.json({ error: "pending multipart upload was not found" }, 404);
    }
    if (new Set(json.parts.map(({ partNumber }) => partNumber)).size !== json.parts.length) {
      return context.json({ error: "duplicate part number" }, 400);
    }
    const existing = new Map(
      (await loadCheckpointedParts(context.env, sourceFileId)).map((part) => [
        part.partNumber,
        part,
      ]),
    );
    for (const part of json.parts) {
      existing.set(part.partNumber, part);
    }
    if ([...existing.values()].reduce((sum, part) => sum + part.byteSize, 0) > pending.byte_size) {
      return context.json({ error: "checkpointed parts exceed the declared file size" }, 400);
    }
    const now = Date.now();
    await context.env.ACCOUNTS.batch([
      ...json.parts.map((part) =>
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
  }),
);

uploads.delete("/:sourceFileId", async (context) => {
  const user = context.var.principal.user;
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
  return context.json({
    ok: true,
    data: {
      aborted: true,
    },
  });
});

uploads.post(
  "/:sourceId/:sourceFileId/complete",
  defineAppHandler({
    param: z.object({ sourceId: z.string().min(1), sourceFileId: z.string().min(1) }),
    json: CompleteUploadRequestSchema,
  })(async (context, { param, json }) => {
    const user = context.var.principal.user;
    const { sourceId, sourceFileId } = param;
    if (json.sourceFileId !== sourceFileId) {
      return context.json({ error: "sourceFileId does not match request path" }, 400);
    }
    const uploadRecord = await context.env.ACCOUNTS.prepare(
      `SELECT object_key, upload_id, filename, kind, media_type, byte_size, expected_sha256,
              cue_binding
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
        expected_sha256: string | null;
        cue_binding: string | null;
      }>();
    if (!uploadRecord) {
      return context.json({ error: "pending upload was not found" }, 404);
    }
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

    let completionParts = json.parts;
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
      if (json.uploadId !== uploadRecord.upload_id || completionParts.length === 0) {
        return context.json({ error: "multipart upload identity or parts are invalid" }, 400);
      }
      const upload = context.env.MEDIA.resumeMultipartUpload(key, json.uploadId);
      await upload.complete(completionParts);
    } else if (json.uploadId || completionParts.length > 0) {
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
    const declaredSha256 = uploadRecord.expected_sha256 ?? json.sha256 ?? null;
    if (
      uploadRecord.expected_sha256 &&
      json.sha256 &&
      uploadRecord.expected_sha256 !== json.sha256
    ) {
      return context.json({ error: "checksum does not match upload declaration" }, 409);
    }
    // The transcoder measures what it reads; nothing reads these small files, so the Worker does.
    let digests: { sha256: string | null; crc32: number | null } = {
      sha256: declaredSha256,
      crc32: null,
    };
    if (uploadRecord.kind === "cueSheet" || uploadRecord.kind === "supplemental") {
      const body = await context.env.MEDIA.get(key);
      if (!body) {
        return context.json({ error: "uploaded object was not found" }, 409);
      }
      const bytes = new Uint8Array(await body.arrayBuffer());
      digests = { sha256: await sha256Hex(bytes), crc32: crc32(bytes) };
      if (declaredSha256 && declaredSha256 !== digests.sha256) {
        return context.json({ error: "uploaded object does not match its checksum" }, 409);
      }
    }
    const stored = await context.env.LIBRARIES.getByName(user.durableObjectName).storeUploadedFile(
      ownerCaller(user),
      {
        sourceId,
        sourceFileId,
        kind: uploadRecord.kind,
        filename: uploadRecord.filename,
        mediaType: uploadRecord.media_type,
        byteSize: object.size,
        sha256: digests.sha256,
        crc32: digests.crc32,
        objectKey: key,
        cueBinding,
      },
    );
    if (!stored.ok) {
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
    return context.json({
      ok: true,
      data: {
        outcome: "stored",
      },
    });
  }),
);

uploads.post(
  "/:sourceId/commit",
  defineAppHandler({
    param: z.object({ sourceId: z.string().min(1) }),
    json: CommitUploadSourceRequestSchema,
  })(async (context, { param, json }) => {
    const executor = json.transcode ?? "cloud";
    if (executor === "cloud") {
      const unavailable = await requireMediaTransform(context.env);
      if (unavailable) {
        return unavailable;
      }
    }
    const user = context.var.principal.user;
    const { sourceId } = param;
    const requestedIds = [...new Set(json.sourceFileIds)].toSorted((left, right) =>
      left.localeCompare(right),
    );
    if (requestedIds.length !== json.sourceFileIds.length) {
      return context.json({ error: "sourceFileIds must be unique" }, 400);
    }
    const rows = await context.env.ACCOUNTS.prepare(
      `SELECT source_id, source_file_id, object_key, filename, kind, media_type, byte_size,
              expected_sha256, image_owner, cue_binding, text_encoding, status, created_at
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
    // An import's own images belong to the album it creates or joins.
    const albumImages = rows.results.filter(
      (row) => row.kind === "image" && row.image_owner === null,
    ).length;
    if (albumImages > LIMITS.albumImages) {
      return jsonError(
        `An album has at most ${String(LIMITS.albumImages)} images`,
        413,
        LIMIT_EXCEEDED,
      );
    }
    if (rows.results.some((row) => row.status !== "completed")) {
      return context.json({ error: "all source files must finish uploading before commit" }, 409);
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
        const encoding = CueTextEncodingSchema.nullable().parse(row.text_encoding);
        const cue = parseCueSheet(decodeCueSheet(await object.arrayBuffer(), encoding));
        validateCueSheet(cue);
        cueSheets.set(row.source_file_id, cue);
      } catch {
        return context.json({ error: `invalid CUE sheet: ${row.filename}` }, 422);
      }
    }
    const committed = await context.env.LIBRARIES.getByName(user.durableObjectName).commitSource(
      ownerCaller(user),
      {
        sourceId,
        executor,
        targetAlbumId: json.targetAlbumId,
        discNumber: json.discNumber,
        files: rows.results.map((row) => ({
          sourceFileId: row.source_file_id,
          objectKey: row.object_key,
          filename: row.filename,
          kind: row.kind,
          sha256: row.expected_sha256,
          cueBinding: parseStoredCueBinding(row.cue_binding),
          imageOwner: row.image_owner ? ImageOwnerSchema.parse(JSON.parse(row.image_owner)) : null,
        })),
        cueSheets: [...cueSheets].map(([sourceFileId, sheet]) => ({ sourceFileId, sheet })),
      },
    );
    if (!committed.ok) {
      if (committed.status >= 500) {
        console.error(
          structuredLog("error", "upload.bundle_job_create_failed", {
            userId: user.id,
            sourceId,
            fileCount: rows.results.length,
            outcome: String(committed.status),
          }),
        );
      }
      return context.json({ error: committed.message }, committed.status);
    }
    const { created, job, queue } = committed.data;
    await context.env.ACCOUNTS.prepare(
      `UPDATE uploads SET committed_at = ?
        WHERE user_id = ? AND source_id = ? AND status = 'completed' AND committed_at IS NULL`,
    )
      .bind(Date.now(), user.id, sourceId)
      .run();
    await sendTransforms(context.env, queue);
    if (created) {
      console.info(
        structuredLog("info", "upload.bundle_committed", {
          userId: user.id,
          sourceId,
          jobId: job.id,
          fileCount: rows.results.length,
        }),
      );
    }
    return context.json({
      ok: true,
      data: {
        job,
      },
    });
  }),
);
