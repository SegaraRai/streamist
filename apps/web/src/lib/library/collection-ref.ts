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

/** The view that the page of a collection at this path shows, or one of its subpages. */
export function linkedView(path: string): `collection:${string}` | undefined {
  const [, id] = /^\/(?:album|artist|playlist)s\/([^/]+)(?:\/(?:images|files))?$/.exec(path) ?? [];
  return id ? `collection:${decodeURIComponent(id)}` : undefined;
}

/**
 * Returns the attributes of a link to a collection's page. The marker makes right-click open the
 * collection's own menu (see `CollectionLinkMenu.svelte`) rather than that of the row or card
 * around the link.
 */
export function collectionLink(
  client: { href: (path: string) => string },
  collection: CollectionRef & { kind: "album" | "artist" },
) {
  return {
    href: client.href(collectionPath(collection)),
    "data-collection-link": collectionKey(collection),
  };
}

/** Reads the marker that `collectionLink` puts on a link. */
export function linkedCollection(marker: string | undefined) {
  const [, kind, id] = /^(album|artist):(.+)$/.exec(marker ?? "") ?? [];
  return kind && id ? { kind: kind as "album" | "artist", id } : undefined;
}
