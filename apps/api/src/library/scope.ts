import type { Profile, PublicLibraryEntity } from "@streamist/core/library";

import type { LibraryDurableObject } from "./durable-object.ts";
import { requestedProfile } from "./profiles.ts";
import type { LibraryCaller } from "./types.ts";

export type ScopedType = "album" | "artist" | "attachment" | "image" | "playlist" | "tag" | "track";

/** IDs in one bound value: 39 bytes each in JSON, and a value holds at most 2 MB. */
const IDS_AT_ONCE = 20_000;

const TABLES: Record<ScopedType, string> = {
  album: "albums",
  artist: "artists",
  attachment: "attachments",
  image: "images",
  playlist: "playlists",
  tag: "tags",
  track: "tracks",
};

const EVERYTHING = "TRUE";

const rule = (type: "album" | "playlist" | "track", id: string) => `(
  SELECT effect FROM profile_visibility_rules
  WHERE profile_id = ?1 AND subject_type = '${type}' AND subject_id = ${id}
)`;

const taggedRules = (owner: "album" | "track", id: string) => `
  SELECT rule.effect FROM ${owner}_tags AS tagged
  JOIN profile_visibility_rules AS rule
    ON rule.profile_id = ?1 AND rule.subject_type = 'tag' AND rule.subject_id = tagged.tag_id
  WHERE tagged.${owner}_id = ${id}`;

/**
 * What the caller's profile sees of the library, as conditions for queries. The owner sees
 * everything, for which the conditions are `TRUE`.
 *
 * They decide as `projectProfileVisibility` does: a track follows its own rule, else that of its
 * album, else those of its tags, where an exclusion wins, else the profile's default. Everything else
 * is seen with a visible track, except playlists, which have rules of their own.
 */
export class LibraryScope {
  readonly lib: LibraryDurableObject;
  readonly profile: Profile;
  #aliases = 0;

  constructor(lib: LibraryDurableObject, caller: LibraryCaller) {
    this.lib = lib;
    this.profile = requestedProfile(lib, caller);
  }

  get isOwner(): boolean {
    return this.profile.kind === "owner";
  }

  /**
   * Runs a query built with the conditions below. They take the parameters `?1` and `?2`, so
   * `params` start at `?3`.
   */
  rows<T extends Record<string, SqlStorageValue>>(
    sql: string,
    ...params: (string | number)[]
  ): SqlStorageCursor<T> {
    const values = [
      this.profile.id,
      this.profile.defaultVisibility === "visible" ? "include" : "exclude",
      ...params,
    ];
    return this.lib.sql.exec<T>(sql, ...(sql.includes("?") ? values : []));
  }

