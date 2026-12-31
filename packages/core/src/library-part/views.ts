import {
  compareAlbums,
  compareArtists,
  comparePlaylists,
  sortAlbums,
  type AlbumOrder,
} from "../library/collection-order.ts";
import type { PublicLibraryEntity } from "../library/public-library.ts";
import { compareLibraryTracks } from "../library/track-order.ts";
import { compareIds } from "../ordering.ts";
import { MATCH_RANKS, type MatchRank } from "../search/index.ts";
import { first } from "./first.ts";
import {
  isPrimaryCredit,
  libraryIndexOf,
  type Credited,
  type LibraryIndex,
} from "./library-index.ts";
import { listOrderOf, type ListOrder } from "./list-order.ts";
import {
  PART_COLLECTION_TRACKS,
  PART_LIST_LENGTH,
  type LibraryListRequest,
  type LibraryPart,
  type LibraryStretch,
  type LibraryView,
  type LibraryViewOptions,
  type ListKind,
  type PageView,
} from "./schema.ts";
import { searchIndex, type Found } from "./search.ts";
import { PartSelection, type LibrarySelection } from "./selection.ts";
import { shuffledBySeed } from "./shuffle.ts";

const COLLECTION_PREFIX = "collection:";

const COMPARED = {
  album: compareAlbums,
  artist: compareArtists,
  playlist: comparePlaylists,
  track: compareLibraryTracks,
} as const;

const KIND_ITEMS = {
  album: "albums",
  artist: "artists",
  playlist: "playlists",
  track: "tracks",
} as const;

type KindItem = {
  [Kind in ListKind]: LibraryIndex[(typeof KIND_ITEMS)[Kind]][number];
};

interface Updated {
  id: string;
  updatedAt?: string;
}

const compareLastUpdate = (left: Updated, right: Updated) =>
  compareIds(right.updatedAt ?? "", left.updatedAt ?? "") || compareIds(right.id, left.id);

function albumsInOrder(
  { albums, artists }: LibraryIndex,
  by: AlbumOrder,
  reversed: boolean,
): LibraryIndex["albums"][number][] {
  const names = new Map(artists.map(({ id, name, sortName }) => [id, sortName ?? name]));
  return sortAlbums(
    albums.map((album) => ({
      ...album,
      artist: names.get(album.credits.find(isPrimaryCredit)?.artistId ?? "") ?? "",
      album,
    })),
    by,
    reversed,
  ).map(({ album }) => album);
}

/** Lists all items of `kind` in `order`, or in the default order of the kind. */
export function itemsInOrder<Kind extends ListKind>(
  library: LibraryIndex,
  kind: Kind,
  order?: ListOrder,
): readonly KindItem[Kind][] {
  const { by, reversed } = listOrderOf(kind, order);
  if (by !== "default" && by !== "recent") {
    return albumsInOrder(library, by, reversed) as unknown as KindItem[Kind][];
  }
  const compare = by === "recent" ? compareLastUpdate : COMPARED[kind];
  const sorted = (library[KIND_ITEMS[kind]] as readonly KindItem[Kind][]).toSorted(
    compare as (left: unknown, right: unknown) => number,
  );
  return reversed ? sorted.toReversed() : sorted;
}

/** How to pick items at random; see `LibraryListRequest`. */
export type Shuffle = Pick<LibraryListRequest, "before" | "skipNewest"> & { seed: string };

/** Returns the IDs of the items of `kind` that `shuffle` does not leave out, in its order. */
export function shuffledItems(
  library: LibraryIndex,
  kind: ListKind,
  { seed, before, skipNewest = 0 }: Shuffle,
): string[] {
  const items: readonly { id: string }[] =
    kind === "album" && before !== undefined
      ? library.albums
          .filter(({ createdAt }) => createdAt < before)
          .toSorted(compareAlbums)
          .slice(skipNewest)
      : library[KIND_ITEMS[kind]];
  return shuffledBySeed(
    items.map(({ id }) => id),
    seed,
  );
}

