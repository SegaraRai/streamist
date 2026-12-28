import { untrack } from "svelte";

import type { LibraryState } from "./library-state.svelte.ts";
import type { RemoteList } from "./remote-list.svelte.ts";

/** Reads what `lists` show again whenever the library changes while the component is mounted. */
export function watchLibrary(
  library: LibraryState,
  lists: readonly Pick<RemoteList<unknown>, "close" | "refresh">[],
): void {
  let seen = library.contents;
  $effect(() => {
    const { contents } = library;
    if (contents === seen) {
      return;
    }
    seen = contents;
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
