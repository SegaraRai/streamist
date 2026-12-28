import type { PublicLibraryEntity } from "@streamist/core/library";

import { publicEntitiesByIds } from "./public-library.ts";
import countPlaylistEntries from "./queries/public/count-playlist-entries.sql";
import listContents from "./queries/related-entities/list-contents.sql";
import listCreditsAndFiles from "./queries/related-entities/list-credits-and-files.sql";
import listSeenAfter from "./queries/seen/list-seen-after.sql";
import { IDS_AT_ONCE, SCOPED_TYPES, withVisibleEntries, type LibraryScope } from "./scope.ts";

/**
 * Entries of playlists in one answer, about 95 bytes each. Building an answer takes several times its
 * size, of the 128 MB that the object has.
 */
export const ENTRIES_AT_ONCE = 100_000;

/** Entities built at a time. */
const STEP = 2_000;

/** Entities in one page of `listEntities`. */
const PAGE = 500;

export type ListedType = "album" | "artist" | "playlist" | "tag";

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
  const visible = scope.isOwner
    ? new Set(ids)
    : new Set(SCOPED_TYPES.flatMap((type) => [...scope.visible(type, ids)]));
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
  const { sql } = scope.lib;
  const listed = listContents
    .runSync(sql, {
      idsJson: JSON.stringify(ids),
    })
    .map(({ id }) => id);
  const found = new Set(listed);
  for (let start = 0; start < listed.length; start += IDS_AT_ONCE) {
    for (const { id } of listCreditsAndFiles.runSync(sql, {
      idsJson: JSON.stringify(listed.slice(start, start + IDS_AT_ONCE)),
    })) {
      found.add(id);
    }
  }
  return scopedEntities(scope, [...found]);
}

/** Returns the next entities of a type in the order of their IDs, which is that of their creation. */
export function listEntities(
  scope: LibraryScope,
  type: ListedType,
  after = "",
): { entities: PublicLibraryEntity[]; next: string | null } {
  // Playlists may be long.
  const limit = type === "playlist" ? 10 : PAGE;
  const ids = listSeenAfter
    .runSync(scope.lib.sql, {
      profileId: scope.profile.id,
      type,
      after,
      limit,
    })
    .map(({ id }) => id);
  const entities = new Map(
    scopedEntities(scope, ids).map((entity) => [entity.id as string, entity]),
  );
  return {
    entities: ids.flatMap((id) => entities.get(id) ?? []),
    next: ids.length === limit ? ids.at(-1)! : null,
  };
}
