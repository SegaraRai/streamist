import type { PublicLibraryEntity } from "@streamist/core/library";

import { publicEntitiesByIds } from "./public-library.ts";
import countPlaylistEntries from "./queries/public/count-playlist-entries.sql";
import listContents from "./queries/related-entities/list-contents.sql";
import listCreditsAndFiles from "./queries/related-entities/list-credits-and-files.sql";
import listSeenAfter from "./queries/seen/list-seen-after.sql";
import { IDS_AT_ONCE, SCOPED_TYPES, withVisibleEntries, type LibraryScope } from "./scope.ts";

/**
 * Maximum playlist entries per response (~95 bytes each). Serialization allocates several times the
 * payload size against the Durable Object's 128 MB memory limit.
 */
export const ENTRIES_AT_ONCE = 100_000;

/** Entities built at a time. */
const STEP = 2_000;

/** Entities in one page of `listEntities`. */
const PAGE = 500;

export type ListedType = "album" | "artist" | "playlist" | "tag";

/** Returns how many leading playlists fit within a single response (at least one). */
export function fittingAtOnce(entries: readonly number[]): number {
  let sum = 0;
  const over = entries.findIndex((count) => (sum += count) > ENTRIES_AT_ONCE);
  return over < 0 ? entries.length : Math.max(over, 1);
}

/**
 * Returns the visible subset of the requested entities, plus a continuation ID if playlist entries
 * exceed the single-response limit.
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

/** Returns the requested entities visible to the profile. */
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
 * Returns the requested entities along with their related records: tracks of albums, artists, and
 * playlists; albums of tracks; credited artists; and images and attachments for the requested
 * entities and their albums.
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

/** Returns the next page of entities of a given type, ordered by ID (creation order). */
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
