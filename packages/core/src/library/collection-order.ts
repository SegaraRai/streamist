import { compareIds } from "../ordering.ts";
import { compareNames } from "../text/name-order.ts";

/*
 * Canonical sort orders for album, artist, and playlist lists. Both server pagination and client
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
