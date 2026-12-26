import type { Entity } from "@streamist/core/library";
import {
  LibraryCommandPlanError,
  previewAlbumMerge,
  previewTrackBatch,
  type AlbumMergePreview,
  type LibraryCommand,
  type PlannedEntityWrite,
  type TrackBatchPreview,
} from "@streamist/core/management";

import { commandWrites } from "./commands.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { entitiesByKeys } from "./entities.ts";
import { fail, ok, type LibraryResult } from "./result.ts";
import { currentRevision } from "./store.ts";
import type { LibraryCaller } from "./types.ts";

/** Reads a preview off the writes that `command` would make, and makes none of them. */
function previewed<T extends object>(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  command: LibraryCommand,
  describe: (entities: readonly Entity[], writes: readonly PlannedEntityWrite[]) => T,
): LibraryResult<T & { revision: number }> {
  try {
    const { entities, writes } = commandWrites(lib, command, caller.userId);
    // The plan does not read the artists that it leaves unused.
    const deletedArtists = writes.flatMap((write) =>
      write.type === "delete" && write.entityType === "artist"
        ? [{ entityType: write.entityType, entityId: write.entityId }]
        : [],
    );
    return ok({
      revision: currentRevision(lib),
      ...describe([...entities, ...entitiesByKeys(lib, deletedArtists)], writes),
    });
  } catch (error) {
    if (error instanceof LibraryCommandPlanError) {
      return {
        ...fail(422, error.code),
        code: error.code,
      };
    }
    throw error;
  }
}

export function previewTrackBatchChange(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  command: Extract<LibraryCommand, { type: "track.batchUpdate" }>,
): LibraryResult<TrackBatchPreview> {
  return previewed(lib, caller, command, previewTrackBatch);
}

export function previewAlbumMergeChange(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  command: Extract<LibraryCommand, { type: "album.merge" }>,
): LibraryResult<AlbumMergePreview> {
  return previewed(lib, caller, command, (entities, writes) =>
    previewAlbumMerge(entities, command, writes),
  );
}
