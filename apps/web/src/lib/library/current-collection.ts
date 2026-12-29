import { getContext, setContext } from "svelte";

import { collectionKey, type CollectionRef } from "./collection-ref.ts";

const KEY = Symbol("current-collection");

/**
 * Declares which collection the page shows, so that lists and dialogs on it can name that
 * collection without linking to it. The player is outside the page and keeps its links.
 */
export function setCurrentCollection(current: () => CollectionRef): void {
  setContext(KEY, current);
}

/** Returns a check for whether a collection is the one whose page the component is on. */
export function useCurrentCollection(): (collection: CollectionRef) => boolean {
  const current = getContext<(() => CollectionRef) | undefined>(KEY);
  return (collection) =>
    current !== undefined && collectionKey(current()) === collectionKey(collection);
}
