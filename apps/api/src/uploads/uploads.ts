import { CommitUploadSourceRequestSchema } from "@streamist/core/api";
import {
  CueTextEncodingSchema,
  decodeCueSheet,
  parseCueSheet,
  validateCueSheet,
} from "@streamist/core/cue";
import {
  CheckpointUploadPartsRequestSchema,
  CompleteUploadRequestSchema,
  CreateUploadRequestSchema,
  CueAudioBindingSchema,
  PendingUploadSchema,
  SignUploadPartsRequestSchema,
  UPLOAD_MULTIPART_THRESHOLD_BYTES,
  UPLOAD_PART_BYTES,
} from "@streamist/core/ingest";
import { LIMITS, LIMIT_EXCEEDED, imageLimit } from "@streamist/core/limits";
import {
  MEDIA_CACHE_CONTROL,
  attachmentName,
  nameFromFilename,
  uploadMediaType,
  type SourceFileKind,
} from "@streamist/core/media";
import { compareIds } from "@streamist/core/ordering";
import { SourceFileIdSchema, SourceIdSchema } from "@streamist/core/primitives";
import { Hono } from "hono";
import { batch } from "reylo";
import { z } from "zod";

import commitSource from "../accounts-db/uploads/commit-source.sql";
import completeUpload from "../accounts-db/uploads/complete-upload.sql";
import countUploadLimits from "../accounts-db/uploads/count-upload-limits.sql";
import declareUploadSha256 from "../accounts-db/uploads/declare-upload-sha256.sql";
import deleteCompletedUploads from "../accounts-db/uploads/delete-completed-uploads.sql";
import deletePendingUpload from "../accounts-db/uploads/delete-pending-upload.sql";
import findPendingMultipartUpload from "../accounts-db/uploads/find-pending-multipart-upload.sql";
import findPendingUploadForComplete from "../accounts-db/uploads/find-pending-upload-for-complete.sql";
import findPendingUploadObject from "../accounts-db/uploads/find-pending-upload-object.sql";
import findPendingUpload from "../accounts-db/uploads/find-pending-upload.sql";
import forgetFinishedSources from "../accounts-db/uploads/forget-finished-sources.sql";
import insertUploadSource from "../accounts-db/uploads/insert-upload-source.sql";
import insertUpload from "../accounts-db/uploads/insert-upload.sql";
import listCheckpointedParts from "../accounts-db/uploads/list-checkpointed-parts.sql";
import listPendingUploads from "../accounts-db/uploads/list-pending-uploads.sql";
import listSourceUploads from "../accounts-db/uploads/list-source-uploads.sql";
import listStaleUploads from "../accounts-db/uploads/list-stale-uploads.sql";
import listUncommittedSources from "../accounts-db/uploads/list-uncommitted-sources.sql";
import touchUploadActivity from "../accounts-db/uploads/touch-upload-activity.sql";
import upsertUploadPart from "../accounts-db/uploads/upsert-upload-part.sql";
import {
  authenticate,
  defineAppHandler,
  orNotFound,
  requireScope,
  type AppEnv,
} from "../auth/principal.ts";
import type { Env } from "../env.ts";
import { ownerCaller, requireOwnerView } from "../library/caller.ts";
import { measureStream } from "../media/measure.ts";
import { signR2Object, signedUrlExpiry } from "../media/storage.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";
import { limitSigning } from "../ops/rate-limit.ts";
import { requireMediaTransform } from "../ops/readiness.ts";
import { jsonError, safeObjectKey, uuidV7 } from "../utils.ts";
import { readLyrics } from "./lyrics.ts";
import { normalizeCompleteMultipartParts } from "./upload-plan.ts";

const STALE_UPLOAD_AGE_MS = 24 * 60 * 60 * 1_000;

/**
 * Retention period for completed but uncommitted uploads (7 days) so interrupted browser imports
 * can resume before cleanup discards them.
 */
const UNCOMMITTED_UPLOAD_AGE_MS = 7 * 24 * 60 * 60 * 1_000;

/** Retention period for committed source records so clients can retry commit idempotently. */
const COMMITTED_SOURCE_AGE_MS = 7 * 24 * 60 * 60 * 1_000;

interface PendingUploadRow {
  user_id: string;
  source_id: string;
  source_file_id: string;
  upload_id: string | null;
  filename: string;
  kind: string;
  media_type: string;
  byte_size: number;
  created_at: number;
  last_activity_at: number;
  object_key: string;
  cue_binding: string | null;
}

