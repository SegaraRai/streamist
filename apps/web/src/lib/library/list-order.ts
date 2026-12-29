import type { ListOrder } from "@streamist/core/library-part";

/** The orders offered on the page of all albums; the first is the default order of the list. */
export const ALBUM_PAGE_ORDERS = [
  "added",
  "-added",
  "title",
  "-title",
  "artist",
  "-artist",
  "released",
  "-released",
] as const satisfies ListOrder[];

/** The same for the page of all playlists. */
export const PLAYLIST_PAGE_ORDERS = ["title", "-title", "recent"] as const satisfies ListOrder[];

export interface PageOrders {
  albumOrder: (typeof ALBUM_PAGE_ORDERS)[number];
  playlistOrder: (typeof PLAYLIST_PAGE_ORDERS)[number];
}

/** Returns the order to request for a page's list, or undefined for the default one. */
export function pageOrder(
  kind: "album" | "playlist",
  { albumOrder, playlistOrder }: PageOrders,
): ListOrder | undefined {
  const [order, standard] =
    kind === "album"
      ? [albumOrder, ALBUM_PAGE_ORDERS[0]]
      : [playlistOrder, PLAYLIST_PAGE_ORDERS[0]];
  return order === standard ? undefined : order;
}
