import type { SimilarCollectionsRequest } from "@streamist/core/api";
import {
  artistNameKey,
  PERFORMING_CREDIT_ROLES,
  type PublicLibraryEntity,
} from "@streamist/core/library";
import {
  LIST_KINDS,
  PART_COLLECTION_TRACKS,
  PART_LIST_LENGTH,
  type LibraryListRequest,
  type LibraryPart,
  type LibraryStretch,
  type LibraryView,
  type LibraryViewOptions,
  type ListKind,
} from "@streamist/core/library-part";
import { LIMITS } from "@streamist/core/limits";
import {
  contextStartTime,
  type ContextResolver,
  type PlayerLibrary,
  type TrackIdsRequest,
} from "@streamist/core/playback";
import type { TrackId } from "@streamist/core/primitives";
import { MATCH_RANKS } from "@streamist/core/search";
import { sortByNameSimilarity } from "@streamist/core/text";

import { scopedEntities } from "./contents.ts";
import { publicLibraryEntities } from "./public-library.ts";
import { withVisibleEntries, type LibraryScope, type ScopedType } from "./scope.ts";
import { searchLibraryTexts, searchPage } from "./search.ts";
import { refreshTexts } from "./texts.ts";

const LISTED_TRACKS = "track.album_id, track.disc_number, track.track_number, track.id";

const PERFORMING = [...PERFORMING_CREDIT_ROLES].map((role) => `'${role}'`).join(", ");

const COLLECTION = "collection:";

/** Lists the tags that the profile sees, and how many albums and tracks carry each themselves. */
export function tagsWithUsage(scope: LibraryScope): {
  id: string;
  name: string;
  albums: number;
  tracks: number;
}[] {
  return scope
    .rows<{ id: string; name: string; albums: number; tracks: number }>(
      `SELECT tag.id, tag.name,
        (SELECT COUNT(*) FROM album_tags AS tagged
          WHERE tagged.tag_id = tag.id AND ${scope.sees("album", "tagged.album_id")}) AS albums,
        (SELECT COUNT(*) FROM track_tags AS tagged
          JOIN tracks AS track ON track.id = tagged.track_id
          WHERE tagged.tag_id = tag.id AND ${scope.seesTrack("track")}) AS tracks
      FROM tags AS tag WHERE ${scope.sees("tag", "tag.id")} ORDER BY tag.id`,
    )
    .toArray();
}

/**
 * Collects what a page shows, as `selectLibraryPart` does for a library in memory. A query for each
 * thing reads only that, however large the library is.
 */
export class PartReader {
  readonly scope: LibraryScope;
  readonly ids = new Set<string>();
  readonly trackCounts: Record<string, number> = {};
  creditedTrackCounts: Record<string, number> | undefined;
  tagUsage: LibraryPart["tagUsage"];
  search: LibraryPart["search"];
  imageOwnerId: string | null = null;

  constructor(scope: LibraryScope) {
    this.scope = scope;
  }

  /** The first column of a query, which must be `id`. */
  list(sql: string, ...params: (string | number)[]): string[] {
    return this.scope
      .rows<{ id: string }>(sql, ...params)
      .toArray()
      .map(({ id }) => id);
  }

