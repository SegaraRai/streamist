import type { Collection, TagView, Track } from "@streamist/client";
import type { LibraryView } from "@streamist/core/library-part";

import { useKept } from "#lib/loading/answers.svelte.ts";
import { shown, type Load, type Loadable } from "#lib/loading/load.ts";
import { Loaded } from "#lib/loading/loaded.svelte.ts";

import { NO_LIBRARY, type LibraryContents, type WholeContents } from "./library-contents.ts";
import type { KeptList, ListItems, PlayedRequest } from "./library-reader.ts";
import type { LibraryState } from "./library-state.svelte.ts";

// What components show of the library. Each of these keeps it up to date while the component is there,
// and returns it, so that nothing is shown that was not asked for. Call them while a component
// initializes. Who answers, the server or this device, is for `LibraryState` to know.

/** What a page of a view shows. */
export function useView(library: LibraryState, view: () => LibraryView) {
  const kept = useKept(() => library.view(view()));
  const contents = $derived(shown(kept.state) ?? NO_LIBRARY);

  return {
    get state(): Load<WholeContents, LibraryContents> {
      return kept.state;
    },
    /** What there is to show, which may be nothing yet, old, or not all. */
    get contents(): LibraryContents {
      return contents;
    },
    retry(): void {
      kept.retry();
    },
  };
}

/** Placeholders of a list whose length nothing told yet. */
const UNKNOWN_LENGTH = 24;

/** The list of a page that shows all of a kind. */
function usePageList<T>(kept: () => KeptList<T>, count: () => number | undefined) {
  const list = $derived(kept());
  const read = useKept<ListItems<T>, ListItems<T>>(() => list);
  /** How many there are, or null as long as nothing told. */
  const known = $derived(count() ?? null);
  const state = $derived.by((): Load<readonly (T | undefined)[]> => {
    const { state: load } = read;
    switch (load.status) {
      case "ready":
        return {
          ...load,
          value: load.value.items,
        };
      // The list of a page has one subject, so nothing stands in for it.
      case "partial":
        return load.rest;
      case "idle":
      case "loading":
        // Knowing that there is none is all there is to know.
        return known === 0
          ? {
              status: "ready",
              value: [],
              refresh: {
                status: "loading",
              },
            }
          : load;
      case "failed":
        return load;
      default:
        return load satisfies never;
    }
  });

  return {
    get state(): Load<readonly (T | undefined)[]> {
      return state;
    },
    retry(): void {
      read.retry();
    },
    get total(): number | null {
      return state.status === "ready" ? state.value.length : known;
    },
    /** As many as there will be items, to stand for them while they are on their way. */
    get placeholders(): readonly undefined[] {
      return Array.from({ length: known ?? UNKNOWN_LENGTH }, () => undefined);
    },
    draw(start: number, end: number): void {
      list.draw(start, end);
    },
  };
}

/** The list of a page of albums, artists or playlists. */
export function useCollectionList(library: LibraryState, kind: Collection["kind"]) {
  return usePageList<Collection>(
    () =>
      library.collectionList({
        kinds: [kind],
      }),
    () => library.counts?.[kind],
  );
}

/** The list of all tracks. */
export function useTrackList(library: LibraryState) {
  return usePageList<Track>(
    () => library.trackList({}),
    () => library.counts?.track,
  );
}

/** Lists the tracks that playing something plays, to play on through what is not drawn. */
export const queueOf = (library: LibraryState, request: () => PlayedRequest) => () =>
  library.trackIds(request());

/**
 * Looks up tracks by ID, having those of `ids` fetched. Returns undefined for those on their way,
 * and null for those that are not to be had.
 */
export function useTracks(
  library: LibraryState,
  ids: () => readonly string[],
): (id: string) => Track | null | undefined {
  const fetched = new Loaded<true>();

  $effect(() => {
    void fetched.load(
      async () => {
        await library.fetchTracks(ids());
        return true;
      },
      {
        keep: false,
      },
    );
  });

  return (id) => library.track(id) ?? (fetched.state.status === "ready" ? null : undefined);
}

/** All tags, with how many albums and tracks carry each. */
export function useTags(library: LibraryState) {
  const view = useView(library, () => "settings");

  return {
    get state(): Loadable["state"] {
      return view.state;
    },
    get all(): readonly TagView[] {
      return view.contents.tags;
    },
    get usage(): ReturnType<LibraryState["tagUsage"]> {
      return library.tagUsage();
    },
    retry(): void {
      view.retry();
    },
  };
}

/** The playlists that changed last; there may be more. */
export function useRecentPlaylists(library: LibraryState) {
  const kept = useKept(() =>
    library.collectionList({
      kinds: ["playlist"],
      order: "recent",
    }),
  );
  const all = $derived((shown(kept.state)?.items ?? []).filter((item) => item !== undefined));

  return {
    get all(): readonly Collection[] {
      return all;
    },
    get state(): Loadable["state"] {
      return kept.state;
    },
    retry(): void {
      kept.retry();
    },
  };
}
