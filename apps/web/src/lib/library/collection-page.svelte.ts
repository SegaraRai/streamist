import { page } from "$app/state";
import type { Collection, Track } from "@streamist/client";

import type { Load } from "#lib/loading/load.ts";
import type { AppState } from "#lib/state.svelte.ts";

import type { CollectionSubpage } from "./collection-ref.ts";
import type { LibraryContents } from "./library-contents.ts";
import { collectionDetail } from "./library-query.ts";
import { useCollectionRedirect } from "./redirect.svelte.ts";
import { usePageView } from "./watch-library.svelte.ts";

/** Rows that stand for the tracks while nothing told how many there are. */
const UNKNOWN_LENGTH = 8;

/** A collection with all its tracks in order. */
type WholeCollection = NonNullable<ReturnType<typeof collectionDetail>>;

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
  const detail = $derived(collectionDetail(view.contents, id));
  /** What a list showed of it; pages about its files need more. */
  const glimpse = $derived(
    !subpage && !detail && view.state.status !== "ready" && app.library.remote
      ? app.library.server.glimpse(kind, id)
      : undefined,
  );
  const collection = $derived(detail?.collection ?? glimpse);
  /** Null while nothing told: a page that only names a collection does not know. */
  const total = $derived(collection?.trackCount ?? detail?.tracks.length ?? null);

  const redirect =
    kind === "playlist"
      ? null
      : useCollectionRedirect(app, {
          entityType: kind,
          id: () => id,
          missing: () => !detail && view.state.status === "ready",
          ...(subpage && { suffix: subpage }),
        });

  const state = $derived.by((): Load<WholeCollection | null, Collection> => {
    const read = view.state;
    switch (read.status) {
      case "ready":
        if (detail) {
          return {
            ...read,
            value: detail,
          };
        }
        // It may still turn up elsewhere.
        return redirect?.checking
          ? {
              status: "loading",
            }
          : {
              ...read,
              value: null,
            };
      case "partial":
        return collection
          ? {
              ...read,
              value: collection,
            }
          : read.rest;
      case "idle":
      case "loading":
      case "failed":
        return glimpse
          ? {
              status: "partial",
              value: glimpse,
              rest: read.status === "idle" ? { status: "loading" } : read,
            }
          : read;
      default:
        return read satisfies never;
    }
  });
  const whole = $derived(state.status === "ready" ? state.value : null);
  /** What is on its way has its place already. */
  const rows = $derived.by((): readonly (Track | undefined)[] => {
    const tracks = detail?.tracks ?? [];
    return whole || (state.status === "partial" && state.rest.status === "failed")
      ? tracks
      : Array.from(
          { length: Math.max(total ?? UNKNOWN_LENGTH, tracks.length) },
          (_, index) => tracks[index],
        );
  });

  return {
    /** The library as far as the page shows it. */
    get contents(): LibraryContents {
      return view.contents;
    },
    /** `"partial"` if only what a list showed or its first tracks are known, null if there is none. */
    get state(): Load<WholeCollection | null, Collection> {
      return state;
    },
    /** What is known of it, for the page to show. */
    get collection(): Collection | undefined {
      return collection;
    },
    /** The collection with all its tracks, or null while some are missing. */
    get whole(): WholeCollection | null {
      return whole;
    },
    /** Its tracks to show; those that are `undefined` are still on their way. */
    get rows(): readonly (Track | undefined)[] {
      return rows;
    },
    /** The entries of a playlist that `rows` are, as far as they are there. */
    get entryIds(): string[] {
      return detail?.entryIds ?? [];
    },
    /** How many tracks it has, though perhaps not all in `rows`, or null while nothing told. */
    get total(): number | null {
      return whole?.tracks.length ?? total;
    },
    retry(): void {
      view.retry();
    },
  };
}