/** Selects recent albums, initial tracks, and recently played tracks for the `home` view. */
function selectHome(part: PartSelection, { recent = [] }: LibraryViewOptions): void {
  const { albums, tracks } = part.library;
  part.addAlbums(first(albums, 16, compareAlbums));
  part.addTracks(first(tracks, 5, compareLibraryTracks));
  const byId = new Map<string, LibraryIndex["tracks"][number]>(
    tracks.map((track) => [track.id, track]),
  );
  part.addTracks(recent.flatMap((id) => byId.get(id) ?? []).slice(0, 5));
}

/** Selects all tags and computes direct album and track usage counts. */
function selectTags(part: PartSelection): void {
  const { library } = part;
  const usage: NonNullable<LibraryPart["tagUsage"]> = {};
  for (const { id } of library.tags) {
    part.ids.add(id);
    usage[id] = {
      albums: 0,
      tracks: 0,
    };
  }
  for (const kind of ["albums", "tracks"] as const) {
    for (const tagId of library[kind].flatMap(({ tagIds }) => tagIds)) {
      if (tagId in usage) {
        usage[tagId]![kind] += 1;
      }
    }
  }
  part.tagUsage = usage;
}

const listed = (kinds: ListKind[], items: readonly { id: string }[], order?: ListOrder) => ({
  kinds,
  ...(order && { order }),
  ids: items.map(({ id }) => id),
});

function selectSearch(part: PartSelection, { query = "" }: LibraryViewOptions): void {
  const found = searchIndex(part.library, query);
  part.search = {
    query,
    counts: {
      album: found?.albums.length ?? 0,
      artist: found?.artists.length ?? 0,
      playlist: found?.playlists.length ?? 0,
      track: found?.tracks.length ?? 0,
    },
  };
  const tracks: LibraryIndex["tracks"][number][] = [];
  const albums: LibraryIndex["albums"][number][] = [];
  const artists: LibraryIndex["artists"][number][] = [];
  const playlists: LibraryIndex["playlists"][number][] = [];
  /** The last three together, in the order in which they are listed. */
  const collections: { id: string }[] = [];
  // Fill results from best rank to worst; albums, artists, and playlists share one budget in that order.
  for (const rank of found ? MATCH_RANKS : []) {
    /** Takes up to `room` items matching the current `rank`, sorted by `compare`. */
    const best = <T>(
      room: number,
      items: readonly Found<T>[] | undefined,
      compare: (left: T, right: T) => number,
    ) => {
      const ranked = (items ?? []).filter((candidate) => candidate.rank === rank);
      return first(
        ranked.map(({ item }) => item),
        room,
        compare,
      );
    };
    const collect = <T extends { id: string }>(
      kind: T[],
      items: readonly Found<T>[] | undefined,
      compare: (left: T, right: T) => number,
    ) => {
      const taken = best(PART_LIST_LENGTH - collections.length, items, compare);
      kind.push(...taken);
      collections.push(...taken);
    };
    collect(albums, found?.albums, compareAlbums);
    collect(artists, found?.artists, compareArtists);
    collect(playlists, found?.playlists, comparePlaylists);
    tracks.push(...best(PART_LIST_LENGTH - tracks.length, found?.tracks, compareLibraryTracks));
  }
  part.addTracks(tracks);
  part.addAlbums(albums);
  part.addArtists(artists);
  part.addPlaylists(playlists);
  part.lists = [listed(["album", "artist", "playlist"], collections), listed(["track"], tracks)];
}