  #add(ids: readonly string[]): void {
    for (const id of ids) {
      this.ids.add(id);
    }
  }

  /** Adds albums or tracks with the artists and tags they name. */
  #addNamed(owner: "album" | "track", ids: readonly string[]): void {
    this.#add(ids);
    this.#add(
      this.list(
        `SELECT artist_id AS id FROM ${owner}_credits
          WHERE ${owner}_id IN (SELECT value FROM json_each(?3))
        UNION
        SELECT tag_id AS id FROM ${owner}_tags
          WHERE ${owner}_id IN (SELECT value FROM json_each(?3))`,
        JSON.stringify(ids),
      ),
    );
  }

  addAlbums(ids: readonly string[]): void {
    this.#addNamed("album", ids);
    this.countAlbumTracks(ids);
  }

  /** Adds tracks with their albums, and returns the IDs of these. */
  addTracks(ids: readonly string[]): string[] {
    this.#addNamed("track", ids);
    const albumIds = this.list(
      "SELECT DISTINCT album_id AS id FROM tracks WHERE id IN (SELECT value FROM json_each(?3))",
      JSON.stringify(ids),
    );
    this.#addNamed("album", albumIds);
    return albumIds;
  }

  countAlbumTracks(ids: readonly string[]): void {
    for (const { id, count } of this.scope.rows<{ id: string; count: number }>(
      `SELECT value AS id, (
        SELECT COUNT(*) FROM tracks AS track
        WHERE track.album_id = value AND ${this.scope.seesTrack("track")}
      ) AS count FROM json_each(?3)`,
      JSON.stringify(ids),
    )) {
      this.trackCounts[id] = count;
    }
  }

  /** Adds artists, and counts the tracks they perform and those that credit them in any role. */
  addArtists(ids: readonly string[]): void {
    this.#add(ids);
    const sees = this.scope.seesTrack("track");
    const count = (onTrack: string, onAlbum: string) => `(
        SELECT COUNT(*) FROM (
          SELECT track.id FROM track_credits AS credit JOIN tracks AS track ON track.id = credit.track_id
          WHERE credit.artist_id = asked.value AND ${onTrack} AND ${sees}
          UNION
          SELECT track.id FROM album_credits AS credit
          JOIN tracks AS track ON track.album_id = credit.album_id
          WHERE credit.artist_id = asked.value AND ${onAlbum} AND ${sees}
        )
      )`;
    this.creditedTrackCounts = {};
    for (const row of this.scope.rows<{ id: string; performed: number; credited: number }>(
      `SELECT asked.value AS id,
        ${count(`credit.role IN (${PERFORMING})`, "credit.role = 'primary'")} AS performed,
        ${count("TRUE", "TRUE")} AS credited
      FROM json_each(?3) AS asked`,
      JSON.stringify(ids),
    )) {
      this.trackCounts[row.id] = row.performed;
      this.creditedTrackCounts[row.id] = row.credited;
    }
  }

  addPlaylists(ids: readonly string[]): void {
    this.#add(ids);
    for (const { id, count } of this.scope.rows<{ id: string; count: number }>(
      `SELECT value AS id, (
        SELECT COUNT(*) FROM playlist_entries AS entry JOIN tracks AS track ON track.id = entry.track_id
        WHERE entry.playlist_id = value AND ${this.scope.seesTrack("track")}
      ) AS count FROM json_each(?3)`,
      JSON.stringify(ids),
    )) {
      this.trackCounts[id] = count;
    }
  }

  firstAlbums(limit: number, offset = 0): string[] {
    return this.list(
      `SELECT album.id FROM albums AS album WHERE ${this.scope.sees("album", "album.id")}
      ORDER BY album.created_at DESC, album.id DESC LIMIT ?3 OFFSET ?4`,
      limit,
      offset,
    );
  }

  firstTracks(limit: number, offset = 0): string[] {
    return this.list(
      `SELECT track.id FROM tracks AS track WHERE ${this.scope.seesTrack("track")}
      ORDER BY ${LISTED_TRACKS} LIMIT ?3 OFFSET ?4`,
      limit,
      offset,
    );
  }

  lastChanged(kind: ListKind, limit: number, offset = 0): string[] {
    const sees = kind === "track" ? this.scope.seesTrack("item") : this.scope.sees(kind, "item.id");
    return this.list(
      `SELECT item.id FROM ${kind}s AS item JOIN records AS record ON record.id = item.id
      WHERE ${sees} ORDER BY record.updated_at DESC, item.id DESC LIMIT ?3 OFFSET ?4`,
      limit,
      offset,
    );
  }

  /** Artists or playlists, by name. */
  firstNamed(type: "artist" | "playlist", limit: number, offset = 0): string[] {
    refreshTexts(this.scope.lib);
    return this.list(
      `SELECT text.id FROM library_texts AS text
      WHERE text.type = '${type}' AND text.sort_key IS NOT NULL
        AND ${this.scope.sees(type, "text.id")}
      ORDER BY text.sort_key, text.id LIMIT ?3 OFFSET ?4`,
      limit,
      offset,
    );
  }

  addTags(): void {
    const usage: NonNullable<LibraryPart["tagUsage"]> = {};
    for (const row of tagsWithUsage(this.scope)) {
      this.ids.add(row.id);
      usage[row.id] = {
        albums: row.albums,
        tracks: row.tracks,
      };
    }
    this.tagUsage = usage;
  }

  addSearch(query: string): void {
    const found = searchLibraryTexts(this.scope, query, PART_LIST_LENGTH);
    this.search = {
      query,
      counts: {
        album: found?.album.count ?? 0,
        artist: found?.artist.count ?? 0,
        playlist: found?.playlist.count ?? 0,
        track: found?.track.count ?? 0,
      },
    };
    if (!found) {
      return;
    }
    // The best ranks first; albums, artists and playlists share the room, in this order.
    const collections = { album: [], artist: [], playlist: [] } as Record<string, string[]>;
    const tracks: string[] = [];
    let room = PART_LIST_LENGTH;
    for (const rank of MATCH_RANKS) {
      for (const kind of ["album", "artist", "playlist"] as const) {
        const ids = found[kind].ids[rank].slice(0, room);
        room -= ids.length;
        collections[kind]!.push(...ids);
      }
      tracks.push(...found.track.ids[rank].slice(0, PART_LIST_LENGTH - tracks.length));
    }
    this.addTracks(tracks);
    this.addAlbums(collections.album!);
    this.addArtists(collections.artist!);
    this.addPlaylists(collections.playlist!);
  }

  /** The tracks that the page of an album, artist or playlist shows, in its order. */
  collectionTracks(type: "album" | "artist" | "playlist", id: string, limit: number, offset = 0) {
    const sees = this.scope.seesTrack("track");
    const from = {
      album: `tracks AS track WHERE track.album_id = ?3 AND ${sees} ORDER BY ${LISTED_TRACKS}`,
      playlist: `playlist_entries AS entry JOIN tracks AS track ON track.id = entry.track_id
        WHERE entry.playlist_id = ?3 AND ${sees} ORDER BY entry.position`,
      artist: `tracks AS track WHERE track.id IN (
          SELECT track_id FROM track_credits WHERE artist_id = ?3
          UNION ALL
          SELECT made.id FROM album_credits AS credit
          JOIN tracks AS made ON made.album_id = credit.album_id WHERE credit.artist_id = ?3
        ) AND ${sees} ORDER BY ${LISTED_TRACKS}`,
    }[type];
    return this.list(`SELECT track.id FROM ${from} LIMIT ?4 OFFSET ?5`, id, limit, offset);
  }

  collectionType(id: string) {
    return (["album", "artist", "playlist"] as const).find((each) => this.scope.has(each, id));
  }

  addCollection(id: string): void {
    const type = this.collectionType(id);
    if (!type) {
      return;
    }
    this.imageOwnerId = id;
    const tracks = this.collectionTracks(type, id, PART_COLLECTION_TRACKS);
    if (type === "album") {
      this.addAlbums([id]);
      this.addTracks(tracks);
    } else if (type === "playlist") {
      this.addPlaylists([id]);
      this.addTracks(tracks);
    } else {
      this.addArtists([id]);
      const albumIds = this.list(
        `SELECT DISTINCT credit.album_id AS id FROM album_credits AS credit
        WHERE credit.artist_id = ?3 AND ${this.scope.sees("album", "credit.album_id")}`,
        id,
      );
      this.#addNamed("album", albumIds);
      const shown = this.addTracks(tracks);
      this.countAlbumTracks([...new Set([...albumIds, ...shown])]);
    }
  }

  addView(view: LibraryView, { recent = [], query = "" }: LibraryViewOptions): void {
    switch (view) {
      case "home": {
        this.addAlbums(this.firstAlbums(16));
        this.addTracks(this.firstTracks(5));
        const visible = this.scope.visible("track", recent);
        this.addTracks(recent.filter((id) => visible.has(id)).slice(0, 5));
        break;
      }
      case "albums":
        this.addAlbums(this.firstAlbums(PART_LIST_LENGTH));
        break;
      case "artists":
        this.addArtists(this.firstNamed("artist", PART_LIST_LENGTH));
        break;
      case "playlists":
        this.addPlaylists(this.firstNamed("playlist", PART_LIST_LENGTH));
        break;
      case "tracks":
        this.addTracks(this.firstTracks(PART_LIST_LENGTH));
        break;
      case "settings":
        this.addTags();
        break;
      case "search":
        this.addSearch(query);
        break;
      case "now-playing":
      case "none":
        break;
      default:
        this.addCollection(view.slice(COLLECTION.length));
    }
  }

  counts(): LibraryPart["counts"] {
    const count = (type: ScopedType) => this.scope.count(type);
    return {
      album: count("album"),
      artist: count("artist"),
      playlist: count("playlist"),
      track: count("track"),
    };
  }

  part(view: LibraryView): LibraryPart {
    const { creditedTrackCounts, tagUsage, search } = this;
    return {
      view,
      counts: this.counts(),
      trackCounts: this.trackCounts,
      ...(creditedTrackCounts && { creditedTrackCounts }),
      ...(tagUsage && { tagUsage }),
      ...(search && { search }),
    };
  }

  entities(): PublicLibraryEntity[] {
    if (this.ids.size === 0) {
      return [];
    }
    const entities = publicLibraryEntities(this.scope.lib, {
      ids: this.ids,
      imageOwnerId: this.imageOwnerId,
      // Lists show how long playlists are; all of their entries together may be too much.
      entriesOf: this.imageOwnerId ?? "",
    });
    withVisibleEntries(this.scope, entities);
    return entities;
  }
}

