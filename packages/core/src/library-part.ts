import { z } from "zod";

import { isPerformingCredit, type CreditRole } from "./credits.ts";
import { tagNameKey, type ReleaseDate } from "./entities.ts";
import {
  collectionSearchText,
  libraryMatcher,
  trackSearchText,
  type SearchedCredit,
} from "./library-query.ts";
import { compareNames } from "./name-order.ts";
import { effectiveTrackTagIds } from "./profiles.ts";
import type { PublicLibraryEntity } from "./public-library.ts";
import { releaseYear } from "./release-date.ts";
import type { ContextTrack } from "./shared-queue.ts";

/**
 * Items of a list that a part holds, and that a grid draws before it knows its size: eight rows of
 * a large screen's twelve columns, and whole rows of two, three, four, six and eight.
 */
export const PART_LIST_LENGTH = 96;

/** Tracks of one collection that a part holds at most. */
export const PART_COLLECTION_TRACKS = 300;

/** The longest query that the server searches for a page it renders. */
export const PART_QUERY_LENGTH = 512;

/**
 * What a page shows of the library, for which the server reads no more than it renders:
 * `collection:<id>` is the page of an album, an artist or a playlist, `settings` lists the tags,
 * `search` answers a query, `now-playing` shows the player with the words of its track, and `none` is
 * a page that shows nothing of the library.
 */
export const LibraryViewSchema = z
  .string()
  .regex(
    /^(?:home|albums|artists|playlists|tracks|settings|search|now-playing|none|collection:[0-9A-Za-z-]{1,64})$/u,
  );

export type LibraryView = z.infer<typeof LibraryViewSchema>;

/** Says that a library answer holds only what one view shows. */
export const LibraryPartSchema = z.object({
  view: LibraryViewSchema,
  /** How much the whole library holds. */
  counts: z.object({
    album: z.int().nonnegative(),
    artist: z.int().nonnegative(),
    playlist: z.int().nonnegative(),
    track: z.int().nonnegative(),
  }),
  /** How many tracks each listed collection has, whose tracks the part may leave out. */
  trackCounts: z.record(z.string(), z.int().nonnegative()),
  /** How many albums and tracks carry each tag directly, where the view lists the tags. */
  tagUsage: z
    .record(
      z.string(),
      z.object({
        albums: z.int().nonnegative(),
        tracks: z.int().nonnegative(),
      }),
    )
    .optional(),
  /** What was searched, and how much of the whole library matches it. */
  search: z
    .object({
      query: z.string(),
      collections: z.int().nonnegative(),
      tracks: z.int().nonnegative(),
    })
    .optional(),
});

export type LibraryPart = z.infer<typeof LibraryPartSchema>;

/** What a view shows besides the library itself. */
export interface LibraryViewOptions {
  /** Tracks played last, newest first, which `home` offers to resume. */
  recent?: readonly string[] | undefined;
  /** What `search` looks for. */
  query?: string | undefined;
}

interface Credited {
  id: string;
  credits: readonly {
    artistId: string;
    role?: CreditRole | undefined;
    creditedAs?: string | null | undefined;
    leadingJoin?: string | null | undefined;
  }[];
  tagIds: readonly string[];
}

/** The fields of the library's entities that decide what a view shows. */
export interface LibraryIndex {
  albums: readonly (Credited & {
    title: string;
    createdAt: string;
    releaseDate?: ReleaseDate | null;
  })[];
  artists: readonly {
    id: string;
    name: string;
    sortName?: string | null;
    aliases?: readonly string[];
  }[];
  playlists: readonly {
    id: string;
    title: string;
    entries: readonly {
      trackId: string;
    }[];
  }[];
  tracks: readonly (Credited & {
    title: string;
    albumId: string;
    discNumber: number;
    trackNumber: number;
    createdAt?: string;
  })[];
  tags: readonly {
    id: string;
    name: string;
  }[];
}

/** IDs of the entities in a part, and the collection whose images belong to it. */
export interface LibrarySelection {
  ids: ReadonlySet<string>;
  imageOwnerId: string | null;
}

const compareIds = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** The order in which the app lists all tracks: by album, then as on it. */
export function compareTracks(
  left: LibraryIndex["tracks"][number],
  right: LibraryIndex["tracks"][number],
): number {
  return (
    compareIds(left.albumId, right.albumId) ||
    left.discNumber - right.discNumber ||
    left.trackNumber - right.trackNumber ||
    compareNames(left.title, right.title)
  );
}

