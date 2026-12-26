import type { PlannedEntityWrite } from "@streamist/core/management";

import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { deleteStoredEntity } from "./entities.ts";
import enqueueDeletion from "./queries/source-cleanup/enqueue-deletion.sql";
import getAttachmentBySourceFile from "./queries/source-cleanup/get-attachment-by-source-file.sql";
import getAttachmentSourceFileId from "./queries/source-cleanup/get-attachment-source-file-id.sql";
import getImageSourceFileId from "./queries/source-cleanup/get-image-source-file-id.sql";
import getJobByIdempotencyKey from "./queries/source-cleanup/get-job-by-idempotency-key.sql";
import getLiveSourceFile from "./queries/source-cleanup/get-live-source-file.sql";
import getTrackSourceFileId from "./queries/source-cleanup/get-track-source-file-id.sql";
import hasAttachmentInSource from "./queries/source-cleanup/has-attachment-in-source.sql";
import insertSyncEvent from "./queries/source-cleanup/insert-sync-event.sql";
import listImagesBySourceFile from "./queries/source-cleanup/list-images-by-source-file.sql";
import listLiveSourceFilesBySource from "./queries/source-cleanup/list-live-source-files-by-source.sql";
import listTracksBySourceFile from "./queries/source-cleanup/list-tracks-by-source-file.sql";
import markEntityDeleted from "./queries/source-cleanup/mark-entity-deleted.sql";
import { currentRevision, setLibraryRevision } from "./store.ts";

export type SourceFileDelete = Extract<PlannedEntityWrite, { type: "delete" }>;

/** Entities that a write set deletes, which no longer keep a source file in use. */
interface Gone {
  tracks: ReadonlySet<string>;
  images: ReadonlySet<string>;
  attachments: ReadonlySet<string>;
}

function liveSourceFile(lib: LibraryDurableObject, sourceFileId: string) {
  return getLiveSourceFile.runSync(lib.sql, {
    sourceFileId,
  });
}

/**
 * Whether a track, an image or an attachment still uses a source file. A picture embedded in an audio file is a
 * source file of its own, derived from the audio file, so its image never keeps the audio file.
 */
function inUse(lib: LibraryDurableObject, sourceFileId: string, gone: Gone): boolean {
  const tracks = listTracksBySourceFile.runSync(lib.sql, {
    sourceFileId,
  });
  if (tracks.some(({ id }) => !gone.tracks.has(id))) {
    return true;
  }
  const attachment = getAttachmentBySourceFile.runSync(lib.sql, {
    sourceFileId,
  });
  if (attachment?.id && !gone.attachments.has(attachment.id)) {
    return true;
  }
  const images = listImagesBySourceFile.runSync(lib.sql, {
    sourceFileId,
  });
  return images.some(({ id }) => id !== null && !gone.images.has(id));
}

/**
 * Deletes for those of `candidates` that nothing uses once `gone` is deleted, together with the
 * CUE sheets and notes of every source left without an audio or image file. Those that an album
 * keeps as attachments stay with it.
 */
export function unusedSourceFileDeletes(
  lib: LibraryDurableObject,
  candidates: Iterable<string>,
  gone: Gone = { tracks: new Set(), images: new Set(), attachments: new Set() },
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
    const files = listLiveSourceFilesBySource.runSync(lib.sql, {
      sourceId,
    });
    // The CUE sheets and notes of a source go with its uploaded audio and images. Pictures
    // embedded in its audio files stay while their images do.
    const uploaded = files.filter(({ parent_source_file_id }) => parent_source_file_id === null);
    const media = uploaded.filter(({ kind }) => kind === "audio" || kind === "image");
    if (media.every(({ source_file_id }) => deleted.has(source_file_id))) {
      for (const file of uploaded) {
        if (!inUse(lib, file.source_file_id, gone)) {
          deleted.set(file.source_file_id, file.blob_object_key);
        }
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
 * The source files that `writes` leave unused: those of the tracks, uploaded images and
 * attachments they delete. An original can no longer be listed or downloaded once nothing uses it.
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
    attachments: deletedIds("attachment"),
  };
  const alreadyDeleted = deletedIds("sourceFile");
  const candidates = [
    ...[...gone.tracks].flatMap((trackId) => {
      const id = getTrackSourceFileId.runSync(lib.sql, {
        trackId,
      })?.id;
      return typeof id === "string" ? [id] : [];
    }),
    ...[...gone.images].flatMap((imageId) => {
      const id = getImageSourceFileId.runSync(lib.sql, {
        imageId,
      })?.id;
      return id ? [id] : [];
    }),
    ...[...gone.attachments].flatMap((attachmentId) => {
      const id = getAttachmentSourceFileId.runSync(lib.sql, {
        attachmentId,
      })?.id;
      return id ? [id] : [];
    }),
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
    markEntityDeleted.runSync(lib.sql, {
      revision,
      updatedAt: Date.now(),
      entityType: write.entityType,
      entityId: write.entityId,
    });
    insertSyncEvent.runSync(lib.sql, {
      revision,
      eventId: crypto.randomUUID(),
      operation: JSON.stringify({
        type: "delete",
        entityType: write.entityType,
        entityId: write.entityId,
      }),
      occurredAt,
    });
    if (write.objectKey) {
      enqueueDeletion.runSync(lib.sql, {
        objectKey: write.objectKey,
        reason,
        nextAttemptAt: Date.now(),
      });
    }
  }
  setLibraryRevision(lib, revision, Date.now());
  if (deletes.some(({ objectKey }) => objectKey)) {
    wakeDeletionConsumer(lib);
  }
}

/**
 * Discards the files of a source that was uploaded but never committed. Returns whether the
 * source was committed after all, or holds an attachment, which needs no commit; nothing is
 * discarded then.
 */
export function discardUncommittedSource(
  lib: LibraryDurableObject,
  userId: string,
  sourceId: string,
): { committed: boolean; discarded: number } {
  const committed = Boolean(
    getJobByIdempotencyKey.runSync(lib.sql, {
      idempotencyKey: `bundle:${userId}:${sourceId}`,
    }) ??
    hasAttachmentInSource.runSync(lib.sql, {
      sourceId,
    }),
  );
  if (committed) {
    return {
      committed,
      discarded: 0,
    };
  }
  const deletes = listLiveSourceFilesBySource
    .runSync(lib.sql, {
      sourceId,
    })
    .map((file): SourceFileDelete => ({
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
