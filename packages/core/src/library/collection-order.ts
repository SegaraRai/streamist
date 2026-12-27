import { compareNames } from "../text/name-order.ts";

/*
 * The orders of the lists of albums, artists and playlists. The server cuts a list off by them and
 * the app shows it in them, so they depend only on the items. Tracks are listed in the order of
 * `compareLibraryTracks`.
 */

const compareIds = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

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

/** By sort name, or by name without one. */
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
