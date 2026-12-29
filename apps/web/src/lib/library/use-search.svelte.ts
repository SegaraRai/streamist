import type { Collection, Track } from "@streamist/client";
import type { KindCounts, ListKind } from "@streamist/core/library-part";

import { useKept } from "#lib/loading/answers.svelte.ts";
import { failureOf, shown, type Load } from "#lib/loading/load.ts";

import type { LibraryState } from "./library-state.svelte.ts";

const COLLECTION_KINDS = ["album", "artist", "playlist"] as const;

/** Reactive search results for the currently rendered range. */
export interface SearchResults {
  query: string;
  collections: readonly (Collection | undefined)[];
  tracks: readonly (Track | undefined)[];
  counts: KindCounts;
}

/**
 * Searches the library for `query`, filtered to `chosen` collection kind. While loading, falls back
 * to the unfiltered results for the same query or the previous search results as partial data.
 */
export function useSearch(
  library: LibraryState,
  query: () => string,
  chosen: () => ListKind | null,
) {
  const sought = $derived(query());
  const asks = $derived(sought.trim() !== "");
  const kind = $derived(chosen());
  const all = $derived(
    library.collectionList({
      kinds: COLLECTION_KINDS,
      query: sought,
    }),
  );
  const collectionList = $derived(
    kind && kind !== "track"
      ? library.collectionList({
          kinds: [kind],
          query: sought,
        })
      : all,
  );
  const trackList = $derived(
    library.trackList({
      query: sought,
    }),
  );

  const collections = useKept(() => (asks ? collectionList : null));
  const tracks = useKept(() => (asks ? trackList : null));

  /** Results from the most recent completed search. */
  let last = $state.raw<SearchResults | null>(null);

  const state = $derived.by((): Load<SearchResults, SearchResults> => {
    const [foundTracks, foundCollections] = [tracks.state, collections.state];
    if (foundTracks.status === "failed") {
      return foundTracks;
    }
    if (foundCollections.status === "failed") {
      return foundCollections;
    }
    const resultsOf = (held: typeof collections.state): SearchResults | null => {
      const [a, b] = [shown(foundTracks), shown(held)];
      return a?.counts && b
        ? {
            query: sought,
            collections: b.items,
            tracks: a.items,
            counts: a.counts,
          }
        : null;
    };
    const results = resultsOf(foundCollections);
    if (results && foundTracks.status === "ready" && foundCollections.status === "ready") {
      return {
        status: "ready",
        value: results,
        refresh: failureOf(foundCollections) ? foundCollections.refresh : foundTracks.refresh,
      };
    }
    const standsIn = resultsOf(all.state) ?? last;
    return standsIn
      ? {
          status: "partial",
          value: standsIn,
          rest: {
            status: "loading",
          },
        }
      : {
          status: "loading",
        };
  });

  $effect(() => {
    if (state.status === "ready") {
      last = state.value;
    }
  });

  return {
    get state(): Load<SearchResults, SearchResults> {
      return state;
    },
    retry(): void {
      tracks.retry();
      collections.retry();
    },
    drawTracks(start: number, end: number): void {
      trackList.draw(start, end);
    },
    drawCollections(start: number, end: number): void {
      collectionList.draw(start, end);
    },
  };
}
