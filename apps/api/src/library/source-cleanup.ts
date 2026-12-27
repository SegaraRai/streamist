import type { PlannedEntityWrite } from "@streamist/core/management";

import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { entityWriter } from "./entity-writes.ts";
import getAttachmentBySourceFile from "./queries/source-cleanup/get-attachment-by-source-file.sql";
import getAttachmentSourceFileId from "./queries/source-cleanup/get-attachment-source-file-id.sql";
import getImageSourceFileId from "./queries/source-cleanup/get-image-source-file-id.sql";
import getJobByIdempotencyKey from "./queries/source-cleanup/get-job-by-idempotency-key.sql";
import getLiveSourceFile from "./queries/source-cleanup/get-live-source-file.sql";
import getTrackSourceFileId from "./queries/source-cleanup/get-track-source-file-id.sql";
import hasAttachmentInSource from "./queries/source-cleanup/has-attachment-in-source.sql";
import listFilesByCueSheet from "./queries/source-cleanup/list-files-by-cue-sheet.sql";
import listImagesBySourceFile from "./queries/source-cleanup/list-images-by-source-file.sql";
import listLiveSourceFilesBySource from "./queries/source-cleanup/list-live-source-files-by-source.sql";
import listTracksBySourceFile from "./queries/source-cleanup/list-tracks-by-source-file.sql";

export type SourceFileDelete = Extract<PlannedEntityWrite, { type: "delete" }>;

/** Entities that a write set deletes, which no longer keep a source file in use. */
interface Gone {
  tracks: ReadonlySet<string>;
  images: ReadonlySet<string>;
  attachments: ReadonlySet<string>;
}

const NOTHING_GONE: Gone = {
  tracks: new Set(),
  images: new Set(),
  attachments: new Set(),
};

/** Files to delete, by ID, with where each is stored and what it came with. */
type DeletedFiles = Map<
  string,
  {
    source_id: string;
    object_key: string | null;
    cue_sheet_file_id: string | null;
  }
>;

/**
 * Whether something still uses a source file: a track, an image or an attachment, or for a CUE
 * sheet a file it cuts. A picture embedded in an audio file is a source file of its own, derived
 * from the audio file, so its image never keeps the audio file.
 */
function inUse(
  lib: LibraryDurableObject,
  sourceFileId: string,
  gone: Gone,
  deleted: DeletedFiles,
): boolean {
  const tracks = listTracksBySourceFile.runSync(lib.sql, {
    sourceFileId,
  });
  if (tracks.some(({ id }) => !gone.tracks.has(id))) {
    return true;
  }
  const attachment = getAttachmentBySourceFile.runSync(lib.sql, {
    sourceFileId,
  });
  if (attachment && !gone.attachments.has(attachment.id)) {
    return true;
  }
  const images = listImagesBySourceFile.runSync(lib.sql, {
    sourceFileId,
  });
  if (images.some(({ id }) => !gone.images.has(id))) {
    return true;
  }
  const cut = listFilesByCueSheet.runSync(lib.sql, {
    sourceFileId,
  });
  return cut.some(({ id }) => !deleted.has(id));
}

/** Those of `candidates` that nothing uses once `gone` is deleted, and the CUE sheets only they used. */
function unusedFiles(
  lib: LibraryDurableObject,
  candidates: Iterable<string>,
  gone: Gone,
): DeletedFiles {
  const deleted: DeletedFiles = new Map();
  const deleteUnused = (sourceFileIds: Iterable<string>) => {
    for (const sourceFileId of new Set(sourceFileIds)) {
      const file = getLiveSourceFile.runSync(lib.sql, {
        sourceFileId,
      });
      if (file && !inUse(lib, sourceFileId, gone, deleted)) {
        deleted.set(sourceFileId, file);
      }
    }
  };
  deleteUnused(candidates);
  deleteUnused([...deleted.values()].flatMap(({ cue_sheet_file_id }) => cue_sheet_file_id ?? []));
  return deleted;
}

const deletesOf = (files: DeletedFiles) =>
  [...files].map(([entityId, { object_key }]): SourceFileDelete => ({
    type: "delete",
    entityType: "sourceFile",
    entityId,
    objectKey: object_key,
  }));

/**
 * Deletes for the files of an import that is given up. Once none of its audio is left, what came
 * with it goes too: no album was made that could have taken it.
 */
export function discardedSourceFileDeletes(
  lib: LibraryDurableObject,
  sourceFileIds: Iterable<string>,
): SourceFileDelete[] {
  const deleted = unusedFiles(lib, sourceFileIds, NOTHING_GONE);
  for (const sourceId of new Set([...deleted.values()].map(({ source_id }) => source_id))) {
    const left = listLiveSourceFilesBySource
      .runSync(lib.sql, {
        sourceId,
      })
      .filter(({ source_file_id }) => !deleted.has(source_file_id));
    if (left.some(({ kind }) => kind === "audio")) {
      continue;
    }
    for (const file of left) {
      if (!inUse(lib, file.source_file_id, NOTHING_GONE, deleted)) {
        deleted.set(file.source_file_id, file);
      }
    }
  }
  return deletesOf(deleted);
}

/**
 * The source files that `writes` leave unused: those of the tracks, uploaded images and
 * attachments they delete, and the CUE sheets of those. Whatever uses a file decides how long it
 * stays, never what it was imported with. An original can no longer be listed or downloaded once
 * nothing uses it.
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
  return deletesOf(unusedFiles(lib, candidates, gone)).filter(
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
  const writer = entityWriter(lib);
  for (const write of deletes) {
    writer.write(write, reason);
  }
  writer.finish();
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
      objectKey: file.object_key,
    }));
  lib.ctx.storage.transactionSync(() => applySourceFileDeletes(lib, deletes, "uncommitted_upload"));
  return {
    committed,
    discarded: deletes.length,
  };
}