// The orders of the lists of albums, artists and playlists, as the app shows them.

function compareAlbums(
  left: LibraryIndex["albums"][number],
  right: LibraryIndex["albums"][number],
): number {
  return compareIds(right.createdAt, left.createdAt) || compareIds(right.id, left.id);
}

function compareArtists(
  left: LibraryIndex["artists"][number],
  right: LibraryIndex["artists"][number],
): number {
  return (
    compareNames(left.sortName ?? left.name, right.sortName ?? right.name) ||
    compareIds(left.id, right.id)
  );
}

function comparePlaylists(
  left: LibraryIndex["playlists"][number],
  right: LibraryIndex["playlists"][number],
): number {
  return compareNames(left.title, right.title) || compareIds(left.id, right.id);
}

/** Everything in the library that a query matches, or null for a query that asks for nothing. */
function searchIndex(library: LibraryIndex, query: string) {
  const matches = libraryMatcher(query);
  if (!matches) {
    return null;
  }
  const artists = new Map(library.artists.map((artist) => [artist.id, artist]));
  const albums = new Map(library.albums.map((album) => [album.id, album]));
  const tagKeys = new Map(library.tags.map((tag) => [tag.id, tagNameKey(tag.name)]));
  const namesOf = (tagIds: readonly string[]) =>
    new Set(tagIds.flatMap((id) => tagKeys.get(id) ?? []));
  const withNames = (credits: Credited["credits"]): SearchedCredit[] =>
    credits.map((credit) => ({
      ...credit,
      role: credit.role ?? "primary",
      artistName: artists.get(credit.artistId)?.name ?? credit.artistId,
      aliases: artists.get(credit.artistId)?.aliases,
    }));
  return {
    albums: library.albums.filter((album) =>
      matches(
        () =>
          collectionSearchText({
            title: album.title,
            year: releaseYear(album.releaseDate),
            credits: withNames(album.credits),
          }),
        () => namesOf(album.tagIds),
      ),
    ),
    artists: library.artists.filter((artist) =>
      matches(() => collectionSearchText({ title: artist.name, aliases: artist.aliases })),
    ),
    playlists: library.playlists.filter((playlist) =>
      matches(() => collectionSearchText({ title: playlist.title })),
    ),
    tracks: library.tracks.filter((track) => {
      const album = albums.get(track.albumId);
      return matches(
        () =>
          trackSearchText({
            title: track.title,
            album: album?.title,
            credits: withNames(track.credits),
          }),
        () => namesOf(effectiveTrackTagIds(track, album)),
      );
    }),
  };
}

/** The first `count` items in order, without sorting the rest. */
function first<T>(items: readonly T[], count: number, compare: (left: T, right: T) => number): T[] {
  if (count <= 0) {
    return [];
  }
  const kept: T[] = [];
  for (const item of items) {
    if (kept.length === count && compare(item, kept.at(-1)!) >= 0) {
      continue;
    }
    const position = kept.findIndex((other) => compare(item, other) < 0);
    kept.splice(position < 0 ? kept.length : position, 0, item);
    if (kept.length > count) {
      kept.pop();
    }
  }
  return kept;
}

/** What an album or a track names, itself included. */
function named({ id, credits, tagIds }: Credited): string[] {
  return [id, ...credits.map(({ artistId }) => artistId), ...tagIds];
}

/** These tracks and everything that showing them takes. */
export function selectTracks(library: LibraryIndex, trackIds: Iterable<string>): Set<string> {
  const wanted = new Set(trackIds);
  const tracks = library.tracks.filter(({ id }) => wanted.has(id));
  const albumIds = new Set(tracks.map(({ albumId }) => albumId));
  const albums = library.albums.filter(({ id }) => albumIds.has(id));
  return new Set([...tracks, ...albums].flatMap(named));
}

