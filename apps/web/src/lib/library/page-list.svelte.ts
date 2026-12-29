import type { Collection, Track } from "@streamist/client";
import type { ListKind } from "@streamist/core/library-part";
import type { ListedTrack } from "@streamist/player";

import type { Load } from "#lib/loading/load.ts";

import type { LibraryState } from "./library-state.svelte.ts";
import { collectionListPageData, tracksPageData } from "./page-loads.ts";
import type { RemoteList } from "./remote-list.svelte.ts";
import { watchLibrary } from "./watch-library.svelte.ts";

/** Placeholders of a list whose length nothing told yet. */
const UNKNOWN_LENGTH = 24;

/** Those that are `undefined` are still on their way. */
type ListItems<T> = readonly (T | undefined)[];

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
  /** How many there are, or null as long as nothing told. */
  const known = $derived(held.pending ? (library.server.counts?.[kind] ?? null) : held.total);
  /** What this device has, with places for what the server is still to tell. */
  const heldItems = $derived(
    Array.from(
      {
        length: held.pending ? 0 : Math.max(held.total, held.items.length),
      },
      (_, index): T | undefined => held.items[index],
    ),
  );
  const state = $derived.by((): Load<ListItems<T>> => {
    if (!library.remote) {
      return {
        status: "ready",
        value: heldItems,
        refresh: null,
      };
    }
    const read = list.state;
    switch (read.status) {
      case "ready":
        return {
          ...read,
          value: read.value.items,
        };
      // The list of a page has one subject, so nothing stands in for it.
      case "partial":
        return read.rest;
      case "idle":
      case "loading":
      case "failed":
        // What the page came with does until the server answers, and so does knowing there is none.
        return !held.pending || (known === 0 && read.status !== "failed")
          ? {
              status: "ready",
              value: heldItems,
              refresh: read.status === "failed" ? read : { status: "loading" },
            }
          : read;
      default:
        return read satisfies never;
    }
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
    get state(): Load<ListItems<T>> {
      return state;
    },
    retry(): void {
      list.retry();
    },
    get total(): number | null {
      return state.status === "ready" ? state.value.length : known;
    },
    /** As many as there will be items, to stand for them while they are on their way. */
    get placeholders(): readonly undefined[] {
      return Array.from({ length: known ?? UNKNOWN_LENGTH }, () => undefined);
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
      return (list.total ?? 0) > 0 && (library.remote || data.complete);
    },
    /** All of them, to play on through. */
    everything: (): Promise<readonly ListedTrack[]> =>
      library.trackIds({
        of: "library",
      }),
  };
}