/** Reads what the page `view` shows of the library that the profile sees. */
export function libraryPart(
  scope: LibraryScope,
  view: LibraryView,
  options: LibraryViewOptions = {},
): {
  entities: PublicLibraryEntity[];
  part: LibraryPart;
} {
  const reader = new PartReader(scope);
  reader.addView(view, options);
  return {
    entities: reader.entities(),
    part: reader.part(view),
  };
}

function collectionTrackCount(
  scope: LibraryScope,
  type: "album" | "artist" | "playlist",
  id: string,
): number {
  const reader = new PartReader(scope);
  if (type === "artist") {
    reader.addArtists([id]);
    return reader.creditedTrackCounts?.[id] ?? 0;
  }
  if (type === "album") {
    reader.countAlbumTracks([id]);
  } else {
    reader.addPlaylists([id]);
  }
  return reader.trackCounts[id] ?? 0;
}

/** Reads a stretch of a list of what the profile sees, as `stretchOfLibrary`. */
export function libraryStretch(
  scope: LibraryScope,
  { kinds, q, in: collectionId, order, offset, limit }: LibraryListRequest,
): {
  entities: PublicLibraryEntity[];
  stretch: LibraryStretch;
} {
  const reader = new PartReader(scope);
  let counts: LibraryPart["counts"];
  const items: {
    id: string;
    kind: ListKind;
  }[] = [];
  if (collectionId) {
    const type = reader.collectionType(collectionId);
    counts = {
      album: 0,
      artist: 0,
      playlist: 0,
      track: type ? collectionTrackCount(scope, type, collectionId) : 0,
    };
    if (type) {
      items.push(
        ...reader.collectionTracks(type, collectionId, limit, offset).map((id) => ({
          id,
          kind: "track" as const,
        })),
      );
    }
  } else if (q === undefined) {
    counts = reader.counts();
    let skipped = offset;
    for (const kind of kinds) {
      const room = limit - items.length;
      if (room > 0 && skipped < counts[kind]) {
        const ids =
          order === "recent"
            ? reader.lastChanged(kind, room, skipped)
            : kind === "album"
              ? reader.firstAlbums(room, skipped)
              : kind === "track"
                ? reader.firstTracks(room, skipped)
                : reader.firstNamed(kind, room, skipped);
        items.push(
          ...ids.map((id) => ({
            id,
            kind,
          })),
        );
      }
      skipped = Math.max(0, skipped - counts[kind]);
    }
  } else {
    // The page shows how many there are of every kind.
    const found = searchPage(
      scope,
      q,
      {
        kinds,
        offset,
        limit,
      },
      LIST_KINDS,
    );
    ({ counts } = found);
    items.push(...found.page);
  }
  const idsOf = (kind: ListKind) => items.flatMap((item) => (item.kind === kind ? [item.id] : []));
  reader.addTracks(idsOf("track"));
  reader.addAlbums(idsOf("album"));
  if (kinds.includes("artist")) {
    reader.addArtists(idsOf("artist"));
  }
  reader.addPlaylists(idsOf("playlist"));
  const { creditedTrackCounts } = reader;
  return {
    entities: reader.entities(),
    stretch: {
      total: kinds.reduce((sum, kind) => sum + counts[kind], 0),
      counts,
      ids: items.map(({ id }) => id),
      trackCounts: reader.trackCounts,
      ...(creditedTrackCounts && { creditedTrackCounts }),
    },
  };
}

