import { partOf, type LibraryContents } from "./library-contents.ts";
import { collectionsOf } from "./library-query.ts";

/** Derives the library data displayed on the home page. */
export function homePageData(library: LibraryContents) {
  return {
    tracks: library.tracks,
    recentlyAdded: collectionsOf(library, "album")
      .toSorted((left, right) => (right.createdAt ?? "").localeCompare(left.createdAt ?? ""))
      // Slice enough items to fill a single row on the widest viewport; the grid clips to fit.
      .slice(0, 16),
    trackCount: partOf(library)?.counts.track ?? library.tracks.length,
  };
}
