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
  /** What a list showed of it; pages about its files need more. */
  const glimpse = $derived(
    !subpage && data.pending && app.library.remote
      ? app.library.server.glimpse(kind, id)
      : undefined,
  );
  const collection = $derived(data.detail?.collection ?? glimpse);
  const total = $derived(data.detail ? data.total : (collection?.trackCount ?? 0));
  const complete = $derived(
    data.detail !== null && (data.complete || app.library.isWhole(`collection:${id}`)),
  );
  const tracks = $derived(data.detail?.tracks ?? []);
  /** What is on its way has its place already. */
  const rows = $derived<(Track | undefined)[]>(
    complete || view.failed
      ? tracks
      : Array.from({ length: Math.max(total, tracks.length) }, (_, index) => tracks[index]),
  );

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
    /** Undefined while nothing is known of it, and if there is none. */
    get collection(): Collection | undefined {
      return collection;
    },
    /** Those of its tracks that are there. */
    get tracks(): Track[] {
      return tracks;
    },
    /** All of its tracks; those that are `undefined` are still on their way. */
    get rows(): readonly (Track | undefined)[] {
      return rows;
    },
    /** The entries of a playlist that `tracks` are. */
    get entryIds(): string[] {
      return data.detail?.entryIds ?? [];
    },
    /** How many tracks it has, though perhaps not all in `tracks`. */
    get total(): number {
      return total;
    },
    /** Whether all tracks are there. */
    get complete(): boolean {
      return complete;
    },
    /** Whether it may still turn up. */
    get pending(): boolean {
      return data.pending || (redirect?.checking ?? false);
    },
    /** Whether some of it is missing because the server could not be asked. */
    get failed(): boolean {
      return view.failed && !complete;
    },
    retry(): void {
      view.retry();
    },
  };
}
