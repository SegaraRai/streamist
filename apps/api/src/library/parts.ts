import type { SimilarCollectionsRequest } from "@streamist/core/api";
import {
  PERFORMING_CREDIT_ROLES,
  artistNameKey,
  sortAlbums,
  type AlbumOrder,
  type PublicLibraryEntity,
  type ReleaseDate,
} from "@streamist/core/library";
import {
  LIST_KINDS,
  PART_COLLECTION_TRACKS,
  PART_LIST_LENGTH,
  listOrderOf,
  shuffledBySeed,
  type KindCounts,
  type LibraryListRequest,
  type LibraryPart,
  type LibraryStretch,
  type LibraryView,
  type LibraryViewOptions,
  type ListKind,
  type ListOrder,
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
import getLastTrackCreation from "./queries/related-entities/get-last-track-creation.sql";
import listAlbumsOfTracks from "./queries/related-entities/list-albums-of-tracks.sql";
import listNamedByAlbums from "./queries/related-entities/list-named-by-albums.sql";
import listNamedByTracks from "./queries/related-entities/list-named-by-tracks.sql";
import countAlbumTracks from "./queries/seen/count-album-tracks.sql";
import countArtistAlbums from "./queries/seen/count-artist-albums.sql";
import countArtistCredits from "./queries/seen/count-artist-credits.sql";
import countPlaylistTracks from "./queries/seen/count-playlist-tracks.sql";
import listAlbumTitles from "./queries/seen/list-album-titles.sql";
import listAlbumTracks from "./queries/seen/list-album-tracks.sql";
import listAlbumsBefore from "./queries/seen/list-albums-before.sql";
import listAlbumsToSort from "./queries/seen/list-albums-to-sort.sql";
import listAlbums from "./queries/seen/list-albums.sql";
import listArtistAlbums from "./queries/seen/list-artist-albums.sql";
import listArtistContext from "./queries/seen/list-artist-context.sql";
import listArtistNames from "./queries/seen/list-artist-names.sql";
import listArtistTracks from "./queries/seen/list-artist-tracks.sql";
import listArtists from "./queries/seen/list-artists.sql";
import listLastChanged from "./queries/seen/list-last-changed.sql";
import listLibraryContext from "./queries/seen/list-library-context.sql";
import listPlaylistTracks from "./queries/seen/list-playlist-tracks.sql";
import listPlaylistsOfTracks from "./queries/seen/list-playlists-of-tracks.sql";
import listPlaylists from "./queries/seen/list-playlists.sql";
import listTagsWithUsage from "./queries/seen/list-tags-with-usage.sql";
import listTracks from "./queries/seen/list-tracks.sql";
import { withVisibleEntries, type LibraryScope, type ScopedType } from "./scope.ts";
import { searchLibraryTexts, searchPage } from "./search.ts";
import { refreshTexts } from "./texts.ts";

const PERFORMING_ROLES_JSON = JSON.stringify([...PERFORMING_CREDIT_ROLES]);

const COLLECTION = "collection:";

/** Lists tags visible to the profile with direct album and track counts for each tag. */
export function tagsWithUsage(scope: LibraryScope): {
  id: string;
  name: string;
  albums: number;
  tracks: number;
}[] {
  return listTagsWithUsage.runSync(scope.lib.sql, {
    profileId: scope.profile.id,
  });
}

const rowIds = (rows: readonly { id: string }[]): string[] => rows.map(({ id }) => id);

/**
 * Builds a page's library slice, matching `selectLibraryPart` for an in-memory library. Dedicated
 * queries load only the required records regardless of library size.
 */
export class PartReader {
  readonly scope: LibraryScope;
  readonly ids = new Set<string>();
  readonly trackCounts: Record<string, number> = {};
  tagUsage: LibraryPart["tagUsage"];
  search: LibraryPart["search"];
  lists: LibraryPart["lists"];
  imageOwnerId: string | null = null;

  constructor(scope: LibraryScope) {
    this.scope = scope;
  }

  #add(ids: readonly string[]): void {
    for (const id of ids) {
      this.ids.add(id);
    }
  }

  /** Adds albums or tracks along with their referenced artists and tags. */
  #addNamed(owner: "album" | "track", ids: readonly string[]): void {
    this.#add(ids);
    const query = owner === "album" ? listNamedByAlbums : listNamedByTracks;
    this.#add(
      rowIds(
        query.runSync(this.scope.lib.sql, {
          idsJson: JSON.stringify(ids),
        }),
      ),
    );
  }

  addAlbums(ids: readonly string[]): void {
    this.#addNamed("album", ids);
    this.countAlbumTracks(ids);
  }

  /** Adds tracks and their albums, returning the album IDs. */
  addTracks(ids: readonly string[]): string[] {
    this.#addNamed("track", ids);
    const albumIds = rowIds(
      listAlbumsOfTracks.runSync(this.scope.lib.sql, {
        idsJson: JSON.stringify(ids),
      }),
    );
    this.#addNamed("album", albumIds);
    return albumIds;
  }

  countAlbumTracks(ids: readonly string[]): void {
    for (const { id, count } of countAlbumTracks.runSync(this.scope.lib.sql, {
      profileId: this.scope.profile.id,
      idsJson: JSON.stringify(ids),
    })) {
      this.trackCounts[id] = count;
    }
  }

  addArtists(ids: readonly string[]): void {
    this.#add(ids);
  }

  addPlaylists(ids: readonly string[]): void {
    this.#add(ids);
    for (const { id, count } of countPlaylistTracks.runSync(this.scope.lib.sql, {
      profileId: this.scope.profile.id,
      idsJson: JSON.stringify(ids),
    })) {
      this.trackCounts[id] = count;
    }
  }

  firstAlbums(limit: number, offset = 0): string[] {
    return rowIds(
      listAlbums.runSync(this.scope.lib.sql, {
        profileId: this.scope.profile.id,
        limit,
        offset,
      }),
    );
  }

  /** Albums added before a time, newest first. */
  albumsBefore(before: string, offset: number): string[] {
    return rowIds(
      listAlbumsBefore.runSync(this.scope.lib.sql, {
        profileId: this.scope.profile.id,
        before,
        offset,
      }),
    );
  }

  /** Albums by title, artist, or release date. */
  albumsInOrder(by: AlbumOrder, reversed: boolean, limit: number, offset = 0): string[] {
    const albums = listAlbumsToSort.runSync(this.scope.lib.sql, {
      profileId: this.scope.profile.id,
    });
    return sortAlbums(
      albums.map((row) => ({
        id: row.id,
        title: row.title,
        sortTitle: row.sort_title,
        artist: row.artist ?? "",
        releaseDate:
          row.release_date === null
            ? null
            : ({
                value: row.release_date,
                precision: row.release_precision,
              } as ReleaseDate),
        createdAt: row.created_at,
      })),
      by,
      reversed,
    )
      .slice(offset, offset + limit)
      .map(({ id }) => id);
  }

  /** The items of a kind in `order`, or in its default order if it does not have that one. */
  listed(kind: ListKind, order: ListOrder | undefined, limit: number, offset = 0): string[] {
    const { by, reversed } = listOrderOf(kind, order);
    if (by !== "default" && by !== "recent") {
      return this.albumsInOrder(by, reversed, limit, offset);
    }
    const read = (most: number, from: number) =>
      by === "recent"
        ? this.lastChanged(kind, most, from)
        : kind === "album"
          ? this.firstAlbums(most, from)
          : kind === "track"
            ? this.firstTracks(most, from)
            : this.firstNamed(kind, most, from);
    if (!reversed) {
      return read(limit, offset);
    }
    // Read from the end of the list, and turn that around.
    const end = Math.max(0, this.scope.count(kind) - offset);
    const start = Math.max(0, end - limit);
    return read(end - start, start).toReversed();
  }

  firstTracks(limit: number, offset = 0): string[] {
    return rowIds(
      listTracks.runSync(this.scope.lib.sql, {
        profileId: this.scope.profile.id,
        limit,
        offset,
      }),
    );
  }

  lastChanged(kind: ListKind, limit: number, offset = 0): string[] {
    return rowIds(
      listLastChanged.runSync(this.scope.lib.sql, {
        profileId: this.scope.profile.id,
        type: kind,
        limit,
        offset,
      }),
    );
  }

  /** Artists or playlists, by name. */
  firstNamed(type: "artist" | "playlist", limit: number, offset = 0): string[] {
    refreshTexts(this.scope.lib);
    const query = type === "artist" ? listArtists : listPlaylists;
    return rowIds(
      query.runSync(this.scope.lib.sql, {
        profileId: this.scope.profile.id,
        limit,
        offset,
      }),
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
    // Highest-ranked matches first; albums, artists, and playlists share the result budget in that order.
    const byKind = {
      album: [],
      artist: [],
      playlist: [],
    } as Record<string, string[]>;
    const collections: string[] = [];
    const tracks: string[] = [];
    if (found) {
      for (const rank of MATCH_RANKS) {
        for (const kind of ["album", "artist", "playlist"] as const) {
          const ids = found[kind].ids[rank].slice(0, PART_LIST_LENGTH - collections.length);
          byKind[kind]!.push(...ids);
          collections.push(...ids);
        }
        tracks.push(...found.track.ids[rank].slice(0, PART_LIST_LENGTH - tracks.length));
      }
    }
    this.addTracks(tracks);
    this.addAlbums(byKind.album!);
    this.addArtists(byKind.artist!);
    this.addPlaylists(byKind.playlist!);
    this.lists = [
      {
        kinds: ["album", "artist", "playlist"],
        ids: collections,
      },
      {
        kinds: ["track"],
        ids: tracks,
      },
    ];
  }

  /** Returns the ordered tracks displayed on an album, artist, or playlist page. */
  collectionTracks(
    type: "album" | "artist" | "playlist",
    id: string,
    limit: number,
    offset = 0,
  ): string[] {
    const query = {
      album: listAlbumTracks,
      artist: listArtistTracks,
      playlist: listPlaylistTracks,
    }[type];
    return rowIds(
      query.runSync(this.scope.lib.sql, {
        profileId: this.scope.profile.id,
        id,
        limit,
        offset,
      }),
    );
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
      const albumIds = rowIds(
        listArtistAlbums.runSync(this.scope.lib.sql, {
          profileId: this.scope.profile.id,
          artistId: id,
        }),
      );
      this.#addNamed("album", albumIds);
      const shown = this.addTracks(tracks);
      this.countAlbumTracks([...new Set([...albumIds, ...shown])]);
    }
  }

  addView(view: LibraryView, { recent = [], query = "", order }: LibraryViewOptions): void {
    switch (view) {
      case "home": {
        this.addAlbums(this.firstAlbums(16));
        this.addTracks(this.firstTracks(5));
        const visible = this.scope.visible("track", recent);
        this.addTracks(recent.filter((id) => visible.has(id)).slice(0, 5));
        break;
      }
      case "albums": {
        const ids = this.listed("album", order, PART_LIST_LENGTH);
        this.addAlbums(ids);
        this.lists = [
          {
            kinds: ["album"],
            ...(order && { order }),
            ids,
          },
        ];
        break;
      }
      case "artists": {
        const ids = this.firstNamed("artist", PART_LIST_LENGTH);
        this.addArtists(ids);
        this.lists = [
          {
            kinds: ["artist"],
            ids,
          },
        ];
        break;
      }
      case "playlists": {
        const ids = this.listed("playlist", order, PART_LIST_LENGTH);
        this.addPlaylists(ids);
        this.lists = [
          {
            kinds: ["playlist"],
            ...(order && { order }),
            ids,
          },
        ];
        break;
      }
      case "tracks": {
        const ids = this.firstTracks(PART_LIST_LENGTH);
        this.addTracks(ids);
        this.lists = [
          {
            kinds: ["track"],
            ids,
          },
        ];
        break;
      }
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
      tag: count("tag"),
    };
  }

  /** Populates track and album counts for included entities (including non-primary credits for artists). */
  collectionCounts(): Pick<LibraryPart, "trackCounts" | "creditedTrackCounts" | "albumCounts"> {
    const artists = countArtistAlbums.runSync(this.scope.lib.sql, {
      profileId: this.scope.profile.id,
      idsJson: JSON.stringify([...this.ids]),
    });
    const tracks = this.scope.lib.artistCounts.read(
      this.scope,
      artists.map(({ id }) => id),
    );
    return {
      trackCounts: {
        ...this.trackCounts,
        ...Object.fromEntries([...tracks].map(([id, { performed }]) => [id, performed])),
      },
      creditedTrackCounts: Object.fromEntries(
        [...tracks].map(([id, { credited }]) => [id, credited]),
      ),
      albumCounts: Object.fromEntries(artists.map(({ id, count }) => [id, count])),
    };
  }

  part(view: LibraryView): LibraryPart {
    const { tagUsage, search, lists } = this;
    return {
      view,
      counts: this.counts(),
      ...this.collectionCounts(),
      ...(tagUsage && { tagUsage }),
      ...(search && { search }),
      ...(lists && { lists }),
    };
  }

  entities(): PublicLibraryEntity[] {
    if (this.ids.size === 0) {
      return [];
    }
    const entities = publicLibraryEntities(this.scope.lib, {
      ids: this.ids,
      imageOwnerId: this.imageOwnerId,
      // List views only need playlist lengths; loading all entries across playlists may exceed memory limits.
      entriesOf: this.imageOwnerId ?? "",
    });
    withVisibleEntries(this.scope, entities);
    return entities;
  }
}

