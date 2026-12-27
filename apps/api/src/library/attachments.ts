import type { LibraryImportEntity } from "@streamist/core/ingest";
import type { Entity } from "@streamist/core/library";
import { LIMITS } from "@streamist/core/limits";
import { attachmentName } from "@streamist/core/media";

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
  const count = countByAlbum.runSync(lib.sql, { albumId })?.count ?? 0;
  return Math.max(0, LIMITS.albumAttachments - count);
}

/**
 * The logs, notes, lyrics and booklets that came with an import and that nothing holds yet, as
 * attachments of the album it makes, however many it has: a file without an owner could be neither
 * seen nor deleted. Deleting an attachment deletes its file, so none comes back with a file of the
 * import that finishes later.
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
 * Attachments for the files that imports brought before albums kept them: each goes to the album
 * that holds most of the tracks its import made, or most of its pictures once no track is left.
 * Files of an import that has made neither are left out.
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
  /** The album that holds most of what each import made of a kind. */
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
