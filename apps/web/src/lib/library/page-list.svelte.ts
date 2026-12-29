import type { Collection, Track } from "@streamist/client";
import type { ListKind } from "@streamist/core/library-part";
import type { ListedTrack } from "@streamist/player";

import { shown, type Loadable } from "#lib/loading/load.ts";

import type { LibraryState } from "./library-state.svelte.ts";
import { collectionListPageData, tracksPageData } from "./page-loads.ts";
import type { RemoteList } from "./remote-list.svelte.ts";
import { watchLibrary } from "./watch-library.svelte.ts";

/** Placeholders of a list whose length nothing told yet. */
const UNKNOWN_LENGTH = 24;

/** A list as far as this device has it. */
interface DeviceList<T> {
  pending: boolean;
  items: readonly T[];
  total: number;
}

/**
 * The list of a page: from the server as far as it is drawn, or from this device where that has the
 * library or the server does not answer.
 */
function usePageList<T>(
  library: LibraryState,
  kind: ListKind,
  list: RemoteList<T>,
  device: () => DeviceList<T>,
) {
  const held = $derived(device());
  const answer = $derived(library.remote ? shown(list.state) : null);
  const state = $derived.by((): Loadable["state"] => {
    if (!library.remote) {
      return {
        status: "ready",
        value: held,
        refresh: null,
      };
    }
    return answer || held.pending
      ? list.state
      : {
          // What the page came with does until the server answers.
          status: "ready",
          value: held,
          refresh: list.state.status === "failed" ? list.state : { status: "loading" },
        };
  });
  /** How many there are, or null as long as nothing told. */
  const total = $derived(
    answer
      ? answer.items.length
      : held.pending
        ? (library.server.counts?.[kind] ?? null)
        : held.total,
  );
  const items: readonly (T | undefined)[] = $derived.by(() => {
    if (answer) {
      return answer.items;
    }
    if (state.status === "failed") {
      return [];
    }
    return Array.from(
      {
        length: held.pending ? (total ?? UNKNOWN_LENGTH) : Math.max(held.total, held.items.length),
      },
      (_, index) => held.items[index],
    );
  });

  $effect(() => {
    if (library.remote) {
      list.open({
        kinds: [kind],
      });
    }
  });

  watchLibrary(library, [list]);

  return {
    get state(): Loadable["state"] {
      return state;
    },
    retry(): void {
      list.retry();
    },
    get total(): number | null {
      return total;
    },
    /** Those that are `undefined` are still on their way. */
    get items(): readonly (T | undefined)[] {
      return items;
    },
    draw(start: number, end: number): void {
      if (library.remote) {
        list.draw(start, end);
      }
    },
  };
}

/** The list of a page of albums, artists or playlists. */
export function useCollectionList(library: LibraryState, kind: Collection["kind"]) {
  return usePageList(library, kind, library.server.collectionLists[kind], () => {
    const { pending, collections, total } = collectionListPageData(library.contents, kind);
    return {
      pending,
      items: collections,
      total,
    };
  });
}

/** The list of all tracks. */
export function useTrackList(library: LibraryState) {
  const data = $derived(tracksPageData(library.contents));
  const list = usePageList<Track>(library, "track", library.server.trackList, () => ({
    pending: data.pending,
    items: data.tracks,
    total: data.total,
  }));

  return {
    list,
    /** Whether all of them can be played. */
    get playable(): boolean {
      return list.items.length > 0 && (library.remote || data.complete);
    },
    /** All of them, to play on through. */
    everything: (): Promise<readonly ListedTrack[]> =>
      library.trackIds({
        of: "library",
      }),
  };
}
