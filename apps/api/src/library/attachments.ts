import type { LibraryImportEntity } from "@streamist/core/ingest";
import type { Entity } from "@streamist/core/library";
import { LIMITS } from "@streamist/core/limits";
import { attachmentName } from "@streamist/core/media";

import { uuidV7 } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import countByAlbum from "./queries/attachments/count-by-album.sql";
import listUnattachedBySource from "./queries/attachments/list-unattached-by-source.sql";
import { entityExists } from "./snapshot.ts";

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

/** Returns the remaining attachment capacity for an album, or null if the album does not exist. */
export function attachmentRoom(lib: LibraryDurableObject, albumId: string): number | null {
  if (!entityExists(lib, "album", albumId)) {
    return null;
  }
  const count = countByAlbum.runSync(lib.sql, { albumId })?.count ?? 0;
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
  return listUnattachedBySource.runSync(lib.sql, { sourceId }).map((file) =>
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
export function missingAttachments(entities: readonly Entity[], now: string): object[] {
  const sourceOf = new Map<string, string>();
  const attached = new Set<string>();
  for (const entity of entities) {
    if (entity.entityType === "sourceFile") {
      sourceOf.set(entity.id, entity.sourceId);
    } else if (entity.entityType === "attachment") {
      attached.add(entity.sourceFileId);
    }
  }
  const files = entities
    .filter((entity) => entity.entityType === "sourceFile")
    .filter((file) => file.kind === "supplemental" && !attached.has(file.id));
  if (!files.length) {
    return [];
  }
  /** Maps each source ID to the album holding the majority of entities produced by that source. */
  const albumsBySource = (made: readonly { sourceFileId: string; albumId: string }[]) => {
    const counts = new Map<string, Map<string, number>>();
    for (const { sourceFileId, albumId } of made) {
      const sourceId = sourceOf.get(sourceFileId);
      if (sourceId) {
        const albums = counts.get(sourceId) ?? new Map<string, number>();
        albums.set(albumId, (albums.get(albumId) ?? 0) + 1);
        counts.set(sourceId, albums);
      }
    }
    return new Map(
      [...counts].map(([sourceId, albums]) => {
        const [album] = [...albums].toSorted(
          ([leftId, left], [rightId, right]) => right - left || leftId.localeCompare(rightId),
        );
        return [sourceId, album![0]];
      }),
    );
  };
  const byTracks = albumsBySource(entities.filter((entity) => entity.entityType === "track"));
  const byImages = albumsBySource(
    entities.flatMap((entity) =>
      entity.entityType === "image" && entity.owner.type === "album"
        ? [{ sourceFileId: entity.sourceFileId, albumId: entity.owner.id }]
        : [],
    ),
  );
  return files
    .toSorted((left, right) => left.filename.localeCompare(right.filename))
    .flatMap((file) => {
      const albumId = byTracks.get(file.sourceId) ?? byImages.get(file.sourceId);
      if (!albumId) {
        return [];
      }
      return [
        newAttachment({
          albumId,
          name: attachmentName(file.filename),
          sourceFileId: file.id,
          userId: file.userId,
          now,
        }),
      ];
    });
}
