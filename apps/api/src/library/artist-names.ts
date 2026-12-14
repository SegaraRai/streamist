import { uuidV7 } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";

/** What two artist names share when they name the same artist: width, case and edge spaces do not count. */
export function artistNameKey(name: string): string {
  return name.normalize("NFKC").trim().toLocaleLowerCase("en-US");
}

export interface ResolvedArtistNames {
  /** Each planned name, with the artist it names. */
  artistIds: Map<string, string>;
  /** The album's artist: the album performer, else the first planned name. */
  primaryArtistId: string;
}

/**
 * Gives each planned artist name the ID of an existing artist with the same name, or a new ID.
 * Names that only differ in width, case or edge spaces share one artist. Releases are never
 * inferred: only artists are matched.
 */
export function resolveArtistNames(
  existing: Iterable<{ id: string; name: string }>,
  artistNames: readonly string[],
  albumPerformer: string | null,
  createId: () => string,
): ResolvedArtistNames {
  const known = new Map<string, string>();
  for (const artist of existing) {
    known.set(artistNameKey(artist.name), artist.id);
  }
  const artistIds = new Map<string, string>();
  const representative = albumPerformer ?? artistNames[0] ?? "Unknown Artist";
  for (const name of [representative, ...artistNames]) {
    if (!artistIds.has(name)) {
      const key = artistNameKey(name);
      const id = known.get(key) ?? createId();
      known.set(key, id);
      artistIds.set(name, id);
    }
  }
  return { artistIds, primaryArtistId: artistIds.get(representative)! };
}

/** Resolves planned artist names against the artists in the library. */
export function resolveLibraryArtistNames(
  lib: LibraryDurableObject,
  artistNames: readonly string[],
  albumPerformer: string | null,
): ResolvedArtistNames {
  const existing = lib.sql.exec<{ id: string; name: string }>(
    `SELECT entity_id AS id, json_extract(payload, '$.name') AS name
       FROM entities
      WHERE entity_type = 'artist' AND deleted = 0 AND payload IS NOT NULL`,
  );
  return resolveArtistNames(existing, artistNames, albumPerformer, uuidV7);
}
