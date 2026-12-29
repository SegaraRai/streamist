import type { LibraryImportEntity } from "@streamist/core/ingest";
import { LIMITS } from "@streamist/core/limits";
import { attachmentName } from "@streamist/core/media";

import { uuidV7 } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import countByAlbum from "./queries/attachments/count-by-album.sql";
import listUnattachedBySource from "./queries/attachments/list-unattached-by-source.sql";
import listUnattachedFiles from "./queries/attachments/list-unattached-files.sql";
import { survivingId } from "./redirects.ts";
import { entityExists } from "./store.ts";

/** Builds an unvalidated attachment entity payload before schema parsing and persistence. */
export function newAttachment(attachment: {
  id?: string;
  albumId: string;
  name: string;
  sourceFileId: string;
  userId: string;
  now: string;
}): object {
  const { id = uuidV7(), now, ...fields } = attachment;
  return {
    entityType: "attachment" satisfies LibraryImportEntity["entityType"],
    id,
    ...fields,
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Returns the remaining attachment capacity for an album (or the one it was merged into), or null
 * if the album does not exist.
 */
export function attachmentRoom(lib: LibraryDurableObject, requestedId: string): number | null {
  const albumId = survivingId(lib, "album", requestedId);
  if (!entityExists(lib, "album", albumId)) {
    return null;
  }
  const count =
    countByAlbum.runSync(lib.sql, {
      albumId,
    })?.count ?? 0;
  return Math.max(0, LIMITS.albumAttachments - count);
}

/**
 * Creates attachment payloads for all unattached supplemental files (logs, notes, lyrics, booklets)
 * in `sourceId`, ignoring the manual attachment cap so imported files are never left orphaned.
 * Deleting an attachment deletes its source file, preventing later-finishing files from recreating it.
 */
export function importedAttachments(
  lib: LibraryDurableObject,
  { sourceId, ...target }: { sourceId: string; albumId: string; userId: string; now: string },
): object[] {
  return listUnattachedBySource
    .runSync(lib.sql, {
      sourceId,
    })
    .map((file) =>
      newAttachment({
        ...target,
        name: attachmentName(file.filename),
        sourceFileId: file.source_file_id,
      }),
    );
}

/**
 * Backfills attachments for supplemental files imported before album attachments existed: assigns
 * each file to the album containing the most tracks (or, if none, images) from its import source,
 * skipping sources that produced neither.
 */
export function missingAttachments(
  lib: LibraryDurableObject,
  userId: string,
  now: string,
): object[] {
  return listUnattachedFiles
    .runSync(lib.sql)
    .toSorted((left, right) => left.filename.localeCompare(right.filename))
    .flatMap(({ id, filename, album_id: albumId }) =>
      albumId === null
        ? []
        : [
            newAttachment({
              albumId,
              name: attachmentName(filename),
              sourceFileId: id,
              userId,
              now,
            }),
          ],
    );
}
