import { z } from "zod";

import { isPerformingCredit, type CreditRole } from "./credits.ts";
import { compareNames } from "./name-order.ts";

/**
 * What a page shows of the library, for which the server reads no more than it renders:
 * `collection:<id>` is the page of an album, an artist or a playlist, and `none` a page that shows
 * nothing of the library.
 */
export const LibraryViewSchema = z
  .string()
  .regex(/^(?:home|albums|artists|playlists|tracks|none|collection:[0-9A-Za-z-]{1,64})$/u);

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
});

export type LibraryPart = z.infer<typeof LibraryPartSchema>;

/**
 * Items of a list that a part holds, and that a grid draws before it knows its size: eight rows of
 * a large screen's twelve columns, and whole rows of two, three, four, six and eight.
 */
export const PART_LIST_LENGTH = 96;

/** Tracks of one collection that a part holds at most. */
export const PART_COLLECTION_TRACKS = 300;

interface Credited {
  id: string;
  credits: readonly {
    artistId: string;
    role?: CreditRole | undefined;
  }[];
  tagIds: readonly string[];
}

/** The fields of the library's entities that decide what a view shows. */
export interface LibraryIndex {
  albums: readonly (Credited & { createdAt: string })[];
  artists: readonly {
    id: string;
    name: string;
    sortName?: string | null;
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
  })[];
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

/** The first `count` items in order, without sorting the rest. */
function first<T>(items: readonly T[], count: number, compare: (left: T, right: T) => number): T[] {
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

/** Selects what `view` shows, with everything those entities name. */
export function selectLibraryPart(
  library: LibraryIndex,
  view: LibraryView,
  recent: readonly string[] = [],
): {
  part: LibraryPart;
  selection: LibrarySelection;
} {
  const ids = new Set<string>();
  const trackCounts: Record<string, number> = {};
  const addCredits = ({ credits, tagIds }: Credited) => {
    for (const { artistId } of credits) {
      ids.add(artistId);
    }
    for (const tagId of tagIds) {
      ids.add(tagId);
    }
  };
  const addAlbum = (album: LibraryIndex["albums"][number]) => {
    ids.add(album.id);
    addCredits(album);
  };
  const albumsById = new Map(library.albums.map((album) => [album.id, album]));
  const addTracks = (tracks: readonly LibraryIndex["tracks"][number][]) => {
    for (const track of tracks) {
      ids.add(track.id);
      addCredits(track);
      const album = albumsById.get(track.albumId);
      if (album) {
        addAlbum(album);
      }
    }
  };
  // Newest first, as albums are listed.
  const newestAlbums = (count: number) =>
    first(
      library.albums,
      count,
      (left, right) => compareIds(right.createdAt, left.createdAt) || compareIds(right.id, left.id),
    );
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
  let imageOwnerId: string | null = null;

  if (view === "home") {
    const albums = newestAlbums(16);
    albums.forEach(addAlbum);
    countAlbumTracks(albums);
    const byId = new Map<string, LibraryIndex["tracks"][number]>(
      library.tracks.map((track) => [track.id, track]),
    );
    const resume = recent.flatMap((id) => byId.get(id) ?? []).slice(0, 5);
    addTracks(first(library.tracks, 5, compareTracks));
    addTracks(resume);
  } else if (view === "albums") {
    const albums = newestAlbums(PART_LIST_LENGTH);
    albums.forEach(addAlbum);
    countAlbumTracks(albums);
  } else if (view === "artists") {
    const name = (artist: LibraryIndex["artists"][number]) => artist.sortName ?? artist.name;
    const artists = first(
      library.artists,
      PART_LIST_LENGTH,
      (left, right) => compareNames(name(left), name(right)) || compareIds(left.id, right.id),
    );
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
  } else if (view === "playlists") {
    const playlists = first(
      library.playlists,
      PART_LIST_LENGTH,
      (left, right) => compareNames(left.title, right.title) || compareIds(left.id, right.id),
    );
    for (const { id, entries } of playlists) {
      ids.add(id);
      trackCounts[id] = entries.length;
    }
  } else if (view === "tracks") {
    addTracks(first(library.tracks, PART_LIST_LENGTH, compareTracks));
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
          addAlbum(primaryAlbum);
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
        addAlbum(album);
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
    },
    selection: {
      ids,
      imageOwnerId,
    },
  };
}
