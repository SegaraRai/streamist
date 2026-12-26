import { viewLibrary } from "@streamist/client/library-view";
import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryPart, LibraryView } from "@streamist/core/library-part";

import type { LibraryLists } from "./library-query.ts";

/** What is known of a library: its entities, and the lists made of them that the app shows. */
export interface LibraryContents extends LibraryLists {
  readonly entities: readonly PublicLibraryEntity[];
  /**
   * How much of the library this is: nothing yet, all of it, or the part of a large one that the
   * page rendered on the server shows. Whoever says that something is missing asks this first.
   */
  readonly extent: "none" | "whole" | LibraryPart;
}

export const NO_LIBRARY: LibraryContents = {
  entities: [],
  tracks: [],
  collections: [],
  tags: [],
  extent: "none",
};

/** The library made of these entities, or the part of it that came with a page. */
export function libraryContents(
  entities: readonly PublicLibraryEntity[],
  part?: LibraryPart,
): LibraryContents {
  const { tracks, collections, tags } = viewLibrary(entities);
  return {
    entities,
    tracks,
    // Collections know how many tracks they have, also where the part leaves those out.
    collections: part
      ? collections.map((collection) => ({
          ...collection,
          trackCount: part.trackCounts[collection.id],
          ...(collection.kind === "artist" && {
            creditedTrackCount:
              part.creditedTrackCounts?.[collection.id] ?? part.trackCounts[collection.id],
          }),
        }))
      : collections,
    tags,
    extent: part ?? "whole",
  };
}

/** The part of the library this is, if it is only one. */
export function partOf({ extent }: LibraryContents): LibraryPart | null {
  return typeof extent === "object" ? extent : null;
}

/**
 * How much of what `view` shows is here: all of it, the beginning of it, as the server renders it,
 * or nothing yet, on another page than the server rendered. The whole library follows by itself.
 */
export function shownOf(library: LibraryContents, view: LibraryView): "all" | "part" | "pending" {
  if (library.extent === "whole") {
    return "all";
  }
  return partOf(library)?.view === view ? "part" : "pending";
}