/** Returns the profile-scoped library slice for `view`. */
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
  if (type === "artist") {
    return scope.lib.artistCounts.read(scope, [id]).get(id)!.credited;
  }
  const reader = new PartReader(scope);
  if (type === "album") {
    reader.countAlbumTracks([id]);
  } else {
    reader.addPlaylists([id]);
  }
  return reader.trackCounts[id] ?? 0;
}

/** Returns a paginated slice of a profile-scoped list, matching `stretchOfLibrary`. */
export function libraryStretch(
  scope: LibraryScope,
  {
    kinds,
    q,
    in: collectionId,
    order,
    seed,
    before,
    skipNewest = 0,
    offset,
    limit,
  }: LibraryListRequest,
): {
  entities: PublicLibraryEntity[];
  stretch: LibraryStretch;
} {
  const reader = new PartReader(scope);
  let counts: KindCounts;
  let total: number | undefined;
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
    const { tag: _tag, ...kindCounts } = reader.counts();
    counts = kindCounts;
    total = 0;
    for (const kind of kinds) {
      const shuffled =
        seed === undefined
          ? null
          : shuffledBySeed(
              kind === "album" && before !== undefined
                ? reader.albumsBefore(before, skipNewest)
                : reader.listed(kind, undefined, counts[kind]),
              seed,
            );
      const length = shuffled?.length ?? counts[kind];
      const skipped = Math.max(0, offset - total);
      const room = limit - items.length;
      if (room > 0 && skipped < length) {
        const ids =
          shuffled?.slice(skipped, skipped + room) ?? reader.listed(kind, order, room, skipped);
        items.push(
          ...ids.map((id) => ({
            id,
            kind,
          })),
        );
      }
      total += length;
    }
  } else {
    // Include total counts for each entity type.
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
  reader.addArtists(idsOf("artist"));
  reader.addPlaylists(idsOf("playlist"));
  return {
    entities: reader.entities(),
    stretch: {
      total: total ?? kinds.reduce((sum, kind) => sum + counts[kind], 0),
      counts,
      ids: items.map(({ id }) => id),
      ...reader.collectionCounts(),
    },
  };
}

