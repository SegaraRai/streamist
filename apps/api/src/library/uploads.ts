import type { CueAudioBinding } from "@streamist/core/ingest";
import type { MutationReceipt } from "@streamist/core/library";
import type { SourceFileKind } from "@streamist/core/media";

import { uuidV7 } from "../utils.ts";
import { attachmentRoom, newAttachment } from "./attachments.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { projectEntity } from "./entities.ts";
import getLiveEntity from "./queries/ingest/get-live-entity.sql";
import getSourceCreatedAt from "./queries/uploads/get-source-created-at.sql";
import { fail, ok } from "./result.ts";
import { entityExists } from "./snapshot.ts";
import { currentRevision } from "./store.ts";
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
  /** Measured or declared; the transcoder fills in what is missing for what it reads. */
  sha256: string | null;
  crc32: number | null;
  objectKey: string;
  cueBinding: CueAudioBinding | null;
  /** The album that keeps the file as it is, for one uploaded as an attachment. */
  attachment?: UploadedAttachment | null;
}

/** The attachment that an upload declared: its ID is minted once, so a retry makes no second. */
export interface UploadedAttachment {
  id: string;
  albumId: string;
  name: string;
}

/** True when every mutation of a batch applied, or had applied before. */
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
 * Records an uploaded file and its source. The library reads its revision and writes in one
 * turn, so a concurrent change cannot slip between them.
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
    const row = getLiveEntity.runSync(lib.sql, {
      entityType: "sourceFile",
      entityId: sourceFileId,
    });
    const entity = row ? projectEntity(lib, row) : null;
    if (entity?.entityType !== "sourceFile") {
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
