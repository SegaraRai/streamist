import type { Collection } from "@streamist/client";

import { shown } from "#lib/loading/load.ts";
import { collectionKeywords } from "#lib/search/keywords.ts";
import type { ComboboxOption } from "#lib/ui/Combobox.svelte";

import type { LibraryState } from "./library-state.svelte.ts";

type Named = Pick<Collection, "id" | "title"> & Partial<Collection>;

interface CollectionOptionsRequest {
  kind: () => Collection["kind"];
  /** A collection to leave out, such as the one to merge into another. */
  exclude?: () => string | undefined;
  /** Collections to offer before anything is typed, instead of all on this device. */
  offer?: () => readonly Named[];
  /** The secondary line of an option. */
  detail?: (collection: Named) => string | undefined;
  /** Options that come before the collections. */
  before?: () => readonly ComboboxOption[];
}

/** What a `Combobox` needs to choose a collection, found on this device or on the server. */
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

  /** All collections of the kind on this device; playlists by their last change, as in menus. */
  const held = () =>
    (
      shown(
        library.collectionList({
          kinds: [kind()],
          ...(kind() === "playlist" && { order: "recent" as const }),
        }).known,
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
    /** Finds others on the server; undefined where `options` has all of them. */
    get search() {
      return search;
    },
  };
}
