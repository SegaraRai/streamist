import type { CueAudioBinding, MutationReceipt, SourceFileKind } from "@streamist/core";

import { uuidV7 } from "../utils.ts";
import { resolveLibraryArtistNames } from "./artist-names.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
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
  sha256: string;
  objectKey: string;
  cueBinding: CueAudioBinding | null;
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
  const revision = currentRevision(lib);
  const now = new Date().toISOString();
  const existing = [
    ...lib.sql.exec<{ created_at: string | null }>(
      `SELECT json_extract(payload, '$.createdAt') AS created_at
         FROM entities
        WHERE entity_type = 'source' AND entity_id = ? AND deleted = 0`,
      file.sourceId,
    ),
  ][0];
  const mutation = (baseRevision: number, entityType: string, entityId: string, value: object) => ({
    mutationId: uuidV7(),
    deviceId: uuidV7(),
    userId: caller.userId,
    baseRevision,
    createdAt: now,
    operation: { type: "put", entityType, entityId, value },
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
        objectKey: file.objectKey,
        parentSourceFileId: null,
        cueSheetFileId: file.cueBinding?.cueSheetSourceFileId ?? null,
        cueFileIndex: file.cueBinding?.cueFileIndex ?? null,
        cueFileName: file.cueBinding?.cueFileName ?? null,
        revision: revision + 2,
        createdAt: now,
        updatedAt: now,
      }),
    ],
  });
  if (!result.ok) {
    return result;
  }
  return mutationsApplied(result.data.receipts, 2)
    ? ok(null)
    : fail(409, "File metadata update failed");
}

/** Where committed uploads go, and the artists their tracks name. */
export interface IngestDestination {
  targetAlbumId: string | null;
  artistNames: string[];
  albumPerformer: string | null;
}

/** The artists an ingest credits, each matched to an existing artist by name or newly made. */
export function planIngestArtists(lib: LibraryDurableObject, destination: IngestDestination) {
  if (destination.targetAlbumId && !entityExists(lib, "album", destination.targetAlbumId)) {
    return fail(404, "Target album not found");
  }
  const { artistIds, primaryArtistId } = resolveLibraryArtistNames(
    lib,
    destination.artistNames,
    destination.albumPerformer,
  );
  return ok({
    artists: [...artistIds].map(([name, id]) => ({ name, id })),
    primaryArtistId,
  });
}