/** Returns these entities with the albums of tracks, and the artists and tags that both name. */
export function entitiesWithNames(
  scope: LibraryScope,
  ids: readonly string[],
): PublicLibraryEntity[] {
  const reader = new PartReader(scope);
  reader.addTracks([...scope.visible("track", ids)]);
  reader.addAlbums([...scope.visible("album", ids)]);
  const others = (["artist", "attachment", "image", "playlist", "tag"] as const).flatMap((type) => [
    ...scope.visible(type, ids),
  ]);
  return [
    ...reader.entities(),
    ...scopedEntities(
      scope,
      others.filter((id) => !reader.ids.has(id)),
    ),
  ];
}

/** Lists the tracks that playing something plays, as `trackIdsOfLibrary`. */
export function trackIds(
  scope: LibraryScope,
  request: TrackIdsRequest,
): { startedAt: string; ids: string[] } {
  const latest = scope
    .rows<{ at: string | null }>("SELECT MAX(created_at) AS at FROM tracks")
    .toArray()[0]!.at;
  const startedAt =
    ("startedAt" in request && request.startedAt) ||
    contextStartTime(latest === null ? [] : [{ createdAt: latest }]);
  const reader = new PartReader(scope);
  switch (request.of) {
    case "library":
    case "artist":
      return {
        startedAt,
        ids: contextTrackIds(
          scope,
          {
            kind: request.of,
            id: request.of === "artist" ? request.id : null,
          },
          startedAt,
        ),
      };
    case "album":
    case "playlist":
      return {
        startedAt,
        ids: scope.has(request.of, request.id)
          ? reader.collectionTracks(request.of, request.id, LIMITS.playlistTracks)
          : [],
      };
    default:
      return {
        startedAt,
        ids: searchPage(scope, request.q, {
          kinds: ["track"],
          offset: 0,
          limit: LIMITS.playlistTracks,
        }).page.map(({ id }) => id),
      };
  }
}

