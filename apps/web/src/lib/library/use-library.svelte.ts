import type { Collection, TagView, Track } from "@streamist/client";
import type { LibraryView, ListOrder } from "@streamist/core/library-part";

import { useKept } from "#lib/loading/answers.svelte.ts";
import { shown, type Load, type Loadable } from "#lib/loading/load.ts";
import { Loaded } from "#lib/loading/loaded.svelte.ts";

import { DAILY_ALBUMS, RECENTLY_ADDED, dailyAlbumCount } from "./home.ts";
import { NO_LIBRARY, type LibraryContents, type WholeContents } from "./library-contents.ts";
import type { KeptList, ListItems, PlayedRequest } from "./library-reader.ts";
import type { LibraryState } from "./library-state.svelte.ts";

// Component hooks for subscribing to library data. Each hook keeps its data fresh while the
// component is mounted and must be called during initialization. `LibraryState` handles routing
// between local and server sources.

/** Subscribes a component to a library view. */
export function useView(library: LibraryState, view: () => LibraryView) {
  const kept = useKept(() => library.view(view()));
  const contents = $derived(shown(kept.state) ?? NO_LIBRARY);

  return {
    get state(): Load<WholeContents, LibraryContents> {
      return kept.state;
    },
    /** Available view data, which may be null, stale, or partial. */
    get contents(): LibraryContents {
      return contents;
    },
    retry(): void {
      kept.retry();
    },
  };
}

/** Default placeholder count for a list whose total length is unknown. */
const UNKNOWN_LENGTH = 24;

/** Subscribes a page to a full list of one entity kind. */
function usePageList<T>(kept: () => KeptList<T>, count: () => number | undefined) {
  const list = $derived(kept());
  const read = useKept<ListItems<T>, ListItems<T>>(() => list);
  /** Total item count, or null if not yet loaded. */
  const known = $derived(count() ?? null);
  const state = $derived.by((): Load<readonly (T | undefined)[]> => {
    const { state: load } = read;
    switch (load.status) {
      case "ready":
        return {
          ...load,
          value: load.value.items,
        };
      // A page list has a single fixed subject, so there is no fallback partial state.
      case "partial":
        return load.rest;
      case "idle":
      case "loading":
        // An empty list (length 0) is already complete.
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
    /** Array sized to the expected item count, with `undefined` placeholders while loading. */
    get placeholders(): readonly undefined[] {
      return Array.from({ length: known ?? UNKNOWN_LENGTH }, () => undefined);
    },
    draw(start: number, end: number): void {
      list.draw(start, end);
    },
  };
}

/** Subscribes a page to a list of albums, artists, or playlists. */
export function useCollectionList(
  library: LibraryState,
  kind: Collection["kind"],
  order: () => ListOrder | undefined = () => undefined,
) {
  return usePageList<Collection>(
    () => {
      const asked = order();
      return library.collectionList({
        kinds: [kind],
        ...(asked && { order: asked }),
      });
    },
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

/** Fetches the full ordered track IDs for a playback context, including items outside the rendered range. */
export const queueOf = (library: LibraryState, request: () => PlayedRequest) => () =>
  library.trackIds(request());

/**
 * Looks up tracks by ID and fetches any missing ones. Returns undefined while loading, or null if
 * unavailable.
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

/** Subscribes to all tags along with their album and track usage counts. */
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

/**
 * Subscribes to albums picked at random, the same for a profile on every device all day.
 * A device in another time zone changes them at its own midnight. They are picked from the library
 * as it was at midnight, without the albums that were recently added then, so adding albums does not
 * change them. The page shows those apart, along with the ones added since.
 */
export function useDailyAlbums(library: LibraryState, profileId: () => string | null) {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const day = [midnight.getFullYear(), midnight.getMonth() + 1, midnight.getDate()].join("-");
  const kept = useKept(() =>
    library.collectionList({
      kinds: ["album"],
      shuffle: {
        seed: `${day}:${profileId() ?? ""}`,
        before: midnight.toISOString(),
        skipNewest: RECENTLY_ADDED,
      },
    }),
  );
  const albums = $derived.by(() => {
    const list = shown(kept.state);
    if (!list) {
      return Array.from({ length: dailyAlbumCount(library.counts?.album ?? 0) }, () => undefined);
    }
    return list.items.filter((album) => album !== undefined).slice(0, DAILY_ALBUMS);
  });

  return {
    /** The albums, or `undefined` placeholders while they load; none if they cannot be loaded. */
    get albums(): readonly (Collection | undefined)[] {
      return kept.state.status === "failed" ? [] : albums;
    },
  };
}

/** Subscribes to the most recently updated playlists (truncated; more may exist). */
export function useRecentPlaylists(library: LibraryState) {
  const kept = useKept(() =>
    library.collectionList({
      kinds: ["playlist"],
      order: "recent",
      brief: true,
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
