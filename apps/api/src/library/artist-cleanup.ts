import type { PlannedEntityWrite } from "@streamist/core";

import type { LibraryDurableObject } from "./durable-object.ts";

/** Albums and tracks that a write set deletes, which no longer credit anyone. */
interface Gone {
  albums: ReadonlySet<string>;
  tracks: ReadonlySet<string>;
}

/**
 * Those of `candidates` that nothing credits once `gone` is deleted and that hold nothing of their
 * own: no description, sort name, alias or image. An import makes artists from names; one that
 * only a deleted album or track named would otherwise stay behind, empty. One someone has
 * described is kept.
 */
export function unusedArtistIds(
  lib: LibraryDurableObject,
  candidates: Iterable<string>,
  gone: Gone = { albums: new Set(), tracks: new Set() },
): string[] {
  const deleted = JSON.stringify([...gone.albums, ...gone.tracks]);
  return [...new Set(candidates)].filter(
    (artistId) =>
      [
        ...lib.sql.exec(
          `SELECT 1 FROM entities AS artist
            WHERE artist.entity_type = 'artist' AND artist.entity_id = ? AND artist.deleted = 0
              AND coalesce(json_extract(artist.payload, '$.description'), '') = ''
              AND json_extract(artist.payload, '$.sortName') IS NULL
              AND coalesce(json_array_length(artist.payload, '$.aliases'), 0) = 0
              AND NOT EXISTS (
                SELECT 1 FROM entities AS owner, json_each(owner.payload, '$.credits') AS credit
                 WHERE owner.entity_type IN ('album', 'track') AND owner.deleted = 0
                   AND json_extract(credit.value, '$.artistId') = artist.entity_id
                   AND owner.entity_id NOT IN (SELECT value FROM json_each(?))
              )
              AND NOT EXISTS (
                SELECT 1 FROM images JOIN entities AS image
                  ON image.entity_type = 'image' AND image.entity_id = images.image_id
                 WHERE images.owner_type = 'artist' AND images.owner_id = artist.entity_id
                   AND image.deleted = 0
              )`,
          artistId,
          deleted,
        ),
      ].length > 0,
  );
}

/** Deletes for the artists that only the albums and tracks `writes` delete credited. */
export function artistsLeftUnused(
  lib: LibraryDurableObject,
  writes: readonly PlannedEntityWrite[],
): Extract<PlannedEntityWrite, { type: "delete" }>[] {
  const deletedIds = (entityType: string) =>
    new Set(
      writes.flatMap((write) =>
        write.type === "delete" && write.entityType === entityType ? [write.entityId] : [],
      ),
    );
  const gone = { albums: deletedIds("album"), tracks: deletedIds("track") };
  if (gone.albums.size === 0 && gone.tracks.size === 0) {
    return [];
  }
  const alreadyDeleted = deletedIds("artist");
  const credited = [
    ...lib.sql.exec<{ id: string }>(
      `SELECT DISTINCT json_extract(credit.value, '$.artistId') AS id
         FROM entities AS owner, json_each(owner.payload, '$.credits') AS credit
        WHERE owner.entity_type IN ('album', 'track')
          AND owner.entity_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...gone.albums, ...gone.tracks]),
    ),
  ].map(({ id }) => id);
  return unusedArtistIds(lib, credited, gone)
    .filter((artistId) => !alreadyDeleted.has(artistId))
    .map((entityId) => ({
      type: "delete",
      entityType: "artist",
      entityId,
      objectKey: null,
    }));
}
