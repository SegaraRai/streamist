import type { PlannedEntityWrite } from "@streamist/core";

import type { LibraryDurableObject } from "./durable-object.ts";
import creditedArtistsForOwners from "./queries/artist-cleanup/credited-artists-for-owners.sql";
import isArtistUnused from "./queries/artist-cleanup/is-artist-unused.sql";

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
  return [...new Set(candidates)].filter((artistId) =>
    Boolean(
      isArtistUnused.runSync(lib.sql, {
        artistId,
        deleted,
      }),
    ),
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
  const gone = {
    albums: deletedIds("album"),
    tracks: deletedIds("track"),
  };
  if (gone.albums.size === 0 && gone.tracks.size === 0) {
    return [];
  }
  const alreadyDeleted = deletedIds("artist");
  const credited = creditedArtistsForOwners
    .runSync(lib.sql, {
      ownerIds: JSON.stringify([...gone.albums, ...gone.tracks]),
    })
    .flatMap(({ id }) => (typeof id === "string" ? [id] : []));
  return unusedArtistIds(lib, credited, gone)
    .filter((artistId) => !alreadyDeleted.has(artistId))
    .map((entityId) => ({
      type: "delete",
      entityType: "artist",
      entityId,
      objectKey: null,
    }));
}
