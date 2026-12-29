import { viewLibrary } from "@streamist/client/library-view";
import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryPart, LibraryView } from "@streamist/core/library-part";

import type { LibraryLists } from "./library-query.ts";

/** Snapshot of loaded library entities and their derived UI lists. */
export interface LibraryContents extends LibraryLists {
  readonly entities: readonly PublicLibraryEntity[];
  /**
   * Completeness of this snapshot: `"none"` before load, `"whole"` when complete, or a
   * `LibraryPart` describing a partial SSR slice of a large library. Check this before treating
   * absent items as deleted or missing.
   */
  readonly extent: "none" | "whole" | LibraryPart;
}

declare const whole: unique symbol;

/** Contents with all that was asked for, so that what is not in there does not exist. */
export type WholeContents = LibraryContents & {
  readonly [whole]: true;
};

/** Vouches that `contents` have all that was asked for. Only readers can tell. */
export function asWhole(contents: LibraryContents): WholeContents {
  return contents as WholeContents;
}

export const NO_LIBRARY: LibraryContents = {
  entities: [],
  tracks: [],
  collections: [],
  tags: [],
  extent: "none",
};

/** Builds a `LibraryContents` projection from entities and an optional partial SSR descriptor. */
export function libraryContents(
  entities: readonly PublicLibraryEntity[],
  part?: LibraryPart,
): LibraryContents {
  const { tracks, collections, tags } = viewLibrary(entities);
  return {
    entities,
    tracks,
    // Attach full track counts from the partial descriptor even when individual tracks are omitted.
    collections: part
      ? collections.map((collection) => ({
          ...collection,
          trackCount: part.trackCounts[collection.id],
          ...(collection.kind === "artist" && {
            creditedTrackCount: part.creditedTrackCounts[collection.id],
            albumCount: part.albumCounts[collection.id],
          }),
        }))
      : collections,
    tags,
    extent: part ?? "whole",
  };
}

/** Returns the `LibraryPart` descriptor if this snapshot is partial, or null otherwise. */
export function partOf({ extent }: LibraryContents): LibraryPart | null {
  return typeof extent === "object" ? extent : null;
}

/**
 * Returns how much of `view` is currently available: `"all"` for a full library, `"part"` for a
 * matching partial SSR slice, or `"pending"` when navigating to a view not covered by the slice.
 */
export function shownOf(library: LibraryContents, view: LibraryView): "all" | "part" | "pending" {
  if (library.extent === "whole") {
    return "all";
  }
  return partOf(library)?.view === view ? "part" : "pending";
}

/** Whether a snapshot that covers `view` has all of it: the page of a collection may lack tracks. */
export function hasAllTracks(library: LibraryContents, view: LibraryView): boolean {
  const part = partOf(library);
  const id = view.startsWith("collection:") ? view.slice("collection:".length) : null;
  if (!part || id === null) {
    return true;
  }
  const total = Math.max(part.trackCounts[id] ?? 0, part.creditedTrackCounts[id] ?? 0);
  return library.tracks.length >= total;
}
