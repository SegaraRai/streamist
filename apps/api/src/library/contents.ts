import type { PublicLibraryEntity } from "@streamist/core/library";

import { publicEntitiesByIds } from "./public-library.ts";
import countPlaylistEntries from "./queries/public/count-playlist-entries.sql";
import { withVisibleEntries, type LibraryScope, type ScopedType } from "./scope.ts";

/** Entities built at a time. */
const STEP = 2_000;

/**
 * Entries of playlists in one answer, about 95 bytes each. Building an answer takes several times its
 * size, of the 128 MB that the object has.
 */
export const ENTRIES_AT_ONCE = 100_000;

/** Returns how many of these playlists, from the first on, one answer can hold: at least one. */
export function fittingAtOnce(entries: readonly number[]): number {
  let sum = 0;
  const over = entries.findIndex((count) => (sum += count) > ENTRIES_AT_ONCE);
  return over < 0 ? entries.length : Math.max(over, 1);
}

/**
 * Returns those of these entities that the profile sees, and the ID to ask for next if the playlists
 * among them are too long for one answer.
 */
export function entitiesByIds(
  scope: LibraryScope,
  ids: readonly string[],
): {
  entities: PublicLibraryEntity[];
  next: string | null;
} {
  const entries = new Map(
    countPlaylistEntries
      .runSync(scope.lib.sql, {
        idsJson: JSON.stringify(ids),
      })
      .map((row) => [row.id, row.entries]),
  );
  const fitting = fittingAtOnce(ids.map((id) => entries.get(id) ?? 0));
  return {
    entities: scopedEntities(scope, ids.slice(0, fitting)),
    next: ids[fitting] ?? null,
  };
}

/** Returns those of these entities that the profile sees. */
export function scopedEntities(scope: LibraryScope, ids: readonly string[]): PublicLibraryEntity[] {
  const types: ScopedType[] = [
    "album",
    "artist",
    "attachment",
    "image",
    "playlist",
    "tag",
    "track",
  ];
  const visible = scope.isOwner
    ? new Set(ids)
    : new Set(types.flatMap((type) => [...scope.visible(type, ids)]));
  const wanted = [...visible];
  const entities: PublicLibraryEntity[] = [];
  for (let start = 0; start < wanted.length; start += STEP) {
    entities.push(...publicEntitiesByIds(scope.lib, wanted.slice(start, start + STEP)));
  }
  withVisibleEntries(scope, entities);
  return entities;
}

/**
 * Returns these entities with what they contain: the tracks of albums, artists and playlists, the
 * albums of tracks, the artists that these credit, and the images and attachments of the entities
 * asked for and of the albums.
 */
export function entitiesWithContents(
  scope: LibraryScope,
  ids: readonly string[],
): PublicLibraryEntity[] {
  const rows = scope.lib.sql.exec<{ id: string }>(
    `WITH
      asked AS (SELECT value AS id FROM json_each(?1)),
      listed_tracks AS MATERIALIZED (
        SELECT id FROM tracks WHERE id IN (SELECT id FROM asked)
        UNION SELECT id FROM tracks WHERE album_id IN (SELECT id FROM asked)
        UNION SELECT track_id FROM track_credits WHERE artist_id IN (SELECT id FROM asked)
        UNION SELECT track_id FROM playlist_entries WHERE playlist_id IN (SELECT id FROM asked)
      ),
      listed_albums AS MATERIALIZED (
        SELECT id FROM albums WHERE id IN (SELECT id FROM asked)
        UNION SELECT album_id FROM tracks WHERE id IN (SELECT id FROM listed_tracks)
      ),
      owners AS MATERIALIZED (
        SELECT id FROM asked UNION SELECT id FROM listed_albums
      )
    SELECT id FROM (
      SELECT id FROM asked
      UNION SELECT id FROM listed_tracks
      UNION SELECT id FROM listed_albums
    )
    UNION SELECT id FROM (
      SELECT artist_id AS id FROM track_credits WHERE track_id IN (SELECT id FROM listed_tracks)
      UNION SELECT artist_id FROM album_credits WHERE album_id IN (SELECT id FROM listed_albums)
    )
    UNION SELECT id FROM (
      SELECT id FROM images
        WHERE COALESCE(album_id, artist_id, playlist_id) IN (SELECT id FROM owners)
      UNION SELECT id FROM attachments WHERE album_id IN (SELECT id FROM listed_albums)
    )`,
    JSON.stringify(ids),
  );
  return scopedEntities(
    scope,
    rows.toArray().map(({ id }) => id),
  );
}

/** Entities in one page of `listEntities`. */
const PAGE = 500;

const LISTED = {
  album: "albums",
  artist: "artists",
  playlist: "playlists",
  tag: "tags",
} as const;

export type ListedType = keyof typeof LISTED;

/** Returns the next entities of a type in the order of their IDs, which is that of their creation. */
export function listEntities(
  scope: LibraryScope,
  type: ListedType,
  after = "",
): { entities: PublicLibraryEntity[]; next: string | null } {
  // Playlists may be long.
  const limit = type === "playlist" ? 10 : PAGE;
  const ids = scope
    .rows<{ id: string }>(
      `SELECT entity.id FROM ${LISTED[type]} AS entity
      WHERE entity.id > ?3 AND ${scope.sees(type, "entity.id")} ORDER BY entity.id LIMIT ?4`,
      after,
      limit,
    )
    .toArray()
    .map(({ id }) => id);
  const entities = new Map(
    scopedEntities(scope, ids).map((entity) => [entity.id as string, entity]),
  );
  return {
    entities: ids.flatMap((id) => entities.get(id) ?? []),
    next: ids.length === limit ? ids.at(-1)! : null,
  };
}
