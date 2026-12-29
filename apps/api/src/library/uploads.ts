import type { CueAudioBinding } from "@streamist/core/ingest";
import type { MutationReceipt } from "@streamist/core/library";
import type { SourceFileKind } from "@streamist/core/media";

import { uuidV7 } from "../utils.ts";
import { attachmentRoom, newAttachment } from "./attachments.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { libraryEntity } from "./entities.ts";
import getSourceCreatedAt from "./queries/uploads/get-source-created-at.sql";
import { survivingId } from "./redirects.ts";
import { fail, ok } from "./result.ts";
import { currentRevision, entityExists } from "./store.ts";
import { pushMutations } from "./sync.ts";
import type { LibraryCaller } from "./types.ts";

/** An uploaded file whose object is stored and checked. */
export interface UploadedFile {
  sourceId: string;
  sourceFileId: string;
  kind: SourceFileKind;
  filename: string;
  mediaType: string;
  byteSize: number;
  /** Measured or client-declared digest; the transcoder populates missing digests on ingest. */
  sha256: string | null;
  crc32: number | null;
  objectKey: string;
  cueBinding: CueAudioBinding | null;
  /** Target album attachment metadata when uploaded directly as an attachment. */
  attachment?: UploadedAttachment | null;
}

/** Attachment metadata declared at upload staging; ID is minted once for retry idempotency. */
export interface UploadedAttachment {
  id: string;
  albumId: string;
  name: string;
}

/** Returns true when every mutation in a batch was applied or deduplicated. */
export function mutationsApplied(
  receipts: readonly Pick<MutationReceipt, "outcome">[],
  expected: number,
): boolean {
  return (
    receipts.length === expected &&
    receipts.every(({ outcome }) => outcome === "applied" || outcome === "duplicate")
  );
}

/**
 * Persists an uploaded source file (and its parent source) synchronously in a single turn so no
 * concurrent revision bump can interleave between reading revision and writing.
 */
export function storeUploadedFile(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  file: UploadedFile,
) {
  const { attachment } = file;
  if (attachment && !entityExists(lib, "attachment", attachment.id)) {
    const room = attachmentRoom(lib, attachment.albumId);
    if (room === null) {
      return fail(404, "The album was not found");
    }
    if (room === 0) {
      return fail(409, "The album has no room for more attachments");
    }
  }
  const revision = currentRevision(lib);
  const now = new Date().toISOString();
  const existing = getSourceCreatedAt.runSync(lib.sql, {
    sourceId: file.sourceId,
  });
  const mutation = (baseRevision: number, entityType: string, entityId: string, value: object) => ({
    mutationId: uuidV7(),
    deviceId: uuidV7(),
    userId: caller.userId,
    baseRevision,
    createdAt: now,
    operation: {
      type: "put",
      entityType,
      entityId,
      value,
    },
  });
  const result = pushMutations(lib, caller, {
    mutations: [
      mutation(revision, "source", file.sourceId, {
        entityType: "source",
        id: file.sourceId,
        userId: caller.userId,
        kind: "upload",
        filename: file.filename,
        revision: revision + 1,
        createdAt: existing?.created_at ?? now,
        updatedAt: now,
      }),
      mutation(revision + 1, "sourceFile", file.sourceFileId, {
        entityType: "sourceFile",
        id: file.sourceFileId,
        sourceId: file.sourceId,
        userId: caller.userId,
        kind: file.kind,
        filename: file.filename,
        mediaType: file.mediaType,
        byteSize: file.byteSize,
        sha256: file.sha256,
        crc32: file.crc32,
        objectKey: file.objectKey,
        parentSourceFileId: null,
        cueSheetFileId: file.cueBinding?.cueSheetSourceFileId ?? null,
        cueFileIndex: file.cueBinding?.cueFileIndex ?? null,
        cueFileName: file.cueBinding?.cueFileName ?? null,
        revision: revision + 2,
        createdAt: now,
        updatedAt: now,
      }),
      ...(attachment
        ? [
            mutation(
              revision + 2,
              "attachment",
              attachment.id,
              newAttachment({
                ...attachment,
                albumId: survivingId(lib, "album", attachment.albumId),
                sourceFileId: file.sourceFileId,
                userId: caller.userId,
                now,
              }),
            ),
          ]
        : []),
    ],
  });
  if (!result.ok) {
    return result;
  }
  return mutationsApplied(result.data.receipts, attachment ? 3 : 2)
    ? ok(null)
    : fail(409, "File metadata update failed");
}

/** A source file and the CUE FILE line the server bound it to at commit. */
export interface CueBoundFile {
  sourceFileId: string;
  cueBinding: CueAudioBinding;
}

/** Records on the library's source files the CUE bindings the server made at commit. */
export function recordCueBindings(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  files: readonly CueBoundFile[],
) {
  const revision = currentRevision(lib);
  const now = new Date().toISOString();
  const mutations = [];
  for (const [index, { sourceFileId, cueBinding }] of files.entries()) {
    const entity = libraryEntity(lib, "sourceFile", sourceFileId);
    if (!entity) {
      return fail(409, "source file was not found");
    }
    mutations.push({
      mutationId: uuidV7(),
      deviceId: uuidV7(),
      userId: caller.userId,
      baseRevision: revision + index,
      createdAt: now,
      operation: {
        type: "put",
        entityType: "sourceFile",
        entityId: sourceFileId,
        value: {
          ...entity,
          cueSheetFileId: cueBinding.cueSheetSourceFileId,
          cueFileIndex: cueBinding.cueFileIndex,
          cueFileName: cueBinding.cueFileName,
          revision: revision + index + 1,
          updatedAt: now,
        },
      },
    });
  }
  const result = pushMutations(lib, caller, {
    mutations,
  });
  if (!result.ok) {
    return result;
  }
  return mutationsApplied(result.data.receipts, files.length)
    ? ok(null)
    : fail(409, "CUE binding update failed");
}
