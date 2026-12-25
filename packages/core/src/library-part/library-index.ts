import type { CreditRole } from "../library/credits.ts";
import type { ReleaseDate } from "../library/entities.ts";
import type { PublicLibraryEntity } from "../library/public-library.ts";
import type { ContextTrack } from "../playback/shared-queue.ts";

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

/** The fields of the library's entities that decide what a view shows. */
export interface LibraryIndex {
  albums: readonly (Credited & {
    title: string;
    sortTitle?: string | null;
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
    sortTitle?: string | null;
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

/** Whether a credit names a primary artist, which one without a role does. */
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

/** Every artist credited on each track, in any role, on the track itself or on its album. */
export function creditedArtistIds(
  library: Pick<LibraryIndex, "albums" | "tracks">,
): Map<string, ReadonlySet<string>> {
  const albums = new Map(library.albums.map(({ id, credits }) => [id, credits]));
  return new Map(
    library.tracks.map(({ id, albumId, credits }) => [
      id,
      new Set([...(albums.get(albumId) ?? []), ...credits].map(({ artistId }) => artistId)),
    ]),
  );
}

/** The tracks as contexts made from the library, such as all tracks, are built from them. */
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
