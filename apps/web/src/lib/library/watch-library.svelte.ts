import type { Collection, TagView, Track } from "@streamist/client";
import type { LibraryView } from "@streamist/core/library-part";
import { untrack } from "svelte";

import type { LibraryContents } from "./library-contents.ts";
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

/**
 * Whether `list` has the server's answer to show. One that could not be read again keeps what it
 * showed, but not in place of another list that could not be read.
 */
export function serverAnswered(
  library: LibraryState,
  list: Pick<RemoteList<unknown>, "ready" | "failed" | "changing">,
): boolean {
  return library.remote && list.ready && !(list.failed && list.changing);
}

/** What a page of a view shows. */
export function usePageView(library: LibraryState, view: () => LibraryView) {
  const shown = $derived(view());
  const contents = $derived(library.contentsOf(shown));

  $effect(() => {
    if (library.remote) {
      library.server.page.open(shown);
    }
  });

  watchLibrary(library, [library.server.page]);

  return {
    get contents(): LibraryContents {
      return contents;
    },
    /** Whether it could not be read the last time; `contents` may have what was read before. */
    get failed(): boolean {
      return library.hasFailed(shown);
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
  let settled = $state(false);

  $effect(() => {
    let current = true;
    settled = false;
    void library.fetchTracks(ids()).then(() => {
      if (current) {
        settled = true;
      }
    });
    return () => {
      current = false;
    };
  });

  return (id) => library.track(id) ?? (settled ? null : undefined);
}

/** All tags, with how many albums and tracks carry each. */
export function useTags(library: LibraryState) {
  const contents = $derived(library.contentsOf("settings"));

  $effect(() => {
    library.readTags();
  });

  return {
    get contents(): LibraryContents {
      return contents;
    },
    get all(): readonly TagView[] {
      return contents.tags;
    },
    get usage(): ReturnType<LibraryState["tagUsage"]> {
      return library.tagUsage();
    },
    /** Whether they could not be read the last time. */
    get failed(): boolean {
      return library.hasFailed("settings");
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
    get status(): "ready" | "pending" | "failed" {
      return library.remote ? library.server.recentPlaylistsStatus : "ready";
    },
  };
}
