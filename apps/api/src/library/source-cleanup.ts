import type { PlannedEntityWrite } from "@streamist/core";

import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { deleteStoredEntity } from "./entities.ts";
import { currentRevision } from "./store.ts";

export type SourceFileDelete = Extract<PlannedEntityWrite, { type: "delete" }>;

/** Entities that a write set deletes, which no longer keep a source file in use. */
interface Gone {
  tracks: ReadonlySet<string>;
  images: ReadonlySet<string>;
}

function liveSourceFile(lib: LibraryDurableObject, sourceFileId: string) {
  return [
    ...lib.sql.exec<{ source_id: string; kind: string; blob_object_key: string | null }>(
      `SELECT source.source_id, source.kind, source.blob_object_key
         FROM source_files AS source
         JOIN entities AS entity ON entity.entity_type = 'sourceFile'
           AND entity.entity_id = source.source_file_id AND entity.deleted = 0
        WHERE source.source_file_id = ?`,
      sourceFileId,
    ),
  ][0];
}

/**
 * Whether a track or an image still uses a source file. A picture embedded in an audio file is a
 * source file of its own, derived from the audio file, so its image never keeps the audio file.
 */
function inUse(lib: LibraryDurableObject, sourceFileId: string, gone: Gone): boolean {
  const tracks = lib.sql.exec<{ id: string }>(
    `SELECT entity_id AS id FROM entities
      WHERE entity_type = 'track' AND deleted = 0
        AND json_extract(payload, '$.sourceFileId') = ?`,
    sourceFileId,
  );
  if ([...tracks].some(({ id }) => !gone.tracks.has(id))) {
    return true;
  }
  const images = lib.sql.exec<{ id: string }>(
    `SELECT image.image_id AS id
       FROM images AS image
       JOIN source_files AS source ON source.source_file_id = image.source_file_id
      WHERE image.source_file_id = ? AND source.kind = 'image'`,
    sourceFileId,
  );
  return [...images].some(({ id }) => !gone.images.has(id));
}

/**
 * Deletes for those of `candidates` that nothing uses once `gone` is deleted, together with the
 * CUE sheets and notes of every source left without an audio or image file.
 */
export function unusedSourceFileDeletes(
  lib: LibraryDurableObject,
  candidates: Iterable<string>,
  gone: Gone = { tracks: new Set(), images: new Set() },
): SourceFileDelete[] {
  const deleted = new Map<string, string | null>();
  const sources = new Set<string>();
  for (const sourceFileId of new Set(candidates)) {
    const file = liveSourceFile(lib, sourceFileId);
    if (!file || inUse(lib, sourceFileId, gone)) {
      continue;
    }
    deleted.set(sourceFileId, file.blob_object_key);
    sources.add(file.source_id);
  }
  for (const sourceId of sources) {
    const files = [
      ...lib.sql.exec<{
        source_file_id: string;
        kind: string;
        blob_object_key: string | null;
        parent_source_file_id: string | null;
      }>(
        `SELECT source.source_file_id, source.kind, source.blob_object_key,
                source.parent_source_file_id
           FROM source_files AS source
           JOIN entities AS entity ON entity.entity_type = 'sourceFile'
             AND entity.entity_id = source.source_file_id AND entity.deleted = 0
          WHERE source.source_id = ?`,
        sourceId,
      ),
    ];
    // The CUE sheets and notes of a source go with its uploaded audio and images. Pictures
    // embedded in its audio files stay while their images do.
    const uploaded = files.filter(({ parent_source_file_id }) => parent_source_file_id === null);
    const media = uploaded.filter(({ kind }) => kind === "audio" || kind === "image");
    if (media.every(({ source_file_id }) => deleted.has(source_file_id))) {
      for (const file of uploaded) {
        deleted.set(file.source_file_id, file.blob_object_key);
      }
    }
  }
  return [...deleted].map(([entityId, objectKey]) => ({
    type: "delete",
    entityType: "sourceFile",
    entityId,
    objectKey,
  }));
}

/**
 * The source files that `writes` leave unused: those of the tracks and uploaded images they
 * delete. An original can no longer be listed or downloaded once nothing uses it.
 */
