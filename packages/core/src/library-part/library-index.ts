import type { CreditRole } from "../library/credits.ts";
import type { ReleaseDate } from "../library/entities.ts";
import type { PublicLibraryEntity } from "../library/public-library.ts";
import type { ContextTrack } from "../library/track-order.ts";

export interface Credited {
  id: string;
  credits: readonly {
    artistId: string;
    role?: CreditRole | undefined;
    creditedAs?: string | null | undefined;
    leadingJoin?: string | null | undefined;
  }[];
  tagIds: readonly string[];
}

/** Minimal entity projections needed to compute view selections. */
export interface LibraryIndex {
  albums: readonly (Credited & {
    title: string;
    sortTitle?: string | null;
    releaseDate?: ReleaseDate | null;
    createdAt: string;
    updatedAt?: string;
  })[];
  artists: readonly {
    id: string;
    name: string;
    sortName?: string | null;
    aliases?: readonly string[];
    updatedAt?: string;
  }[];
  playlists: readonly {
    id: string;
    title: string;
    entries: readonly {
      trackId: string;
    }[];
    updatedAt?: string;
  }[];
  tracks: readonly (Credited & {
    title: string;
    sortTitle?: string | null;
    albumId: string;
    discNumber: number;
    trackNumber: number;
    createdAt?: string;
    updatedAt?: string;
  })[];
  tags: readonly {
    id: string;
    name: string;
  }[];
}

/** Builds a `LibraryIndex` from an in-memory array of public library entities. */
export function libraryIndexOf(entities: readonly PublicLibraryEntity[]): LibraryIndex {
  return {
    albums: entities.filter((entity) => entity.entityType === "album"),
    artists: entities.filter((entity) => entity.entityType === "artist"),
    playlists: entities.filter((entity) => entity.entityType === "playlist"),
    tracks: entities.filter((entity) => entity.entityType === "track"),
    tags: entities.filter((entity) => entity.entityType === "tag"),
  };
}

/** Returns true if a credit has role `"primary"` or no explicit role. */
export function isPrimaryCredit({ role }: { role?: CreditRole | undefined }): boolean {
  return role === undefined || role === "primary";
}

/** The primary artists of each album. */
export function albumPrimaryArtistIds(library: LibraryIndex): Map<string, string[]> {
  return new Map(
    library.albums.map((album) => [
      album.id,
      album.credits.filter(isPrimaryCredit).map(({ artistId }) => artistId),
    ]),
  );
}

/** Converts indexed tracks into `ContextTrack` entries for library-backed playback contexts. */
export function contextTracksOf(library: LibraryIndex): ContextTrack[] {
  const primaryArtistIds = albumPrimaryArtistIds(library);
  return library.tracks.map((track) => ({
    id: track.id,
    albumId: track.albumId,
    discNumber: track.discNumber,
    trackNumber: track.trackNumber,
    createdAt: track.createdAt,
    credits: track.credits.map(({ artistId, role }) => ({
      artistId,
      role,
    })),
    albumPrimaryArtistIds: primaryArtistIds.get(track.albumId),
  }));
}
