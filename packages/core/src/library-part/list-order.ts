import { z } from "zod";

import { ALBUM_ORDERS, type AlbumOrder } from "../library/collection-order.ts";

/** What lists can be sorted by: when items were added or last changed, or `sortAlbums`. */
const SORT_KEYS = ["added", "recent", ...ALBUM_ORDERS] as const;

type SortKey = (typeof SORT_KEYS)[number];

/** The order of a list. A leading `-` turns the usual direction around. */
export const ListOrderSchema = z.enum([
  ...SORT_KEYS,
  ...SORT_KEYS.map((key) => `-${key}` as const),
]);

export type ListOrder = z.infer<typeof ListOrderSchema>;

/** What the default order of a kind sorts by, where it can be asked for by name. */
const DEFAULT_KEYS: Partial<Record<string, SortKey>> = {
  album: "added",
  playlist: "title",
};

/**
 * Resolves the order asked for a list of `kind`. `by` is `default` for the default order of the
 * kind, which also stands in for an order that the kind does not have.
 */
export function listOrderOf(
  kind: string,
  order: ListOrder | undefined,
): {
  by: "default" | "recent" | AlbumOrder;
  reversed: boolean;
} {
  const reversed = order?.startsWith("-") ?? false;
  const key = order?.replace("-", "") as SortKey | undefined;
  if (key === undefined || key === DEFAULT_KEYS[kind]) {
    return {
      by: "default",
      reversed,
    };
  }
  if (key === "recent" || (kind === "album" && key !== "added")) {
    return {
      by: key,
      reversed,
    };
  }
  return {
    by: "default",
    reversed: false,
  };
}