  /** The condition that the profile sees the entity whose ID `id` is, an SQL expression. */
  sees(type: ScopedType, id: string): string {
    if (this.isOwner) {
      return EVERYTHING;
    }
    switch (type) {
      case "track":
        return this.#exists(
          (track) => `tracks AS ${track} WHERE ${track}.id = ${id}
          AND ${this.seesTrack(track)}`,
        );
      case "album":
        return this.#exists(
          (track) => `tracks AS ${track} WHERE ${track}.album_id = ${id}
          AND ${this.seesTrack(track)}`,
        );
      case "playlist":
        // 'exclude' sorts before 'include', here and below.
        return `COALESCE(${rule("playlist", id)}, ?2) = 'include'`;
      case "artist":
      case "tag":
        return `(${this.#namedBy(type, id)})`;
      case "image":
        return this.#exists(
          (image) => `images AS ${image} WHERE ${image}.id = ${id} AND CASE
            WHEN ${image}.album_id IS NOT NULL THEN ${this.sees("album", `${image}.album_id`)}
            WHEN ${image}.artist_id IS NOT NULL THEN ${this.sees("artist", `${image}.artist_id`)}
            ELSE ${this.sees("playlist", `${image}.playlist_id`)}
          END`,
        );
      default:
        return this.#exists(
          (file) => `attachments AS ${file} WHERE ${file}.id = ${id}
          AND ${this.sees("album", `${file}.album_id`)}`,
        );
    }
  }

  /** The same for a row of `tracks` that the query already has as `track`. */
  seesTrack(track: string): string {
    return this.isOwner
      ? EVERYTHING
      : `COALESCE(
          ${rule("track", `${track}.id`)},
          ${rule("album", `${track}.album_id`)},
          (SELECT MIN(effect) FROM (
            ${taggedRules("track", `${track}.id`)}
            UNION ALL
            ${taggedRules("album", `${track}.album_id`)}
          )),
          ?2
        ) = 'include'`;
  }

  /** Whether the entity exists and the profile sees it. */
  has(type: ScopedType, id: string): boolean {
    return this.visible(type, [id]).has(id);
  }

  /** Returns those of `ids` that exist and that the profile sees. */
  visible(type: ScopedType, ids: readonly string[]): Set<string> {
    const found = new Set<string>();
    for (let start = 0; start < ids.length; start += IDS_AT_ONCE) {
      for (const { id } of this.rows<{ id: string }>(
        `SELECT entity.id FROM ${TABLES[type]} AS entity
        WHERE entity.id IN (SELECT value FROM json_each(?3))
          AND ${type === "track" ? this.seesTrack("entity") : this.sees(type, "entity.id")}`,
        JSON.stringify(ids.slice(start, start + IDS_AT_ONCE)),
      )) {
        found.add(id);
      }
    }
    return found;
  }

  /** Returns how many entities of a type the profile sees. */
  count(type: ScopedType): number {
    return this.rows<{ count: number }>(
      `SELECT COUNT(*) AS count FROM ${TABLES[type]} AS entity
      WHERE ${type === "track" ? this.seesTrack("entity") : this.sees(type, "entity.id")}`,
    ).toArray()[0]!.count;
  }

  /** An artist is seen through a credit, and a tag through what carries it. */
  #namedBy(type: "artist" | "tag", id: string): string {
    const table = type === "artist" ? "credits" : "tags";
    const named = this.#alias();
    const track = this.#alias();
    const onAlbum = this.#alias();
    return `EXISTS (
        SELECT 1 FROM track_${table} AS ${named} JOIN tracks AS ${track} ON ${track}.id = ${named}.track_id
        WHERE ${named}.${type}_id = ${id} AND ${this.seesTrack(track)}
      ) OR EXISTS (
        SELECT 1 FROM album_${table} AS ${onAlbum}
        WHERE ${onAlbum}.${type}_id = ${id} AND ${this.sees("album", `${onAlbum}.album_id`)}
      )`;
  }

  #exists(body: (alias: string) => string): string {
    return `EXISTS (SELECT 1 FROM ${body(this.#alias())})`;
  }

  /** Conditions nest, so each names its tables anew. */
  #alias(): string {
    this.#aliases += 1;
    return `scoped_${String(this.#aliases)}`;
  }
}

/** Lists every entity that the profile sees and the number of its last change. */
export function visibleEntities(
  scope: LibraryScope,
): { type: ScopedType; id: string; seq: number }[] {
  return (Object.keys(TABLES) as ScopedType[]).flatMap((type) =>
    scope
      .rows<{ id: string; seq: number }>(
        `SELECT entity.id, change.seq FROM ${TABLES[type]} AS entity
        JOIN entity_changes AS change ON change.id = entity.id
        WHERE ${type === "track" ? scope.seesTrack("entity") : scope.sees(type, "entity.id")}`,
      )
      .toArray()
      .map(({ id, seq }) => ({
        type,
        id,
        seq,
      })),
  );
}

/** Takes the tracks that the profile does not see out of the playlists among `entities`. */
export function withVisibleEntries(
  scope: LibraryScope,
  entities: readonly PublicLibraryEntity[],
): void {
  const playlists = entities.filter((entity) => entity.entityType === "playlist");
  if (scope.isOwner || playlists.length === 0) {
    return;
  }
  const visible = new Set(
    scope
      .rows<{ id: string }>(
        `SELECT DISTINCT track.id
        FROM playlist_entries AS entry
        JOIN tracks AS track ON track.id = entry.track_id
        WHERE entry.playlist_id IN (SELECT value FROM json_each(?3))
          AND ${scope.seesTrack("track")}`,
        JSON.stringify(playlists.map(({ id }) => id)),
      )
      .toArray()
      .map(({ id }) => id),
  );
  for (const playlist of playlists) {
    playlist.entries = playlist.entries.filter(({ trackId }) => visible.has(trackId));
  }
}
