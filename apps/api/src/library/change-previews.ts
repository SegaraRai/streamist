import type { Entity } from "@streamist/core/library";
import {
  LibraryCommandPlanError,
  previewAlbumMerge,
  previewArtistSplit,
  previewTrackBatch,
  type AlbumMergePreview,
  type ArtistSplitPreview,
  type LibraryCommand,
  type PlannedEntityWrite,
  type TrackBatchPreview,
} from "@streamist/core/management";

import { commandWrites } from "./commands.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { entitiesByKeys, entitiesByTypes } from "./entities.ts";
import { fail, ok, type LibraryResult } from "./result.ts";
import { currentRevision } from "./store.ts";
import type { LibraryCaller } from "./types.ts";

/** Computes a dry-run preview from the writes `command` would produce without persisting any changes. */
function previewed<T extends object>(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  command: LibraryCommand,
  describe: (entities: readonly Entity[], writes: readonly PlannedEntityWrite[]) => T,
): LibraryResult<T & { revision: number }> {
  try {
    const { entities, writes } = commandWrites(lib, command, caller.userId);
    // Load artists slated for cleanup deletion, which the base command plan did not read.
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

export function previewArtistSplitChange(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  command: Extract<LibraryCommand, { type: "artist.split" }>,
): LibraryResult<ArtistSplitPreview> {
  // Every artist is needed to name the credited ones and to find those with the same name.
  return previewed(lib, caller, command, (entities, writes) =>
    previewArtistSplit([...entities, ...entitiesByTypes(lib, ["artist"])], command, writes),
  );
}
