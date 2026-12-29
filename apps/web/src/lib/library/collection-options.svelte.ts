import type { Collection } from "@streamist/client";

import { shown } from "#lib/loading/load.ts";
import { collectionKeywords } from "#lib/search/keywords.ts";
import type { ComboboxOption } from "#lib/ui/Combobox.svelte";

import type { LibraryState } from "./library-state.svelte.ts";

type Named = Pick<Collection, "id" | "title"> & Partial<Collection>;

interface CollectionOptionsRequest {
  kind: () => Collection["kind"];
  /** Collection ID to exclude (for example, the source item being merged). */
  exclude?: () => string | undefined;
  /** Initial collections shown before the user types, instead of all locally cached collections. */
  offer?: () => readonly Named[];
  /** The secondary line of an option. */
  detail?: (collection: Named) => string | undefined;
  /** Options that come before the collections. */
  before?: () => readonly ComboboxOption[];
}

/** `Combobox` option source for selecting a collection locally or via server search. */
export function collectionOptions(
  library: LibraryState,
  { kind, exclude, offer, detail, before }: CollectionOptionsRequest,
) {
  const optionsOf = (collections: readonly Named[]): ComboboxOption[] => {
    const excluded = exclude?.();
    return [
      ...(before?.() ?? []),
      ...collections
        .filter(({ id }) => id !== excluded)
        .map((collection) => ({
          id: collection.id,
          label: collection.title,
          detail: detail?.(collection),
          keywords: collectionKeywords(collection),
        })),
    ];
  };

  /** All locally available collections of this kind; playlists are sorted by most recently updated, matching menus. */
  const held = () =>
    (
      shown(
        library.collectionList({
          kinds: [kind()],
          ...(kind() === "playlist" && { order: "recent" as const }),
        }).state,
      )?.items ?? []
    ).filter((item) => item !== undefined);

  const options = $derived(optionsOf(offer ? offer() : library.finder ? [] : held()));
  const search = $derived.by(() => {
    const find = library.finder;
    return find && (async (query: string) => optionsOf(await find(kind(), query)));
  });

  return {
    get options(): readonly ComboboxOption[] {
      return options;
    },
    /** Server search callback, or undefined when `options` already contains all collections. */
    get search() {
      return search;
    },
  };
}
