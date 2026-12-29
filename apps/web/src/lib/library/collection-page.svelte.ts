import { page } from "$app/state";
import type { Collection, Track } from "@streamist/client";

import type { Load } from "#lib/loading/load.ts";
import type { AppState } from "#lib/state.svelte.ts";

import type { CollectionSubpage } from "./collection-ref.ts";
import { setCurrentCollection } from "./current-collection.ts";
import type { LibraryContents } from "./library-contents.ts";
import { collectionDetail } from "./library-query.ts";
import { useCollectionRedirect } from "./redirect.svelte.ts";
import { useView } from "./use-library.svelte.ts";

/** Default number of placeholder rows when the track count is unknown. */
const UNKNOWN_LENGTH = 8;

/** A collection with all its tracks in order. */
type WholeCollection = NonNullable<ReturnType<typeof collectionDetail>>;

/**
 * Loads and manages state for a collection route by `id`, redirecting merged albums or artists to
 * the target at the same `subpage`.
 */
export function useCollectionPage(
  app: AppState,
  kind: Collection["kind"],
  subpage?: CollectionSubpage,
) {
  const id = $derived(page.params.id ?? "");

  // Subpages are not the collection's own page, so they keep links to it.
  if (!subpage) {
    setCurrentCollection(() => ({
      kind,
      id,
    }));
  }

  const view = useView(app.library, () => `collection:${id}`);
  const detail = $derived(collectionDetail(view.contents, id));
  /** Summary metadata from a list cache; file subpages require the full record. */
  const glimpse = $derived(
    !subpage && !detail && view.state.status !== "ready" ? app.library.glimpse(id) : undefined,
  );
  const collection = $derived(detail?.collection ?? glimpse);
  /** Track count, or null if not yet loaded (pages that only reference a collection do not include its track count). */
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
        // The entity may have been merged into another ID.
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
  /** Loading entries are pre-filled as undefined placeholders. */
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
    /** Library snapshot available for this page. */
    get contents(): LibraryContents {
      return view.contents;
    },
    /** `"partial"` if only summary metadata or initial tracks are loaded, or null if nothing is loaded. */
    get state(): Load<WholeCollection | null, Collection> {
      return state;
    },
    /** Currently loaded collection data for display. */
    get collection(): Collection | undefined {
      return collection;
    },
    /** The collection with all its tracks, or null while some are missing. */
    get whole(): WholeCollection | null {
      return whole;
    },
    /** Track rows for display; `undefined` entries are still loading. */
    get rows(): readonly (Track | undefined)[] {
      return rows;
    },
    /** Loaded playlist entries corresponding to `rows`. */
    get entryIds(): string[] {
      return detail?.entryIds ?? [];
    },
    /** Total track count (even if not all are loaded in `rows`), or null if unknown. */
    get total(): number | null {
      return whole?.tracks.length ?? total;
    },
    retry(): void {
      view.retry();
    },
  };
}
