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
  creditedTrackCounts: LibraryPart["creditedTrackCounts"];
  imageOwnerId: string | null = null;
  tagUsage: LibraryPart["tagUsage"];
  search: LibraryPart["search"];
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

  /** Adds artists and computes both their playable track counts and total credited track counts. */
  addArtists(artists: LibraryIndex["artists"]): void {
    for (const { id } of artists) {
      this.ids.add(id);
      this.trackCounts[id] = 0;
    }
    const primaryArtistIds = albumPrimaryArtistIds(this.library);
    for (const { albumId, credits } of this.library.tracks) {
      this.#count(
        new Set([
          ...(primaryArtistIds.get(albumId) ?? []),
          ...credits
            .filter(({ role }) => role === undefined || isPerformingCredit({ role }))
            .map(({ artistId }) => artistId),
        ]),
      );
    }
    this.countCreditedTracks(artists.map(({ id }) => id));
  }

  /** Counts the tracks that credit each of these artists in any role. */
  countCreditedTracks(artistIds: Iterable<string>): void {
    const counts = Object.fromEntries([...artistIds].map((id) => [id, 0]));
    for (const credited of creditedArtistIds(this.library).values()) {
      for (const id of credited) {
        if (id in counts) {
          counts[id]! += 1;
        }
      }
    }
    this.creditedTrackCounts = counts;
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
      this.#count([albumId]);
    }
  }

  /** Increments `trackCounts` for each collection ID currently being tracked. */
  #count(ids: Iterable<string>): void {
    for (const id of ids) {
      if (id in this.trackCounts) {
        this.trackCounts[id]! += 1;
      }
    }
  }

  finish(view: LibraryView): { part: LibraryPart; selection: LibrarySelection } {
    const { library, trackCounts, creditedTrackCounts, tagUsage, search, ids, imageOwnerId } = this;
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
        ...(creditedTrackCounts && { creditedTrackCounts }),
        ...(tagUsage && { tagUsage }),
        ...(search && { search }),
      },
      selection: {
        ids,
        imageOwnerId,
      },
    };
  }
}
