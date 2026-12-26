import type { LibraryImportEntity } from "@streamist/core/ingest";
import type { Entity } from "@streamist/core/library";
import { LIMITS } from "@streamist/core/limits";
import { attachmentName, isAttachable } from "@streamist/core/media";

import { uuidV7 } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import countByAlbum from "./queries/attachments/count-by-album.sql";
import listUnattachedBySource from "./queries/attachments/list-unattached-by-source.sql";
import { entityExists } from "./snapshot.ts";

/** An attachment as it is before the library has parsed and stored it. */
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

/** How many more attachments an album takes, or null when there is no such album. */
export function attachmentRoom(lib: LibraryDurableObject, albumId: string): number | null {
  if (!entityExists(lib, "album", albumId)) {
    return null;
  }
  return Math.max(0, LIMITS.albumAttachments - countAttachments(lib, albumId));
}

function countAttachments(lib: LibraryDurableObject, albumId: string): number {
  return countByAlbum.runSync(lib.sql, { albumId })?.count ?? 0;
}

/**
 * The logs, notes and booklets that came with an import and that nothing holds yet, as attachments
 * of the album it makes. Deleting an attachment deletes its file, so none comes back with a file
 * of the import that finishes later. What the album has no room for stays with the import's files.
 */
export function importedAttachments(
  lib: LibraryDurableObject,
  { sourceId, ...target }: { sourceId: string; albumId: string; userId: string; now: string },
): object[] {
  const files = listUnattachedBySource.runSync(lib.sql, { sourceId }).filter(isAttachable);
  if (!files.length) {
    return [];
  }
  const room = Math.max(0, LIMITS.albumAttachments - countAttachments(lib, target.albumId));
  return files.slice(0, room).map((file) =>
    newAttachment({
      ...target,
      name: attachmentName(file.filename),
      sourceFileId: file.source_file_id,
    }),
  );
}

/**
 * Attachments for the files that imports brought before albums had any: each goes to the album
 * that holds most of the tracks its import made. Files of an import without tracks are left out.
 */
export function missingAttachments(entities: readonly Entity[], now: string): object[] {
  const sourceOf = new Map<string, string>();
  const attached = new Set<string>();
  const taken = new Map<string, number>();
  for (const entity of entities) {
    if (entity.entityType === "sourceFile") {
      sourceOf.set(entity.id, entity.sourceId);
    } else if (entity.entityType === "attachment") {
      attached.add(entity.sourceFileId);
      taken.set(entity.albumId, (taken.get(entity.albumId) ?? 0) + 1);
    }
  }
  const files = entities
    .filter((entity) => entity.entityType === "sourceFile")
    .filter((file) => isAttachable(file) && !attached.has(file.id));
  if (!files.length) {
    return [];
  }
  const tracksBySource = new Map<string, Map<string, number>>();
  for (const entity of entities) {
    const sourceId = entity.entityType === "track" ? sourceOf.get(entity.sourceFileId) : undefined;
    if (entity.entityType === "track" && sourceId) {
      const albums = tracksBySource.get(sourceId) ?? new Map<string, number>();
      albums.set(entity.albumId, (albums.get(entity.albumId) ?? 0) + 1);
      tracksBySource.set(sourceId, albums);
    }
  }
  return files
    .toSorted((left, right) => left.filename.localeCompare(right.filename))
    .flatMap((file) => {
      const [album] = [...(tracksBySource.get(file.sourceId) ?? [])].toSorted(
        ([leftId, left], [rightId, right]) => right - left || leftId.localeCompare(rightId),
      );
      if (!album) {
        return [];
      }
      const [albumId] = album;
      const count = taken.get(albumId) ?? 0;
      if (count >= LIMITS.albumAttachments) {
        return [];
      }
      taken.set(albumId, count + 1);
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
