import { compareIds } from "../ordering.ts";
import { compareNames, nameSortKey } from "../text/name-order.ts";
import type { ReleaseDate } from "./entities.ts";
import { formatReleaseDate } from "./release-date.ts";

/*
 * Sort orders for album, artist, and playlist lists. The comparators are the canonical ones. Both server pagination and client
 * rendering use these comparators, so they depend only on item fields. Tracks use
 * `compareLibraryTracks`.
 */

/** Newest first. */
export function compareAlbums(
  left: { id: string; createdAt: string },
  right: { id: string; createdAt: string },
): number {
  return compareIds(right.createdAt, left.createdAt) || compareIds(right.id, left.id);
}

interface NamedArtist {
  id: string;
  name: string;
  sortName?: string | null | undefined;
}

/** Sorts by `sortName`, falling back to `name`. */
export function compareArtists(left: NamedArtist, right: NamedArtist): number {
  return (
    compareNames(left.sortName ?? left.name, right.sortName ?? right.name) ||
    compareIds(left.id, right.id)
  );
}

/** By title. */
export function comparePlaylists(
  left: { id: string; title: string },
  right: { id: string; title: string },
): number {
  return compareNames(left.title, right.title) || compareIds(left.id, right.id);
}

/** The orders in which albums can be listed instead of newest first. */
export const ALBUM_ORDERS = ["title", "artist", "released"] as const;

export type AlbumOrder = (typeof ALBUM_ORDERS)[number];

/** The fields by which `sortAlbums` sorts. */
export interface SortedAlbum {
  id: string;
  title: string;
  sortTitle?: string | null | undefined;
  /** The sort name, or else the name, of the album's first primary artist. */
  artist: string;
  releaseDate?: ReleaseDate | null | undefined;
  createdAt: string;
}

/**
 * Sorts albums by title, by artist, or by release date with the latest first; `reversed` turns that
 * around. Albums without a release date come last either way. The albums of an artist go from the
 * latest to the earliest, and what is left equal is listed newest first, neither of which
 * `reversed` changes. `crates/library/src/album_order.rs` sorts the same way.
 */
export function sortAlbums<T extends SortedAlbum>(
  albums: readonly T[],
  order: AlbumOrder,
  reversed = false,
): T[] {
  const turn = reversed ? -1 : 1;
  return albums
    .map((album) => ({
      album,
      name:
        order === "released"
          ? ""
          : nameSortKey(order === "title" ? (album.sortTitle ?? album.title) : album.artist),
      released: order !== "title" && album.releaseDate ? formatReleaseDate(album.releaseDate) : "",
    }))
    .toSorted(
      (left, right) =>
        turn * compareIds(left.name, right.name) ||
        Number(left.released === "") - Number(right.released === "") ||
        (order === "released" ? turn : 1) * compareIds(right.released, left.released) ||
        compareAlbums(left.album, right.album),
    )
    .map(({ album }) => album);
}