/** Registry of selector functions for each `PageView`. */
const pageViews: Record<PageView, (part: PartSelection, options: LibraryViewOptions) => void> = {
  home: selectHome,
  albums: (part, { order }) => {
    const albums = itemsInOrder(part.library, "album", order).slice(0, PART_LIST_LENGTH);
    part.addAlbums(albums);
    part.lists = [listed(["album"], albums, order)];
  },
  artists: (part) => {
    const artists = first(part.library.artists, PART_LIST_LENGTH, compareArtists);
    part.addArtists(artists);
    part.lists = [listed(["artist"], artists)];
  },
  playlists: (part, { order }) => {
    const playlists = itemsInOrder(part.library, "playlist", order).slice(0, PART_LIST_LENGTH);
    part.addPlaylists(playlists);
    part.lists = [listed(["playlist"], playlists, order)];
  },
  tracks: (part) => {
    const tracks = first(part.library.tracks, PART_LIST_LENGTH, compareLibraryTracks);
    part.addTracks(tracks);
    part.lists = [listed(["track"], tracks)];
  },
  settings: selectTags,
  search: selectSearch,
  // Player tracks are delivered separately via `player` in bootstrap.
  "now-playing": () => {},
  none: () => {},
};

/** Returns all tracks for an album, artist, or playlist in its default display order. */
function collectionTracks(library: LibraryIndex, id: string): LibraryIndex["tracks"][number][] {
  const playlist = library.playlists.find((candidate) => candidate.id === id);
  if (playlist) {
    const byId = new Map(library.tracks.map((track) => [track.id, track]));
    return playlist.entries.flatMap(({ trackId }) => byId.get(trackId) ?? []);
  }
  const credits = (credited: Credited) => credited.credits.some(({ artistId }) => artistId === id);
  const albumIds = new Set([id, ...library.albums.filter(credits).map((album) => album.id)]);
  return library.tracks
    .filter((track) => albumIds.has(track.albumId) || credits(track))
    .toSorted(compareLibraryTracks);
}

function selectAlbum(part: PartSelection, album: LibraryIndex["albums"][number]): void {
  const tracks = collectionTracks(part.library, album.id);
  part.add(album);
  part.addTracks(tracks.slice(0, PART_COLLECTION_TRACKS));
  part.trackCounts[album.id] = tracks.length;
}

function selectPlaylist(part: PartSelection, playlist: LibraryIndex["playlists"][number]): void {
  const tracks = collectionTracks(part.library, playlist.id);
  part.ids.add(playlist.id);
  part.addTracks(tracks.slice(0, PART_COLLECTION_TRACKS));
  part.trackCounts[playlist.id] = tracks.length;
}

/** Selects albums and tracks crediting an artist in any role, plus tracks on those albums. */
function selectArtist(part: PartSelection, { id }: LibraryIndex["artists"][number]): void {
  const albums = part.library.albums.filter(({ credits }) =>
    credits.some(({ artistId }) => artistId === id),
  );
  const albumIds = new Set(albums.map((album) => album.id));
  const tracks = collectionTracks(part.library, id);
  const shown = tracks.slice(0, PART_COLLECTION_TRACKS);
  part.ids.add(id);
  albums.forEach((album) => {
    part.add(album);
  });
  part.addTracks(shown);
  part.countAlbumTracks(new Set([...albumIds, ...shown.map(({ albumId }) => albumId)]));
}

function selectCollection(part: PartSelection, id: string): void {
  const { library } = part;
  const album = part.album(id);
  const playlist = library.playlists.find((candidate) => candidate.id === id);
  const artist = library.artists.find((candidate) => candidate.id === id);
  if (album) {
    selectAlbum(part, album);
  } else if (playlist) {
    selectPlaylist(part, playlist);
  } else if (artist) {
    selectArtist(part, artist);
  } else {
    return;
  }
  part.imageOwnerId = id;
}

const isPageView = (view: LibraryView): view is PageView => Object.hasOwn(pageViews, view);

/** Computes the partial library metadata and entity selection for `view`. */
export function selectLibraryPart(
  library: LibraryIndex,
  view: LibraryView,
  options: LibraryViewOptions = {},
): {
  part: LibraryPart;
  selection: LibrarySelection;
} {
  const part = new PartSelection(library);
  if (isPageView(view)) {
    pageViews[view](part, options);
  } else {
    selectCollection(part, view.slice(COLLECTION_PREFIX.length));
  }
  return part.finish(view);
}