/** Lists the artists that have one of these names, or an alias alike. */
export function artistsNamed(scope: LibraryScope, names: readonly string[]) {
  const wanted = new Set(names.map(artistNameKey));
  const credits = (owner: "album" | "track") =>
    `(SELECT COUNT(DISTINCT credit.${owner}_id) FROM ${owner}_credits AS credit
      WHERE credit.artist_id = ?3 AND ${scope.sees(owner, `credit.${owner}_id`)})`;
  return namesOf(scope, "artist")
    .filter(({ title, aliases }) =>
      [title, ...aliases].some((name) => wanted.has(artistNameKey(name))),
    )
    .map((artist) => ({
      ...artist,
      credits: scope
        .rows<{ count: number }>(
          `SELECT ${credits("album")} + ${credits("track")} AS count`,
          artist.id,
        )
        .toArray()[0]!.count,
    }));
}

/** The names of all albums or artists. */
function namesOf(
  scope: LibraryScope,
  kind: "album" | "artist",
): { id: string; title: string; aliases: string[] }[] {
  return scope
    .rows<{ id: string; title: string; aliases: string }>(
      kind === "album"
        ? `SELECT item.id, item.title, '[]' AS aliases FROM albums AS item
          WHERE ${scope.sees("album", "item.id")} ORDER BY item.id`
        : `SELECT item.id, item.name AS title,
            (SELECT json_group_array(alias.name) FROM artist_aliases AS alias
              WHERE alias.artist_id = item.id) AS aliases
          FROM artists AS item WHERE ${scope.sees("artist", "item.id")} ORDER BY item.id`,
    )
    .toArray()
    .map(({ aliases, ...item }) => ({
      ...item,
      aliases: JSON.parse(aliases) as string[],
    }));
}

