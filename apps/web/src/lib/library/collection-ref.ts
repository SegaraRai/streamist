import type { Collection } from "@streamist/client";

/** What names an album, an artist or a playlist. */
export type CollectionRef = Pick<Collection, "kind" | "id">;

/** What follows a collection's path: nothing for its page, or the page of its files: only an
 * album has attachments beside its images. */
export type CollectionSubpage = "" | "/images" | "/files";

/** One string for a collection, to compare it by or to seed what is made from it. */
export function collectionKey({ kind, id }: CollectionRef): string {
  return `${kind}:${id}`;
}

/** The application path of a collection's page, or of one below it. */
export function collectionPath({ kind, id }: CollectionRef, subpage: CollectionSubpage = "") {
  return `/${kind}s/${encodeURIComponent(id)}${subpage}`;
}

/** The application path of the page that manages a collection's images, and an album's attachments. */
export function collectionFilesPath(collection: CollectionRef) {
  return collectionPath(collection, collection.kind === "album" ? "/files" : "/images");
}
