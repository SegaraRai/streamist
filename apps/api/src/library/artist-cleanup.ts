import type { Entity } from "@streamist/core/library";
import type { PlannedEntityWrite } from "@streamist/core/management";

import type { LibraryDurableObject } from "./durable-object.ts";
import creditedArtistsForOwners from "./queries/artist-cleanup/credited-artists-for-owners.sql";
import listTrashedArtists from "./queries/artist-cleanup/list-trashed-artists.sql";
import listUnusedArtists from "./queries/artist-cleanup/list-unused-artists.sql";

type ArtistDelete = Extract<PlannedEntityWrite, { type: "delete" }>;

/** How long a repair leaves an unused artist alone: someone may have made it to credit it next. */
const UNUSED_ARTIST_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const idsOf = (rows: readonly { id: unknown }[]) =>
  rows.flatMap(({ id }) => (typeof id === "string" ? [id] : []));

/**
 * Those of `candidates` that nothing credits, leaving out what the albums and tracks in
 * `ignoredOwners` credit, and that hold nothing of their own: no description, sort name, alias or
 * image. An import makes artists from names; one that only a deleted album or track named would
 * otherwise stay behind, empty. One someone has described is kept.
 */
function uncreditedArtistIds(
  lib: LibraryDurableObject,
  candidates: Iterable<string>,
  ignoredOwners: Iterable<string> = [],
): string[] {
  const artistIds = [...new Set(candidates)];
  return artistIds.length === 0
    ? []
    : idsOf(
        listUnusedArtists.runSync(lib.sql, {
          artistIds: JSON.stringify(artistIds),
          ignoredOwnerIds: JSON.stringify([...ignoredOwners]),
        }),
      );
}

/**
 * Leaves out the artists that something in the trash credits: it could not be restored without
 * them. A repair finds them once the trash has let go of it.
 */
function withoutTrashed(lib: LibraryDurableObject, artistIds: readonly string[]): string[] {
  if (artistIds.length === 0) {
    return [];
  }
  const trashed = new Set(
    idsOf(
      listTrashedArtists.runSync(lib.sql, {
        now: Date.now(),
      }),
    ),
  );
  return artistIds.filter((id) => !trashed.has(id));
}

/** Those of `candidates` that nothing uses, neither in the library nor in the trash. */
export function unusedArtistIds(lib: LibraryDurableObject, candidates: Iterable<string>): string[] {
  return withoutTrashed(lib, uncreditedArtistIds(lib, candidates));
}

/** The artists of a whole library that nothing uses, but for those made only recently. */
export function longUnusedArtistIds(
  lib: LibraryDurableObject,
  entities: readonly Entity[],
): string[] {
  const madeBefore = Date.now() - UNUSED_ARTIST_GRACE_MS;
  return unusedArtistIds(
    lib,
    entities.flatMap((entity) =>
      entity.entityType === "artist" && Date.parse(entity.createdAt) < madeBefore
        ? [entity.id]
        : [],
    ),
  );
}

/**
 * Deletes for the artists that only what `writes` changes credited: the albums and tracks they
 * delete, and the credits they take away. With `trashed`, the deletes go to the trash together
 * with what credited the artists, and are restored with it.
 */
export function artistsLeftUnused(
  lib: LibraryDurableObject,
  writes: readonly PlannedEntityWrite[],
  { trashed }: { trashed: boolean },
): ArtistDelete[] {
  const ownerIds = new Set<string>();
  const credited = new Set<string>();
  const alreadyDeleted = new Set<string>();
  for (const write of writes) {
    if (write.type === "delete") {
      if (write.entityType === "album" || write.entityType === "track") {
        ownerIds.add(write.entityId);
      } else if (write.entityType === "artist") {
        alreadyDeleted.add(write.entityId);
      }
    } else if (
      write.type === "put" &&
      (write.entity.entityType === "album" || write.entity.entityType === "track")
    ) {
      ownerIds.add(write.entity.id);
      for (const { artistId } of write.entity.credits) {
        credited.add(artistId);
      }
    }
  }
  if (ownerIds.size === 0) {
    return [];
  }
  const dropped = idsOf(
    creditedArtistsForOwners.runSync(lib.sql, {
      ownerIds: JSON.stringify([...ownerIds]),
    }),
  ).filter((artistId) => !credited.has(artistId) && !alreadyDeleted.has(artistId));
  const unused = uncreditedArtistIds(lib, dropped, ownerIds);
  return (trashed ? unused : withoutTrashed(lib, unused)).map((entityId) => ({
    type: "delete",
    entityType: "artist",
    entityId,
    objectKey: null,
  }));
}
