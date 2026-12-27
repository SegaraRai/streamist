import type { Collection } from "@streamist/client";

/** Minimal identifier for an album, artist, or playlist. */
export type CollectionRef = Pick<Collection, "kind" | "id">;

/** Subpage suffix under a collection route (`"/files"` for albums with attachments, `"/images"` otherwise). */
export type CollectionSubpage = "" | "/images" | "/files";

/** Returns a canonical `"kind:id"` key for comparing or seeding collections. */
export function collectionKey({ kind, id }: CollectionRef): string {
  return `${kind}:${id}`;
}

/** Returns the application route path for a collection detail page or subpage. */
export function collectionPath({ kind, id }: CollectionRef, subpage: CollectionSubpage = "") {
  return `/${kind}s/${encodeURIComponent(id)}${subpage}`;
}

/** Returns the route path for managing a collection's images (and attachments for albums). */
export function collectionFilesPath(collection: CollectionRef) {
  return collectionPath(collection, collection.kind === "album" ? "/files" : "/images");
}
