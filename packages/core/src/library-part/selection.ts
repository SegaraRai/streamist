import { creditedArtistIds, isPerformingCredit } from "../library/credits.ts";
import { albumPrimaryArtistIds, type Credited, type LibraryIndex } from "./library-index.ts";
import type { LibraryPart, LibraryView } from "./schema.ts";

/** Selected entity IDs for a partial library response, plus the collection ID whose images and attachments to include. */
export interface LibrarySelection {
  ids: ReadonlySet<string>;
  imageOwnerId: string | null;
}

/** Returns an album or track ID along with all artist and tag IDs it references. */
function named({ id, credits, tagIds }: Credited): string[] {
  return [id, ...credits.map(({ artistId }) => artistId), ...tagIds];
}

/** Returns the given track IDs together with their albums, credited artists, and tags. */
export function selectTracks(library: LibraryIndex, trackIds: Iterable<string>): Set<string> {
  const wanted = new Set(trackIds);
  const tracks = library.tracks.filter(({ id }) => wanted.has(id));
  const albumIds = new Set(tracks.map(({ albumId }) => albumId));
  const albums = library.albums.filter(({ id }) => albumIds.has(id));
  return new Set([...tracks, ...albums].flatMap(named));
}

/** Mutable accumulator used by view selectors to build a `LibraryPart` and `LibrarySelection`. */
export class PartSelection {
  readonly library: LibraryIndex;
  readonly ids = new Set<string>();
  readonly trackCounts: Record<string, number> = {};
  imageOwnerId: string | null = null;
  tagUsage: LibraryPart["tagUsage"];
  search: LibraryPart["search"];
  lists: LibraryPart["lists"];
  readonly #albums: ReadonlyMap<string, LibraryIndex["albums"][number]>;

  constructor(library: LibraryIndex) {
    this.library = library;
    this.#albums = new Map(library.albums.map((album) => [album.id, album]));
  }

  album(id: string): LibraryIndex["albums"][number] | undefined {
    return this.#albums.get(id);
  }

  /** Adds an album or track along with its referenced artists and tags. */
  add(item: Credited): void {
    for (const id of named(item)) {
      this.ids.add(id);
    }
  }

  /** Adds albums, and counts their tracks. */
  addAlbums(albums: LibraryIndex["albums"]): void {
    for (const album of albums) {
      this.add(album);
    }
    this.countAlbumTracks(albums.map(({ id }) => id));
  }

  /** Adds tracks with their albums. */
  addTracks(tracks: LibraryIndex["tracks"]): void {
    for (const track of tracks) {
      this.add(track);
      const album = this.#albums.get(track.albumId);
      if (album) {
        this.add(album);
      }
    }
  }

  addArtists(artists: LibraryIndex["artists"]): void {
    for (const { id } of artists) {
      this.ids.add(id);
    }
  }

  addPlaylists(playlists: LibraryIndex["playlists"]): void {
    for (const { id, entries } of playlists) {
      this.ids.add(id);
      this.trackCounts[id] = entries.length;
    }
  }

  countAlbumTracks(albumIds: Iterable<string>): void {
    for (const id of albumIds) {
      this.trackCounts[id] = 0;
    }
    for (const { albumId } of this.library.tracks) {
      if (albumId in this.trackCounts) {
        this.trackCounts[albumId]! += 1;
      }
    }
  }

  /** Computes track and album counts for all included collections, including referenced-only artists. */
  collectionCounts(): Pick<LibraryPart, "trackCounts" | "creditedTrackCounts" | "albumCounts"> {
    const { library } = this;
    const count = (artistsOf: Iterable<Iterable<string>>) => {
      const counts = new Map(
        library.artists.flatMap(({ id }) => (this.ids.has(id) ? [[id, 0] as const] : [])),
      ) as Map<string, number>;
      for (const artistIds of artistsOf) {
        for (const id of new Set(artistIds)) {
          if (counts.has(id)) {
            counts.set(id, counts.get(id)! + 1);
          }
        }
      }
      return Object.fromEntries(counts);
    };

    const primaryArtistIds = albumPrimaryArtistIds(library);
    return {
      trackCounts: {
        ...this.trackCounts,
        // Playing an artist leaves out what they only composed, for example.
        ...count(
          library.tracks.map(({ albumId, credits }) => [
            ...(primaryArtistIds.get(albumId) ?? []),
            ...credits
              .filter(({ role }) => role === undefined || isPerformingCredit({ role }))
              .map(({ artistId }) => artistId),
          ]),
        ),
      },
      creditedTrackCounts: count(creditedArtistIds(library).values()),
      albumCounts: count(primaryArtistIds.values()),
    };
  }

  finish(view: LibraryView): { part: LibraryPart; selection: LibrarySelection } {
    const { library, tagUsage, search, lists, ids, imageOwnerId } = this;
    return {
      part: {
        view,
        counts: {
          album: library.albums.length,
          artist: library.artists.length,
          playlist: library.playlists.length,
          track: library.tracks.length,
          tag: library.tags.length,
        },
        ...this.collectionCounts(),
        ...(tagUsage && { tagUsage }),
        ...(search && { search }),
        ...(lists && { lists }),
      },
      selection: {
        ids,
        imageOwnerId,
      },
    };
  }
}
