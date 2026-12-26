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

// What each page shows is a pure projection of the library, which `LibraryState` holds.

export function homePageData(library: LibraryContents) {
  const part = partOf(library);
  return {
    pending: shownOf(library, "home") === "pending",
    tracks: library.tracks,
    recentlyAdded: collectionsOf(library, "album")
      .toSorted((left, right) => (right.createdAt ?? "").localeCompare(left.createdAt ?? ""))
      // As many as fill a row of the widest screen; the grid shows the ones that fit.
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
    /** Whether `detail` has every track, so that all of them can be played. */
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

/** The texts of a library's items, prepared when a search first looks in them. */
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
 * What a search finds, the closest matches first, or null for a query that asks for nothing. The
 * readings are passed in, so that only the pages that search load them.
 */
export function searchPageData(library: LibraryContents, query: string, readings: SearchReadings) {
  const rankOf = libraryMatcher(query, readings);
  if (!rankOf) {
    return null;
  }
  const part = partOf(library);
  // The server searched the whole library for the query of the page it rendered.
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
  // Kept for the next query, as while it is typed: preparing the texts is most of the work.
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
    // What the first results name can match too, but comes later than those the part leaves out.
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