/** Strips playlist entries from all playlists except the one currently being viewed. */
function asListed(
  entities: readonly PublicLibraryEntity[],
  shownId: string | null = null,
): PublicLibraryEntity[] {
  return entities.map((entity) =>
    entity.entityType === "playlist" && entity.id !== shownId
      ? {
          ...entity,
          entries: [],
        }
      : entity,
  );
}

/** Filters a profile-scoped entity list down to the subset required by `view`. */
export function partOfLibrary(
  entities: readonly PublicLibraryEntity[],
  view: LibraryView,
  options?: LibraryViewOptions,
): { entities: PublicLibraryEntity[]; part: LibraryPart } {
  const { part, selection } = selectLibraryPart(libraryIndexOf(entities), view, options);
  return {
    entities: asListed(
      entities.filter((entity) =>
        entity.entityType === "image"
          ? entity.owner.id === selection.imageOwnerId
          : entity.entityType === "attachment"
            ? entity.albumId === selection.imageOwnerId
            : selection.ids.has(entity.id),
      ),
      selection.imageOwnerId,
    ),
    part,
  };
}

/** Returns a paginated slice of a list from an in-memory library. */
export function stretchOfLibrary(
  entities: readonly PublicLibraryEntity[],
  {
    kinds,
    q,
    in: collectionId,
    order,
    seed,
    before,
    skipNewest,
    offset,
    limit,
  }: LibraryListRequest,
): { entities: PublicLibraryEntity[]; stretch: LibraryStretch } {
  const library = libraryIndexOf(entities);
  const found = q === undefined ? null : searchIndex(library, q);
  /** Returns entity IDs of a given kind (optionally filtered by match rank) in list order. */
  const idsOf = (kind: ListKind, rank?: MatchRank): string[] => {
    const name = KIND_ITEMS[kind];
    const items: readonly { id: string }[] =
      rank === undefined
        ? library[name]
        : (found?.[name] ?? []).flatMap((match) => (match.rank === rank ? [match.item] : []));
    if (seed !== undefined && q === undefined) {
      return shuffledItems(library, kind, { seed, before, skipNewest });
    }
    if (order && q === undefined) {
      return itemsInOrder(library, kind, order).map(({ id }) => id);
    }
    return items
      .toSorted(COMPARED[kind] as (left: unknown, right: unknown) => number)
      .map(({ id }) => id);
  };
  const ids = collectionId
    ? collectionTracks(library, collectionId).map(({ id }) => id)
    : q === undefined
      ? kinds.flatMap((kind) => idsOf(kind))
      : MATCH_RANKS.flatMap((rank) => kinds.flatMap((kind) => idsOf(kind, rank)));
  const shown = ids.slice(offset, offset + limit);
  const part = new PartSelection(library);
  const wanted = new Set(shown);
  part.addTracks(library.tracks.filter(({ id }) => wanted.has(id)));
  part.addAlbums(library.albums.filter(({ id }) => wanted.has(id)));
  part.addArtists(library.artists.filter(({ id }) => wanted.has(id)));
  part.addPlaylists(library.playlists.filter(({ id }) => wanted.has(id)));
  const count = (kind: ListKind) =>
    collectionId
      ? kind === "track"
        ? ids.length
        : 0
      : q === undefined
        ? library[KIND_ITEMS[kind]].length
        : (found?.[KIND_ITEMS[kind]].length ?? 0);
  return {
    entities: asListed(entities.filter(({ id }) => part.ids.has(id))),
    stretch: {
      total: ids.length,
      counts: {
        album: count("album"),
        artist: count("artist"),
        playlist: count("playlist"),
        track: count("track"),
      },
      ids: shown,
      ...part.collectionCounts(),
    },
  };
}
