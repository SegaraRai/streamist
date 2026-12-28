import { page } from "$app/state";
import type { Collection, Track } from "@streamist/client";

import type { AppState } from "#lib/state.svelte.ts";

import type { CollectionSubpage } from "./collection-ref.ts";
import type { LibraryContents } from "./library-contents.ts";
import { collectionDetailPageData } from "./page-loads.ts";
import { useCollectionRedirect } from "./redirect.svelte.ts";
import { usePageView } from "./watch-library.svelte.ts";

/**
 * What a page about the collection of the route's `id` shows. That of an album or artist which was
 * merged into another leads on to that one, at the same `subpage`.
 */
export function useCollectionPage(
  app: AppState,
  kind: Collection["kind"],
  subpage?: CollectionSubpage,
) {
  const id = $derived(page.params.id ?? "");
  const view = usePageView(app.library, () => `collection:${id}`);
  const data = $derived(collectionDetailPageData(view.contents, id));

  const redirect =
    kind === "playlist"
      ? null
      : useCollectionRedirect(app, {
          entityType: kind,
          id: () => id,
          missing: () => !data.detail && !data.pending,
          ...(subpage && { suffix: subpage }),
        });

  return {
    /** The library as far as the page shows it. */
    get contents(): LibraryContents {
      return view.contents;
    },
    /** Undefined while it is on its way, and if there is none. */
    get collection(): Collection | undefined {
      return data.detail?.collection;
    },
    get tracks(): Track[] {
      return data.detail?.tracks ?? [];
    },
    /** The entries of a playlist that `tracks` are. */
    get entryIds(): string[] {
      return data.detail?.entryIds ?? [];
    },
    /** How many tracks it has, though perhaps not all in `tracks`. */
    get total(): number {
      return data.total;
    },
    /** Whether all tracks are there, so that it can be played. */
    get complete(): boolean {
      return data.complete;
    },
    /** Whether it may still turn up. */
    get pending(): boolean {
      return data.pending || (redirect?.checking ?? false);
    },
  };
}
