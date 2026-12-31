import { MAX_COLUMNS } from "#lib/ui/virtual/first-draw.ts";

import { partOf, type LibraryContents } from "./library-contents.ts";
import { collectionsOf } from "./library-query.ts";

/** Albums in the row of recently added ones; enough to fill it on the widest viewport, as the grid clips to fit. */
export const RECENTLY_ADDED = 16;

/** Rows of the albums of the day. */
export const DAILY_ROWS = 2;

/** The most albums of the day that a page shows, which is on the widest viewport. */
export const DAILY_ALBUMS = MAX_COLUMNS * DAILY_ROWS;

/**
 * How many albums of the day a library of `albums` has at most, as those recently added are left
 * out. Those added today are too, which is not known before the albums load.
 */
export function dailyAlbumCount(albums: number): number {
  return Math.min(Math.max(0, albums - RECENTLY_ADDED), DAILY_ALBUMS);
}

/** Derives the library data displayed on the home page. */
export function homePageData(library: LibraryContents) {
  return {
    tracks: library.tracks,
    recentlyAdded: collectionsOf(library, "album")
      .toSorted((left, right) => (right.createdAt ?? "").localeCompare(left.createdAt ?? ""))
      .slice(0, RECENTLY_ADDED),
    trackCount: partOf(library)?.counts.track ?? library.tracks.length,
  };
}