/** The other albums or artists, those with the likest names first. */
export function similarCollections(
  scope: LibraryScope,
  { kind, id, limit }: SimilarCollectionsRequest,
): {
  total: number;
  collections: {
    id: string;
    title: string;
  }[];
} {
  const all = namesOf(scope, kind);
  const subject = all.find((item) => item.id === id);
  const others = all.filter((item) => item !== subject);
  return {
    total: others.length,
    collections: (subject ? sortByNameSimilarity(subject, others) : [])
      .slice(0, limit)
      .map((item) => ({
        id: item.id,
        title: item.title,
      })),
  };
}

/** The same, with the playlists that tracks are in. */
export function entitiesAround(scope: LibraryScope, ids: readonly string[]): PublicLibraryEntity[] {
  const playlistIds = scope
    .rows<{ id: string }>(
      `SELECT DISTINCT entry.playlist_id AS id FROM playlist_entries AS entry
      WHERE entry.track_id IN (SELECT value FROM json_each(?3))
        AND ${scope.sees("playlist", "entry.playlist_id")}`,
      JSON.stringify([...scope.visible("track", ids)]),
    )
    .toArray()
    .map(({ id }) => id);
  return entitiesWithNames(scope, [...new Set([...ids, ...playlistIds])]);
}

/** The tracks of a context that queues refer to instead of listing, as `referencedContextTrackIds`. */
export function contextTrackIds(
  scope: LibraryScope,
  ...[context, startedAt]: Parameters<ContextResolver>
): TrackId[] {
  if (context.kind !== "library" && (context.kind !== "artist" || context.id === null)) {
    return [];
  }
  const played =
    context.kind === "library"
      ? "TRUE"
      : `track.id IN (
          SELECT track_id FROM track_credits WHERE artist_id = ?4 AND role IN (${PERFORMING})
          UNION ALL
          SELECT made.id FROM album_credits AS credit
          JOIN tracks AS made ON made.album_id = credit.album_id
          WHERE credit.artist_id = ?4 AND credit.role = 'primary'
        )`;
  return scope
    .rows<{ id: TrackId }>(
      `SELECT track.id FROM tracks AS track
      WHERE ${played} AND ${scope.seesTrack("track")}
        -- To the millisecond, which the fraction of a second is not.
        AND COALESCE(ROUND(unixepoch(track.created_at, 'subsec') * 1000), 0) <= ?3
      ORDER BY ${LISTED_TRACKS}`,
      Date.parse(startedAt),
      ...(context.kind === "artist" ? [context.id!] : []),
    )
    .toArray()
    .map(({ id }) => id);
}

export function playerLibrary(scope: LibraryScope): PlayerLibrary {
  // The tracks of a resolved context need no second look.
  const resolved = new Set<string>();
  return {
    resolve(context, startedAt) {
      const ids = contextTrackIds(scope, context, startedAt);
      for (const id of ids) {
        resolved.add(id);
      }
      return ids;
    },
    tracks(ids) {
      const others = [...new Set(ids.filter((id) => !resolved.has(id)))];
      return others.length === 0
        ? resolved
        : new Set([...resolved, ...scope.visible("track", others)]);
    },
  };
}