/** The tracks as contexts made from the library, such as all tracks, are built from them. */
export function contextTracksOf(library: LibraryIndex): ContextTrack[] {
  const primaryArtistIds = new Map(
    library.albums.map((album) => [
      album.id,
      album.credits
        .filter((credit) => credit.role === undefined || credit.role === "primary")
        .map((credit) => credit.artistId),
    ]),
  );
  return library.tracks.map((track) => ({
    id: track.id,
    albumId: track.albumId,
    discNumber: track.discNumber,
    trackNumber: track.trackNumber,
    createdAt: track.createdAt,
    credits: track.credits.map(({ artistId, role }) => ({ artistId, role })),
    albumPrimaryArtistIds: primaryArtistIds.get(track.albumId),
  }));
}

/** The index of a library that is all in memory. */
export function libraryIndexOf(entities: readonly PublicLibraryEntity[]): LibraryIndex {
  return {
    albums: entities.filter((entity) => entity.entityType === "album"),
    artists: entities.filter((entity) => entity.entityType === "artist"),
    playlists: entities.filter((entity) => entity.entityType === "playlist"),
    tracks: entities.filter((entity) => entity.entityType === "track"),
    tags: entities.filter((entity) => entity.entityType === "tag"),
  };
}

/** Selects what `view` shows, with everything those entities name. */
export function selectLibraryPart(
  library: LibraryIndex,
  view: LibraryView,
  { recent = [], query = "" }: LibraryViewOptions = {},
): {
  part: LibraryPart;
  selection: LibrarySelection;
} {
  const ids = new Set<string>();
  const trackCounts: Record<string, number> = {};
  const add = (item: Credited) => {
    for (const id of named(item)) {
      ids.add(id);
    }
  };
  const albumsById = new Map(library.albums.map((album) => [album.id, album]));
  const addTracks = (tracks: readonly LibraryIndex["tracks"][number][]) => {
    for (const track of tracks) {
      add(track);
      const album = albumsById.get(track.albumId);
      if (album) {
        add(album);
      }
    }
  };
  const countAlbumTracks = (albums: readonly { id: string }[]) => {
    for (const { id } of albums) {
      trackCounts[id] = 0;
    }
    for (const { albumId } of library.tracks) {
      if (albumId in trackCounts) {
        trackCounts[albumId]! += 1;
      }
    }
  };
  const addArtists = (artists: readonly { id: string }[]) => {
    for (const { id } of artists) {
      ids.add(id);
      trackCounts[id] = 0;
    }
    const albumPrimaryArtistIds = new Map(
      library.albums.map((album) => [
        album.id,
        album.credits
          .filter((credit) => credit.role === undefined || credit.role === "primary")
          .map((credit) => credit.artistId),
      ]),
    );
    for (const { albumId, credits } of library.tracks) {
      const artistIds = new Set([
        ...(albumPrimaryArtistIds.get(albumId) ?? []),
        ...credits
          .filter(
            (credit) => credit.role === undefined || isPerformingCredit({ role: credit.role }),
          )
          .map((credit) => credit.artistId),
      ]);
      for (const artistId of artistIds) {
        if (artistId in trackCounts) {
          trackCounts[artistId]! += 1;
        }
      }
    }
  };
  const addPlaylists = (playlists: LibraryIndex["playlists"]) => {
    for (const { id, entries } of playlists) {
      ids.add(id);
      trackCounts[id] = entries.length;
    }
  };
  let imageOwnerId: string | null = null;
  let tagUsage: LibraryPart["tagUsage"];
  let search: LibraryPart["search"];

  if (view === "home") {
    const albums = first(library.albums, 16, compareAlbums);
    albums.forEach(add);
    countAlbumTracks(albums);
    const byId = new Map<string, LibraryIndex["tracks"][number]>(
      library.tracks.map((track) => [track.id, track]),
    );
    const resume = recent.flatMap((id) => byId.get(id) ?? []).slice(0, 5);
    addTracks(first(library.tracks, 5, compareTracks));
    addTracks(resume);
  } else if (view === "albums") {
    const albums = first(library.albums, PART_LIST_LENGTH, compareAlbums);
    albums.forEach(add);
    countAlbumTracks(albums);
  } else if (view === "artists") {
    addArtists(first(library.artists, PART_LIST_LENGTH, compareArtists));
  } else if (view === "playlists") {
    addPlaylists(first(library.playlists, PART_LIST_LENGTH, comparePlaylists));
  } else if (view === "tracks") {
    addTracks(first(library.tracks, PART_LIST_LENGTH, compareTracks));
  } else if (view === "settings") {
    tagUsage = {};
    for (const { id } of library.tags) {
      ids.add(id);
      tagUsage[id] = { albums: 0, tracks: 0 };
    }
    for (const kind of ["albums", "tracks"] as const) {
      for (const tagId of library[kind].flatMap(({ tagIds }) => tagIds)) {
        if (tagId in tagUsage) {
          tagUsage[tagId]![kind] += 1;
        }
      }
    }
  } else if (view === "search") {
    const found = searchIndex(library, query);
    search = {
      query,
      collections: found ? found.albums.length + found.artists.length + found.playlists.length : 0,
      tracks: found?.tracks.length ?? 0,
    };
    if (found) {
      // One list of all three kinds, in this order.
      const albums = first(found.albums, PART_LIST_LENGTH, compareAlbums);
      let room = PART_LIST_LENGTH - albums.length;
      const artists = first(found.artists, room, compareArtists);
      room -= artists.length;
      addTracks(first(found.tracks, PART_LIST_LENGTH, compareTracks));
      albums.forEach(add);
      countAlbumTracks(albums);
      addArtists(artists);
      addPlaylists(first(found.playlists, room, comparePlaylists));
    }
  } else if (view.startsWith("collection:")) {
    const id = view.slice("collection:".length);
    const album = albumsById.get(id);
    const playlist = library.playlists.find((candidate) => candidate.id === id);
    const known = album ?? playlist ?? library.artists.find((candidate) => candidate.id === id);
    if (known) {
      let tracks: LibraryIndex["tracks"][number][];
      let playableCount: number;
      const artistAlbumIds = new Set<string>();
      if (playlist) {
        const tracksById = new Map(library.tracks.map((track) => [track.id, track]));
        tracks = playlist.entries.flatMap(({ trackId }) => tracksById.get(trackId) ?? []);
        playableCount = tracks.length;
      } else if (album) {
        tracks = library.tracks.filter(({ albumId }) => albumId === id).toSorted(compareTracks);
        playableCount = tracks.length;
      } else {
        const primaryAlbums = library.albums.filter((candidate) =>
          candidate.credits.some(
            (credit) =>
              credit.artistId === id && (credit.role === undefined || credit.role === "primary"),
          ),
        );
        for (const primaryAlbum of primaryAlbums) {
          artistAlbumIds.add(primaryAlbum.id);
          add(primaryAlbum);
        }
        tracks = library.tracks
          .filter(
            ({ albumId, credits }) =>
              artistAlbumIds.has(albumId) || credits.some(({ artistId }) => artistId === id),
          )
          .toSorted(compareTracks);
        playableCount = tracks.filter(
          ({ albumId, credits }) =>
            artistAlbumIds.has(albumId) ||
            credits.some(
              (credit) =>
                credit.artistId === id &&
                (credit.role === undefined || isPerformingCredit({ role: credit.role })),
            ),
        ).length;
      }
      ids.add(id);
      if (album) {
        add(album);
      }
      const shownTracks = tracks.slice(0, PART_COLLECTION_TRACKS);
      addTracks(shownTracks);
      if (!album && !playlist) {
        const referencedAlbums = new Set([
          ...artistAlbumIds,
          ...shownTracks.map(({ albumId }) => albumId),
        ]);
        countAlbumTracks([...referencedAlbums].map((albumId) => ({ id: albumId })));
      }
      trackCounts[id] = playableCount;
      imageOwnerId = id;
    }
  }
  return {
    part: {
      view,
      counts: {
        album: library.albums.length,
        artist: library.artists.length,
        playlist: library.playlists.length,
        track: library.tracks.length,
      },
      trackCounts,
      ...(tagUsage && { tagUsage }),
      ...(search && { search }),
    },
    selection: {
      ids,
      imageOwnerId,
    },
  };
}

/** What one view shows of a library that a profile has already been applied to. */
export function partOfLibrary(
  entities: readonly PublicLibraryEntity[],
  view: LibraryView,
  options?: LibraryViewOptions,
): { entities: PublicLibraryEntity[]; part: LibraryPart } {
  const { part, selection } = selectLibraryPart(libraryIndexOf(entities), view, options);
  return {
    entities: entities.filter((entity) =>
      entity.entityType === "image"
        ? entity.owner.id === selection.imageOwnerId
        : selection.ids.has(entity.id),
    ),
    part,
  };
}
