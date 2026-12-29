import type { Collection, TagView, Track } from "@streamist/client";
import type { LibraryView } from "@streamist/core/library-part";
import { untrack } from "svelte";

import { shown as valueOf, type Load, type Loadable } from "#lib/loading/load.ts";
import { Loaded } from "#lib/loading/loaded.svelte.ts";

import { NO_LIBRARY, type LibraryContents, type WholeContents } from "./library-contents.ts";
import type { LibraryState } from "./library-state.svelte.ts";
import type { RemoteList } from "./remote-list.svelte.ts";

// What components show of the library. Each of these has it read while the component is mounted, and
// returns it, so that nothing is shown that was not asked for. Call them while a component initializes.

/** Reads what `lists` show again whenever the library on the server changes. */
export function watchLibrary(
  library: LibraryState,
  lists: readonly Pick<RemoteList<unknown>, "close" | "refresh">[],
): void {
  let seen = library.version;

  $effect(() => {
    const { version } = library;
    if (version === seen) {
      return;
    }
    seen = version;
    untrack(() => {
      for (const list of lists) {
        list.refresh();
      }
    });
  });

  $effect(() => () => {
    for (const list of lists) {
      list.close();
    }
  });
}

/** What a page of a view shows. */
export function usePageView(library: LibraryState, view: () => LibraryView) {
  const shown = $derived(view());
  const state = $derived(library.stateOf(shown));
  const contents = $derived(valueOf(state) ?? NO_LIBRARY);

  $effect(() => {
    if (library.remote) {
      library.server.page.open(shown);
    }
  });

  watchLibrary(library, [library.server.page]);

  return {
    get state(): Load<WholeContents, LibraryContents> {
      return state;
    },
    /** What there is to show, which may be nothing yet, old, or not all. */
    get contents(): LibraryContents {
      return contents;
    },
    retry(): void {
      library.server.retry(shown);
    },
  };
}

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
  const state = $derived(library.stateOf("settings"));
  const contents = $derived(valueOf(state) ?? NO_LIBRARY);

  $effect(() => {
    library.readTags();
  });

  return {
    get state(): Loadable["state"] {
      return state;
    },
    get all(): readonly TagView[] {
      return contents.tags;
    },
    get usage(): ReturnType<LibraryState["tagUsage"]> {
      return library.tagUsage();
    },
    retry(): void {
      library.server.retry("settings");
    },
  };
}

/** The playlists that changed last; on the server there may be more. */
export function useRecentPlaylists(library: LibraryState) {
  $effect(() => {
    library.readRecentPlaylists();
  });

  return {
    get all(): readonly Collection[] {
      return library.recentPlaylists();
    },
    get state(): Loadable["state"] {
      return library.remote
        ? library.server.recentPlaylistsLoading.state
        : {
            status: "ready",
            value: null,
            refresh: null,
          };
    },
    retry(): void {
      library.server.recentPlaylistsLoading.retry();
    },
  };
}
