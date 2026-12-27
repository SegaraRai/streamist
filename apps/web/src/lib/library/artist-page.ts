import type { ArtistCreditView, Collection, Track } from "@streamist/client";
import {
  formatReleaseDate,
  isArtistPlayableTrack,
  isPerformingCredit,
  type ReleaseDate,
} from "@streamist/core/library";
import { compareIds } from "@streamist/core/ordering";

import type { LibraryLists } from "./library-query.ts";

export interface ArtistCreditedTrack {
  track: Track;
  credits: ArtistCreditView[];
}

export interface ArtistPageSections {
  /** Albums where this artist is a primary album artist (including co-primary). */
  albums: Collection[];
  /** Other albums that include a track where this artist performs. */
  appearsOn: Collection[];
  /** Other albums that credit this artist themselves, such as their producer. */
  creditedAlbums: Collection[];
  /** Tracks where this artist performs, in the artist line or as a vocalist. */
  tracks: Track[];
  /** Tracks where this artist is credited only in non-performing roles. */
  creditedTracks: ArtistCreditedTrack[];
  /** Tracks played by the artist's Play action: tracks on `albums` plus `tracks`. */
  playableTracks: Track[];
}

function releaseKey(date: ReleaseDate | null | undefined): string {
  return date ? formatReleaseDate(date) : "";
}

function compareAlbumsNewestFirst(left: Collection, right: Collection): number {
  const leftRelease = releaseKey(left.releaseDate);
  const rightRelease = releaseKey(right.releaseDate);
  if (leftRelease !== rightRelease) {
    return leftRelease < rightRelease ? 1 : -1;
  }
  const leftCreated = left.createdAt ?? "";
  const rightCreated = right.createdAt ?? "";
  if (leftCreated !== rightCreated) {
    return leftCreated < rightCreated ? 1 : -1;
  }
  return compareIds(left.id, right.id);
}

/** Splits an artist's discography into albums, appearances, performing tracks, and other credits. */
export function artistPageSections(library: LibraryLists, artistId: string): ArtistPageSections {
  const allAlbums = library.collections.filter((collection) => collection.kind === "album");
  const albums = allAlbums
    .filter((album) =>
      album.credits?.length
        ? album.credits.some((credit) => credit.artistId === artistId && credit.role === "primary")
        : album.primaryArtistId === artistId,
    )
    .toSorted(compareAlbumsNewestFirst);
  const primaryAlbumIds = new Set(albums.map((album) => album.id));

  const tracks: Track[] = [];
  const creditedTracks: ArtistCreditedTrack[] = [];
  const playableTracks: Track[] = [];
  const appearsOnAlbumIds = new Set<string>();

  for (const track of library.tracks) {
    const artistCredits = (track.credits ?? []).filter((credit) => credit.artistId === artistId);
    const performing = track.credits?.length
      ? artistCredits.some(isPerformingCredit)
      : track.primaryArtistId === artistId;
    const nonPerforming = artistCredits.filter((credit) => !isPerformingCredit(credit));

    if (performing) {
      tracks.push(track);
      if (track.albumId && !primaryAlbumIds.has(track.albumId)) {
        appearsOnAlbumIds.add(track.albumId);
      }
    } else if (nonPerforming.length > 0) {
      creditedTracks.push({
        track,
        credits: nonPerforming,
      });
    }

    if (
      (track.albumId && primaryAlbumIds.has(track.albumId)) ||
      performing ||
      isArtistPlayableTrack(track, artistId)
    ) {
      playableTracks.push(track);
    }
  }

  const appearsOn = allAlbums
    .filter((album) => appearsOnAlbumIds.has(album.id))
    .toSorted(compareAlbumsNewestFirst);

  const creditedAlbums = allAlbums
    .filter(
      (album) =>
        !primaryAlbumIds.has(album.id) &&
        !appearsOnAlbumIds.has(album.id) &&
        album.credits?.some((credit) => credit.artistId === artistId),
    )
    .toSorted(compareAlbumsNewestFirst);

  return {
    albums,
    appearsOn,
    creditedAlbums,
    tracks,
    creditedTracks,
    playableTracks,
  };
}