export function sourceFilesLeftUnused(
  lib: LibraryDurableObject,
  writes: readonly PlannedEntityWrite[],
): SourceFileDelete[] {
  const deletedIds = (entityType: string) =>
    new Set(
      writes.flatMap((write) =>
        write.type === "delete" && write.entityType === entityType ? [write.entityId] : [],
      ),
    );
  const gone = {
    tracks: deletedIds("track"),
    images: deletedIds("image"),
  };
  const alreadyDeleted = deletedIds("sourceFile");
  const candidates = [
    ...[...gone.tracks].flatMap((trackId) =>
      [
        ...lib.sql.exec<{ id: string | null }>(
          `SELECT json_extract(payload, '$.sourceFileId') AS id FROM entities
            WHERE entity_type = 'track' AND entity_id = ?`,
          trackId,
        ),
      ].flatMap(({ id }) => (id ? [id] : [])),
    ),
    ...[...gone.images].flatMap((imageId) =>
      [
        ...lib.sql.exec<{ id: string }>(
          "SELECT source_file_id AS id FROM images WHERE image_id = ?",
          imageId,
        ),
      ].map(({ id }) => id),
    ),
  ];
  return unusedSourceFileDeletes(lib, candidates, gone).filter(
    ({ entityId }) => !alreadyDeleted.has(entityId),
  );
}

/**
 * Deletes source files outside a library command, as one synced change each, and queues their
 * objects for deletion. Runs in the caller's transaction when there is one.
 */
export function applySourceFileDeletes(
  lib: LibraryDurableObject,
  deletes: readonly SourceFileDelete[],
  reason: string,
): void {
  if (deletes.length === 0) {
    return;
  }
  let revision = currentRevision(lib);
  const occurredAt = new Date().toISOString();
  for (const write of deletes) {
    revision += 1;
    deleteStoredEntity(lib, write.entityType, write.entityId);
    lib.sql.exec(
      `UPDATE entities SET deleted = 1, revision = ?, updated_at = ?
        WHERE entity_type = ? AND entity_id = ?`,
      revision,
      Date.now(),
      write.entityType,
      write.entityId,
    );
    lib.sql.exec(
      `INSERT INTO sync_events(revision, event_id, mutation_id, operation, occurred_at)
       VALUES (?, ?, NULL, ?, ?)`,
      revision,
      crypto.randomUUID(),
      JSON.stringify({ type: "delete", entityType: write.entityType, entityId: write.entityId }),
      occurredAt,
    );
    if (write.objectKey) {
      lib.sql.exec(
        `INSERT INTO deletion_outbox(object_key, reason, attempt, next_attempt_at)
         VALUES (?, ?, 0, ?)
         ON CONFLICT(object_key) DO UPDATE SET
           reason = excluded.reason, attempt = 0,
           next_attempt_at = excluded.next_attempt_at,
           lease_owner = NULL, lease_expires_at = NULL,
           last_error = NULL, completed_at = NULL`,
        write.objectKey,
        reason,
        Date.now(),
      );
    }
  }
  lib.sql.exec(
    "UPDATE library_state SET revision = ?, updated_at = ? WHERE singleton = 1",
    revision,
    Date.now(),
  );
  if (deletes.some(({ objectKey }) => objectKey)) {
    wakeDeletionConsumer(lib);
  }
}

/**
 * Discards the files of a source that was uploaded but never committed. Returns whether the
 * source was committed after all, in which case nothing is discarded.
 */
export function discardUncommittedSource(
  lib: LibraryDurableObject,
  userId: string,
  sourceId: string,
): { committed: boolean; discarded: number } {
  const committed =
    [
      ...lib.sql.exec<{ job_id: string }>(
        "SELECT job_id FROM jobs WHERE idempotency_key = ?",
        `bundle:${userId}:${sourceId}`,
      ),
    ].length > 0;
  if (committed) {
    return {
      committed,
      discarded: 0,
    };
  }
  const deletes = [
    ...lib.sql.exec<{ source_file_id: string; blob_object_key: string | null }>(
      `SELECT source.source_file_id, source.blob_object_key
         FROM source_files AS source
         JOIN entities AS entity ON entity.entity_type = 'sourceFile'
           AND entity.entity_id = source.source_file_id AND entity.deleted = 0
        WHERE source.source_id = ?`,
      sourceId,
    ),
  ].map((file): SourceFileDelete => ({
    type: "delete",
    entityType: "sourceFile",
    entityId: file.source_file_id,
    objectKey: file.blob_object_key,
  }));
  lib.ctx.storage.transactionSync(() => applySourceFileDeletes(lib, deletes, "uncommitted_upload"));
  return {
    committed,
    discarded: deletes.length,
  };
}
