import type { Entity } from "@streamist/core/library";
import type { PlannedEntityWrite } from "@streamist/core/management";

import type { LibraryDurableObject } from "./durable-object.ts";
import creditedArtistsForOwners from "./queries/artist-cleanup/credited-artists-for-owners.sql";
import listTrashedArtists from "./queries/artist-cleanup/list-trashed-artists.sql";
import listUnusedArtists from "./queries/artist-cleanup/list-unused-artists.sql";

type ArtistDelete = Extract<PlannedEntityWrite, { type: "delete" }>;

/** Grace period before repair deletes an unused artist, in case it was just created to be credited. */
const UNUSED_ARTIST_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const idsOf = (rows: readonly { id: unknown }[]) =>
  rows.flatMap(({ id }) => (typeof id === "string" ? [id] : []));

/**
 * Returns candidate artist IDs that have no remaining credits (excluding albums/tracks in
 * `ignoredOwners`) and no user-authored metadata (description, sort name, alias, or image).
 * Prevents empty auto-created import artists from lingering after their album/tracks are deleted,
 * while preserving artists with explicit metadata.
 */
function uncreditedArtistIds(
  lib: LibraryDurableObject,
  candidates: Iterable<string>,
  ignoredOwners: Iterable<string> = [],
  /** Artists whose stored aliases are being removed along with their credits. */
  losingAliases: Iterable<string> = [],
): string[] {
  const artistIds = [...new Set(candidates)];
  return artistIds.length === 0
    ? []
    : idsOf(
        listUnusedArtists.runSync(lib.sql, {
          artistIds: JSON.stringify(artistIds),
          ignoredOwnerIds: JSON.stringify([...ignoredOwners]),
          losingAliasIds: JSON.stringify([...losingAliases]),
        }),
      );
}

/**
 * Excludes artists still referenced by entities in the trash so those trash entries remain
 * restorable. Subsequent repairs clean them up once the trash entries are purged.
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

/** Returns candidate artist IDs unused in both the live library and the trash. */
export function unusedArtistIds(lib: LibraryDurableObject, candidates: Iterable<string>): string[] {
  return withoutTrashed(lib, uncreditedArtistIds(lib, candidates));
}

/** Returns all unused artist IDs in the library older than `UNUSED_ARTIST_GRACE_MS`. */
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
 * Builds delete writes for artists left uncredited by `writes` (via deleted albums/tracks or
 * removed credits). When `trashed` is true, these deletes are bundled into the same trash entry
 * so they are restored together.
 */
export function artistsLeftUnused(
  lib: LibraryDurableObject,
  writes: readonly PlannedEntityWrite[],
  { trashed }: { trashed: boolean },
): ArtistDelete[] {
  const ownerIds = new Set<string>();
  const credited = new Set<string>();
  const alreadyDeleted = new Set<string>();
  const losingAliases = new Set<string>();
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
    } else if (
      write.type === "put" &&
      write.entity.entityType === "artist" &&
      write.entity.aliases.length === 0
    ) {
      losingAliases.add(write.entity.id);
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
  const unused = uncreditedArtistIds(lib, dropped, ownerIds, losingAliases);
  return (trashed ? unused : withoutTrashed(lib, unused)).map((entityId) => ({
    type: "delete",
    entityType: "artist",
    entityId,
    objectKey: null,
  }));
}
