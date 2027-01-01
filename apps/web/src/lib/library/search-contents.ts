import type { Collection, Track } from "@streamist/client";
import {
  collectionSearchTexts,
  libraryMatcher,
  tagNameKey,
  trackSearchTexts,
} from "@streamist/core/library";
import type { KindCounts } from "@streamist/core/library-part";
import {
  matchingItems,
  textPreparer,
  type SearchReadings,
  type SearchTexts,
} from "@streamist/core/search";

import type { LibraryContents } from "./library-contents.ts";
import type { LibraryLists } from "./library-query.ts";

/** How many there are of each kind. */
export function kindCounts(lists: Pick<LibraryLists, "collections" | "tracks">): KindCounts {
  const count = (kind: Collection["kind"]) =>
    lists.collections.filter((collection) => collection.kind === kind).length;
  return {
    album: count("album"),
    artist: count("artist"),
    playlist: count("playlist"),
    track: lists.tracks.length,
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

/** Searches all of `library`, the best matches first, as the server does. */
export function searchContents(
  library: LibraryContents,
  query: string,
  readings: SearchReadings,
): {
  collections: Collection[];
  tracks: Track[];
  counts: KindCounts;
} {
  const rankOf = libraryMatcher(query, readings);
  if (!rankOf) {
    return {
      collections: [],
      tracks: [],
      counts: kindCounts({
        collections: [],
        tracks: [],
      }),
    };
  }
  // Cache prepared search texts per library snapshot to avoid re-tokenizing on every keystroke.
  const texts = searched.get(library) ?? searchedTexts();
  searched.set(library, texts);
  const tagKeys = (...groups: readonly (readonly { readonly name: string }[] | undefined)[]) =>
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
    collections,
    tracks,
    counts: kindCounts({
      collections,
      tracks,
    }),
  };
}