/** Returns these entities along with track albums and all referenced artists and tags. */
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

/** Resolves the track IDs for a playback target, matching `trackIdsOfLibrary`. */
export function trackIds(
  scope: LibraryScope,
  request: TrackIdsRequest,
): { startedAt: string; ids: string[] } {
  const { created_at: latest } = getLastTrackCreation.runSync(scope.lib.sql);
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

/** Lists artists matching any of the given names or aliases. */
export function artistsNamed(scope: LibraryScope, names: readonly string[]) {
  const wanted = new Set(names.map(artistNameKey));
  return namesOf(scope, "artist")
    .filter(({ title, aliases }) =>
      [title, ...aliases].some((name) => wanted.has(artistNameKey(name))),
    )
    .map((artist) => ({
      ...artist,
      credits: countArtistCredits.runSync(scope.lib.sql, {
        profileId: scope.profile.id,
        artistId: artist.id,
      }).count,
    }));
}

/** The names of all albums or artists. */
function namesOf(
  scope: LibraryScope,
  kind: "album" | "artist",
): { id: string; title: string; aliases: string[] }[] {
  const { sql } = scope.lib;
  const params = {
    profileId: scope.profile.id,
  };
  return kind === "album"
    ? listAlbumTitles.runSync(sql, params).map((row) => ({
        ...row,
        aliases: [],
      }))
    : listArtistNames.runSync(sql, params).map(({ aliases_json: aliases, ...row }) => ({
        ...row,
        aliases,
      }));
}

/** Lists other albums or artists ordered by name similarity. */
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
  const playlistIds = rowIds(
    listPlaylistsOfTracks.runSync(scope.lib.sql, {
      profileId: scope.profile.id,
      idsJson: JSON.stringify([...scope.visible("track", ids)]),
    }),
  );
  return entitiesWithNames(scope, [...new Set([...ids, ...playlistIds])]);
}

/** The tracks of a context that queues refer to instead of listing, as `referencedContextTrackIds`. */
export function contextTrackIds(
  scope: LibraryScope,
  ...[context, startedAt]: Parameters<ContextResolver>
): TrackId[] {
  const { sql } = scope.lib;
  const params = {
    profileId: scope.profile.id,
    startedAt: Date.parse(startedAt),
  };
  if (context.kind === "library") {
    return rowIds(listLibraryContext.runSync(sql, params)) as TrackId[];
  }
  if (context.kind === "artist" && context.id !== null) {
    return rowIds(
      listArtistContext.runSync(sql, {
        ...params,
        artistId: context.id,
        performingRolesJson: PERFORMING_ROLES_JSON,
      }),
    ) as TrackId[];
  }
  return [];
}

export function playerLibrary(scope: LibraryScope): PlayerLibrary {
  // Tracks from an already-resolved context do not need a second visibility check.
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
