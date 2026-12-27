import {
  collectionSearchTexts,
  libraryMatcher,
  tagNameKey,
  trackSearchTexts,
} from "@streamist/core/library";
import { PART_LIST_LENGTH } from "@streamist/core/library-part";
import {
  matchingItems,
  textPreparer,
  type SearchReadings,
  type SearchTexts,
} from "@streamist/core/search";

import { partOf, shownOf, type LibraryContents } from "./library-contents.ts";
import { collectionDetail, collectionsOf } from "./library-query.ts";

// Page data helpers are pure projections over the `LibraryContents` held by `LibraryState`.

export function homePageData(library: LibraryContents) {
  const part = partOf(library);
  return {
    pending: shownOf(library, "home") === "pending",
    tracks: library.tracks,
    recentlyAdded: collectionsOf(library, "album")
      .toSorted((left, right) => (right.createdAt ?? "").localeCompare(left.createdAt ?? ""))
      // Slice enough items to fill a single row on the widest viewport; the grid clips to fit.
      .slice(0, 16),
    trackCount: part?.counts.track ?? library.tracks.length,
  };
}

export function collectionListPageData(
  library: LibraryContents,
  kind: "album" | "artist" | "playlist",
) {
  const collections = collectionsOf(library, kind);
  return {
    pending: shownOf(library, `${kind}s`) === "pending",
    collections,
    total: partOf(library)?.counts[kind] ?? collections.length,
  };
}

export function collectionDetailPageData(library: LibraryContents, id: string) {
  const detail = collectionDetail(library, id);
  const total = detail ? (detail.collection.trackCount ?? detail.tracks.length) : 0;
  return {
    pending: shownOf(library, `collection:${id}`) === "pending",
    detail,
    total,
    /** Whether all tracks in `detail` are loaded so the full collection can be played. */
    complete: total <= (detail?.tracks.length ?? 0),
  };
}

export function tracksPageData(library: LibraryContents) {
  const shown = shownOf(library, "tracks");
  return {
    pending: shown === "pending",
    complete: shown === "all",
    tracks: library.tracks,
    total: partOf(library)?.counts.track ?? library.tracks.length,
  };
}

const searched = new WeakMap<LibraryContents, ReturnType<typeof searchedTexts>>();

/** Lazily prepares and caches normalized search texts per library item. */
function searchedTexts() {
  const prepare = textPreparer();
  const known = new WeakMap<object, SearchTexts>();
  return <T extends object>(item: T, textsOf: (item: T) => string[]): SearchTexts => {
    let texts = known.get(item);
    if (!texts) {
      texts = prepare(textsOf(item));
      known.set(item, texts);
    }
    return texts;
  };
}

/**
 * Searches the library for `query`, returning results ranked by match quality or null for an empty
 * query. `readings` is injected so only search pages load the reading lookup data.
 */
export function searchPageData(library: LibraryContents, query: string, readings: SearchReadings) {
  const rankOf = libraryMatcher(query, readings);
  if (!rankOf) {
    return null;
  }
  const part = partOf(library);
  // Use server-computed search counts/results when rendering a partial SSR slice for the same query.
  const answer = part?.search?.query === query ? part.search : null;
  if (library.extent !== "whole" && !answer) {
    return {
      pending: true,
      collections: [],
      tracks: [],
      counts: {
        album: 0,
        artist: 0,
        playlist: 0,
        track: 0,
      },
    };
  }
  // Cache prepared search texts per library snapshot to avoid re-tokenizing on every keystroke.
  const texts = searched.get(library) ?? searchedTexts();
  searched.set(library, texts);
  const tagKeys = (...groups: Array<readonly { name: string }[] | undefined>) =>
    new Set(groups.flatMap((tags) => (tags ?? []).map((tag) => tagNameKey(tag.name))));
  const collections = matchingItems(library.collections, (item) =>
    rankOf(
      () => texts(item, collectionSearchTexts),
      item.kind === "album" ? () => tagKeys(item.tags) : undefined,
    ),
  );
  const tracks = matchingItems(library.tracks, (track) =>
    rankOf(
      () => texts(track, trackSearchTexts),
      () => tagKeys(track.tags, track.albumTags),
    ),
  );
  return {
    pending: false,
    // Cap partial SSR results to PART_LIST_LENGTH so secondary matches from included relations do not exceed the slice.
    collections: answer ? collections.slice(0, PART_LIST_LENGTH) : collections,
    tracks: answer ? tracks.slice(0, PART_LIST_LENGTH) : tracks,
    counts: answer?.counts ?? {
      album: collections.filter(({ kind }) => kind === "album").length,
      artist: collections.filter(({ kind }) => kind === "artist").length,
      playlist: collections.filter(({ kind }) => kind === "playlist").length,
      track: tracks.length,
    },
  };
}