/** Schema for the target owner metadata stored in `image_owner`. */
const ImageOwnerSchema = z.object({
  type: z.enum(["album", "artist", "playlist"]),
  id: z.string(),
  name: z.string(),
  role: z.enum(["artwork", "heroBackground"]).nullable(),
});

/** Schema for the attachment metadata stored in `attachment`. */
const UploadedAttachmentSchema = z.object({
  id: z.string(),
  albumId: z.string(),
  name: z.string(),
});

function parseStoredAttachment(value: string | null) {
  return value === null ? null : UploadedAttachmentSchema.parse(JSON.parse(value));
}

/** Rejects an upload if it would exceed any per-account or per-entity limit. */
async function refuseUploadPastLimits(
  env: Env,
  user: AppEnv["Variables"]["principal"]["user"],
  request: {
    sourceId?: string | undefined;
    imageOwner?: { type: string; id: string } | undefined;
    attachmentAlbumId?: string | undefined;
  },
): Promise<Response | null> {
  const counts = await countUploadLimits.run(env.ACCOUNTS, {
    userId: user.id,
    sourceId: request.sourceId ?? "",
    imageOwnerType: request.imageOwner?.type ?? "",
    imageOwnerId: request.imageOwner?.id ?? "",
    attachmentAlbumId: request.attachmentAlbumId ?? "",
  });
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
  if (request.attachmentAlbumId) {
    const room = await env.LIBRARIES.getByName(user.durableObjectName).attachmentRoom(
      request.attachmentAlbumId,
    );
    if (room === null) {
      return jsonError("The album was not found", 404);
    }
    if ((counts?.pending_attachments ?? 0) >= room) {
      return jsonError(
        `An album has at most ${String(LIMITS.albumAttachments)} attachments`,
        409,
        LIMIT_EXCEEDED,
      );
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
  const rows = await listCheckpointedParts.run(env.ACCOUNTS, { sourceFileId });
  return rows.map((row) => ({
    partNumber: row.part_number,
    etag: row.etag,
    byteSize: row.byte_size,
  }));
}

async function pendingUploadResponse(env: Env, row: PendingUploadRow) {
  if (!safeObjectKey(row.user_id, row.object_key)) {
    throw new Error("Invalid upload object key");
  }
  const expiresAt = signedUrlExpiry();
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

/** Marks an upload complete in D1; attachments are also marked committed since they skip transcoding. */
async function recordCompletion(
  env: Env,
  row: Pick<PendingUploadRow, "source_file_id" | "source_id" | "user_id">,
  attachment: z.infer<typeof UploadedAttachmentSchema> | null,
): Promise<void> {
  const now = Date.now();
  await batch(env.ACCOUNTS, [
    completeUpload.bindParams({
      now,
      sourceFileId: row.source_file_id,
      userId: row.user_id,
    }),
    ...(attachment
      ? [
          commitSource.bindParams({
            now,
            userId: row.user_id,
            sourceId: row.source_id,
          }),
        ]
      : []),
  ]);
}

export async function cleanupStaleUploads(
  env: Env,
  staleBefore = Date.now() - STALE_UPLOAD_AGE_MS,
): Promise<{ aborted: number; failed: number; discarded: number }> {
  const rows = await listStaleUploads.run(env.ACCOUNTS, { staleBefore });
  let aborted = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const attachment = parseStoredAttachment(row.attachment);
      if (
        attachment &&
        (await env.LIBRARIES.getByName(row.durable_object_name).hasAttachment(attachment.id))
      ) {
        // The library already persisted the attachment, but the prior completion response was lost.
        await recordCompletion(env, row, attachment);
        continue;
      }
      await abortPendingUpload(env, row, row.user_id);
      const updated = await deletePendingUpload.run(env.ACCOUNTS, {
        sourceFileId: row.source_file_id,
        userId: row.user_id,
      });
      if (updated) {
        aborted += 1;
      }
    } catch {
      failed += 1;
    }
  }
  const uncommitted = await discardUncommittedUploads(env);
  await forgetFinishedSources.run(env.ACCOUNTS, {
    committedBefore: Date.now() - COMMITTED_SOURCE_AGE_MS,
  });
  return {
    aborted,
    failed: failed + uncommitted.failed,
    discarded: uncommitted.discarded,
  };
}

/** Discards uploaded sources that completed more than `UNCOMMITTED_UPLOAD_AGE_MS` ago without being committed. */
async function discardUncommittedUploads(
  env: Env,
  completedBefore = Date.now() - UNCOMMITTED_UPLOAD_AGE_MS,
): Promise<{ discarded: number; failed: number }> {
  const sources = await listUncommittedSources.run(env.ACCOUNTS, { completedBefore });
  let discarded = 0;
  let failed = 0;
  for (const source of sources) {
    try {
      if (await discardUncommittedUpload(env, source)) {
        discarded += 1;
      }
    } catch (error) {
      // If a library DO is unreachable, retain its files for the next run without blocking other accounts.
      failed += 1;
      console.warn(
        structuredLog("warn", "upload.uncommitted_discard_failed", {
          userId: source.user_id,
          sourceId: source.source_id,
          ...diagnosticError(error),
        }),
      );
    }
  }
  return { discarded, failed };
}

/** Discards an uncommitted source in its library DO; returns false if it was already committed. */
async function discardUncommittedUpload(
  env: Env,
  source: { user_id: string; source_id: string; durable_object_name: string },
): Promise<boolean> {
  const result = await env.LIBRARIES.getByName(source.durable_object_name).discardUncommittedSource(
    source.user_id,
    source.source_id,
  );
  const upload = {
    userId: source.user_id,
    sourceId: source.source_id,
  };
  if (result.committed) {
    await commitSource.run(env.ACCOUNTS, {
      ...upload,
      now: Date.now(),
    });
    return false;
  }
  await deleteCompletedUploads.run(env.ACCOUNTS, upload);
  console.info(
    structuredLog("info", "upload.uncommitted_discarded", {
      userId: source.user_id,
      sourceId: source.source_id,
      files: result.discarded,
    }),
  );
  return true;
}

export const uploads = new Hono<AppEnv>();

uploads.use("*", authenticate, requireScope("uploads"), requireOwnerView);

const sourceFileParam = orNotFound(
  z.object({
    sourceFileId: SourceFileIdSchema,
  }),
);

uploads.get("/", async (context) => {
  const user = context.var.principal.user;
  const rows = await listPendingUploads.run(context.env.ACCOUNTS, { userId: user.id });
  return context.json({
    ok: true,
    data: {
      uploads: await Promise.all(rows.map((row) => pendingUploadResponse(context.env, row))),
    },
  });
});

uploads.get(
  "/:sourceFileId",
  defineAppHandler({ param: sourceFileParam })(async (context, { param }) => {
    const user = context.var.principal.user;
    const row = await findPendingUpload.run(context.env.ACCOUNTS, {
      sourceFileId: param.sourceFileId,
      userId: user.id,
    });
    if (!row) {
      return context.json({ error: "pending upload was not found" }, 404);
    }
    const now = Date.now();
    await touchUploadActivity.run(context.env.ACCOUNTS, {
      now,
      sourceFileId: row.source_file_id,
      userId: user.id,
    });
    return context.json({
      ok: true,
      data: await pendingUploadResponse(context.env, {
        ...row,
        last_activity_at: now,
      }),
    });
  }),
);

uploads.post(
  "/",
  limitSigning,
  defineAppHandler({ json: CreateUploadRequestSchema })(async (context, { json }) => {
    // Attachments are stored verbatim and do not require the media transcoder.
    const unavailable = json.attachmentAlbumId ? null : await requireMediaTransform(context.env);
    if (unavailable) {
      return unavailable;
    }
    if (json.byteSize > LIMITS.uploadBytes) {
      return context.json({ error: "files larger than 2 GiB are not supported" }, 413);
    }
    // Media is served from the app's origin, so restrict content types to known safe formats.
    const mediaType = uploadMediaType(json.kind, json.filename, json.mediaType);
    const user = context.var.principal.user;
    const refused = await refuseUploadPastLimits(context.env, user, json);
    if (refused) {
      return refused;
    }
    const sourceId = json.sourceId ?? uuidV7();
    const sourceFileId = uuidV7();
    const key = `users/${user.id}/sources/${sourceId}/${sourceFileId}`;
    const imageOwner = json.imageOwner
      ? JSON.stringify({
          ...json.imageOwner,
          name: json.imageName ?? nameFromFilename(json.filename),
          role: json.imageRole === undefined ? "artwork" : json.imageRole,
        })
      : null;
    const cueBinding = json.cueBinding ? JSON.stringify(json.cueBinding) : null;
    const attachment = json.attachmentAlbumId
      ? JSON.stringify({
          id: uuidV7(),
          albumId: json.attachmentAlbumId,
          name: attachmentName(json.filename),
        } satisfies z.infer<typeof UploadedAttachmentSchema>)
      : null;
    const store = (uploadId: string | null) =>
      batch(context.env.ACCOUNTS, [
        insertUploadSource.bindParams({
          userId: user.id,
          sourceId,
        }),
        insertUpload.bindParams({
          sourceFileId,
          userId: user.id,
          sourceId,
          objectKey: key,
          uploadId,
          filename: json.filename,
          kind: json.kind,
          mediaType,
          byteSize: json.byteSize,
          expectedSha256: json.sha256 ?? null,
          imageOwner,
          cueBinding,
          attachment,
          textEncoding: json.textEncoding ?? null,
          now: Date.now(),
        }),
      ]);
    if (json.byteSize < UPLOAD_MULTIPART_THRESHOLD_BYTES) {
      await store(null);
      return context.json({
        ok: true,
        data: {
          mode: "single",
          sourceId,
          sourceFileId,
          uploadUrl: await signR2Object(context.env, key, "PUT"),
          expiresAt: signedUrlExpiry(),
        },
      });
    }
    const upload = await context.env.MEDIA.createMultipartUpload(key, {
      httpMetadata: {
        contentType: mediaType,
        cacheControl: MEDIA_CACHE_CONTROL,
      },
      customMetadata: {
        userId: user.id,
        sourceId,
        sourceFileId,
        filename: json.filename,
        ...(json.sha256 ? { expectedSha256: json.sha256 } : {}),
      },
    });
    await store(upload.uploadId);
    return context.json({
      ok: true,
      data: {
        mode: "multipart",
        sourceId,
        sourceFileId,
        uploadId: upload.uploadId,
        partSize: UPLOAD_PART_BYTES,
        expiresAt: signedUrlExpiry(),
      },
    });
  }),
);

uploads.post(
  "/parts",
  limitSigning,
  defineAppHandler({ json: SignUploadPartsRequestSchema })(async (context, { json }) => {
    const user = context.var.principal.user;
    const pending = await findPendingMultipartUpload.run(context.env.ACCOUNTS, {
      sourceFileId: json.sourceFileId,
      userId: user.id,
      uploadId: json.uploadId,
    });
    if (!pending) {
      return context.json({ error: "pending multipart upload was not found" }, 404);
    }
    if (!safeObjectKey(user.id, pending.object_key)) {
      return context.json({ error: "invalid object key" }, 400);
    }
    const expectedPartCount = Math.ceil(pending.byte_size / UPLOAD_PART_BYTES);
    if (
      new Set(json.parts.map(({ partNumber }) => partNumber)).size !== json.parts.length ||
      json.parts.some(({ partNumber, byteSize }) => {
        const expectedByteSize =
          partNumber === expectedPartCount
            ? pending.byte_size - UPLOAD_PART_BYTES * (expectedPartCount - 1)
            : UPLOAD_PART_BYTES;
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
    await touchUploadActivity.run(context.env.ACCOUNTS, {
      now: Date.now(),
      sourceFileId: json.sourceFileId,
      userId: user.id,
    });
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
    param: sourceFileParam,
    json: CheckpointUploadPartsRequestSchema,
  })(async (context, { param, json }) => {
    const user = context.var.principal.user;
    const { sourceFileId } = param;
    const pending = await findPendingMultipartUpload.run(context.env.ACCOUNTS, {
      sourceFileId,
      userId: user.id,
      uploadId: json.uploadId,
    });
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
    await batch(context.env.ACCOUNTS, [
      ...json.parts.map((part) =>
        upsertUploadPart.bindParams({
          sourceFileId,
          partNumber: part.partNumber,
          etag: part.etag,
          byteSize: part.byteSize,
        }),
      ),
      touchUploadActivity.bindParams({
        now,
        sourceFileId,
        userId: user.id,
      }),
    ]);
    return context.json({
      ok: true,
      data: { checkpointedParts: await loadCheckpointedParts(context.env, sourceFileId) },
    });
  }),
);

uploads.delete(
  "/:sourceFileId",
  defineAppHandler({ param: sourceFileParam })(async (context, { param }) => {
    const user = context.var.principal.user;
    const { sourceFileId } = param;
    const row = await findPendingUploadObject.run(context.env.ACCOUNTS, {
      sourceFileId,
      userId: user.id,
    });
    if (!row) {
      return context.json({ error: "pending upload was not found" }, 404);
    }
    try {
      await abortPendingUpload(context.env, row, user.id);
    } catch {
      return context.json({ error: "object storage abort failed" }, 502);
    }
    await deletePendingUpload.run(context.env.ACCOUNTS, {
      sourceFileId,
      userId: user.id,
    });
    return context.json({
      ok: true,
      data: {
        aborted: true,
      },
    });
  }),
);

uploads.post(
  "/:sourceId/:sourceFileId/complete",
  defineAppHandler({
    param: orNotFound(
      z.object({
        sourceId: SourceIdSchema,
        sourceFileId: SourceFileIdSchema,
      }),
    ),
    json: CompleteUploadRequestSchema,
  })(async (context, { param, json }) => {
    const user = context.var.principal.user;
    const { sourceId, sourceFileId } = param;
    if (json.sourceFileId !== sourceFileId) {
      return context.json({ error: "sourceFileId does not match request path" }, 400);
    }
    const uploadRecord = await findPendingUploadForComplete.run(context.env.ACCOUNTS, {
      sourceFileId,
      sourceId,
      userId: user.id,
    });
    if (!uploadRecord) {
      return context.json({ error: "pending upload was not found" }, 404);
    }
    let cueBinding: ReturnType<typeof parseStoredCueBinding>;
    try {
      cueBinding = parseStoredCueBinding(uploadRecord.cue_binding);
    } catch {
      return context.json({ error: "stored CUE binding is invalid" }, 409);
    }
    const attachment = parseStoredAttachment(uploadRecord.attachment);
    const key = uploadRecord.object_key;
    if (!safeObjectKey(user.id, key)) {
      return context.json({ error: "invalid object key" }, 400);
    }

    let completionParts = json.parts;
    if (uploadRecord.upload_id && completionParts.length === 0) {
      const checkpointed = await loadCheckpointedParts(context.env, sourceFileId);
      const expectedPartCount = Math.ceil(uploadRecord.byte_size / UPLOAD_PART_BYTES);
      const completeCheckpoint =
        checkpointed.length === expectedPartCount &&
        checkpointed.every(
          (part, index) =>
            part.partNumber === index + 1 &&
            part.byteSize ===
              (part.partNumber === expectedPartCount
                ? uploadRecord.byte_size - UPLOAD_PART_BYTES * (expectedPartCount - 1)
                : UPLOAD_PART_BYTES),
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
        UPLOAD_PART_BYTES,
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
    // CUE sheets and supplemental files bypass the transcoder, so compute their digests in the Worker.
    let digests: { sha256: string | null; crc32: number | null } = {
      sha256: declaredSha256,
      crc32: null,
    };
    if (uploadRecord.kind === "cueSheet" || uploadRecord.kind === "supplemental") {
      const body = await context.env.MEDIA.get(key);
      if (!body) {
        return context.json({ error: "uploaded object was not found" }, 409);
      }
      digests = await measureStream(body.body);
      if (declaredSha256 && declaredSha256 !== digests.sha256) {
        return context.json({ error: "uploaded object does not match its checksum" }, 409);
      }
    }
    const stored = await context.env.LIBRARIES.getByName(user.durableObjectName).storeUploadedFile(
      ownerCaller(user),
      {
        sourceId,
        sourceFileId,
        kind: uploadRecord.kind as SourceFileKind,
        filename: uploadRecord.filename,
        mediaType: uploadRecord.media_type,
        byteSize: object.size,
        sha256: digests.sha256,
        crc32: digests.crc32,
        objectKey: key,
        cueBinding,
        attachment,
      },
    );
    if (!stored.ok) {
      console.error(
        structuredLog("error", "upload.metadata_failed", {
          userId: user.id,
          sourceId,
          sourceFileId,
          kind: uploadRecord.kind as SourceFileKind,
        }),
      );
      return attachment
        ? context.json({ error: stored.message }, stored.status)
        : context.json({ error: "file metadata update failed" }, 409);
    }
    if (json.sha256 && !uploadRecord.expected_sha256) {
      // Persist a SHA-256 first supplied on completion so the transcoder verifies it on read.
      await declareUploadSha256.run(context.env.ACCOUNTS, {
        expectedSha256: json.sha256,
        sourceFileId,
        userId: user.id,
      });
    }
    await recordCompletion(
      context.env,
      {
        source_file_id: sourceFileId,
        source_id: sourceId,
        user_id: user.id,
      },
      attachment,
    );
    console.info(
      structuredLog("info", "upload.stored", {
        userId: user.id,
        sourceId,
        sourceFileId,
        kind: uploadRecord.kind as SourceFileKind,
      }),
    );
    return context.json({
      ok: true,
      data: attachment
        ? { outcome: "attached", attachmentId: attachment.id }
        : { outcome: "stored" },
    });
  }),
);

uploads.post(
  "/:sourceId/commit",
  defineAppHandler({
    param: orNotFound(
      z.object({
        sourceId: SourceIdSchema,
      }),
    ),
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
    const requestedIds = [...new Set(json.sourceFileIds)].toSorted(compareIds);
    if (requestedIds.length !== json.sourceFileIds.length) {
      return context.json({ error: "sourceFileIds must be unique" }, 400);
    }
    const rows = await listSourceUploads.run(context.env.ACCOUNTS, {
      userId: user.id,
      sourceId,
    });
    const actualIds = rows.map((row) => row.source_file_id).toSorted(compareIds);
    if (
      actualIds.length !== requestedIds.length ||
      actualIds.some((sourceFileId, index) => sourceFileId !== requestedIds[index])
    ) {
      return context.json({ error: "the committed file set does not match the source" }, 409);
    }
    // An import's own images belong to the album it creates or joins.
    const albumImages = rows.filter(
      (row) => row.kind === "image" && row.image_owner === null,
    ).length;
    if (albumImages > LIMITS.albumImages) {
      return jsonError(
        `An album has at most ${String(LIMITS.albumImages)} images`,
        413,
        LIMIT_EXCEEDED,
      );
    }
    if (rows.some((row) => row.completed_at === null)) {
      return context.json({ error: "all source files must finish uploading before commit" }, 409);
    }
    const cueRows = rows.filter((row) => row.kind === "cueSheet");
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
    const files = rows.map((row) => ({
      sourceFileId: row.source_file_id,
      objectKey: row.object_key,
      filename: row.filename,
      kind: row.kind as SourceFileKind,
      byteSize: row.byte_size,
    }));
    if (files.some(({ objectKey }) => !safeObjectKey(user.id, objectKey))) {
      return context.json({ error: "invalid object key" }, 400);
    }
    const { lyrics, skipped } = await readLyrics(context.env.MEDIA, cueRows.length ? [] : files);
    if (skipped.length) {
      console.warn(
        structuredLog("warn", "upload.lyrics_skipped", {
          userId: user.id,
          sourceId,
          fileCount: skipped.length,
        }),
      );
    }
    const committed = await context.env.LIBRARIES.getByName(user.durableObjectName).commitSource(
      ownerCaller(user),
      {
        sourceId,
        executor,
        targetAlbumId: json.targetAlbumId,
        discNumber: json.discNumber,
        files: rows.map((row, index) => ({
          sourceFileId: row.source_file_id,
          objectKey: row.object_key,
          filename: row.filename,
          kind: row.kind as SourceFileKind,
          sha256: row.expected_sha256,
          cueBinding: parseStoredCueBinding(row.cue_binding),
          lyrics: lyrics.get(files[index]!),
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
            fileCount: rows.length,
            outcome: String(committed.status),
          }),
        );
      }
      return context.json({ error: committed.message }, committed.status);
    }
    const { created, job, queue } = committed.data;
    await commitSource.run(context.env.ACCOUNTS, {
      now: Date.now(),
      userId: user.id,
      sourceId,
    });
    if (queue.length) {
      await context.env.LIBRARIES.getByName(user.durableObjectName).dispatchCloud();
    }
    if (created) {
      console.info(
        structuredLog("info", "upload.bundle_committed", {
          userId: user.id,
          sourceId,
          jobId: job.id,
          fileCount: rows.length,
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
